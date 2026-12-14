/* Lógica de la pantalla CCO. Las reglas viven en config.js; el plano en mapa-bog.js. */
{
const C = window.CCO_CONFIG, M = window.MAPA_BOG;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LS = { get(k){try{return localStorage.getItem(k)}catch{return null}}, set(k,v){try{localStorage.setItem(k,v)}catch{}} };

/* ---------- Config -> modelo de posiciones ---------- */
function expandir(lista){
  const out = [];
  for (const item of lista || []) {
    const m = String(item).trim().match(/^([A-Za-z]*)(\d+)\s*-\s*\1?(\d+)$/i);
    if (m) for (let i = +m[2]; i <= +m[3]; i++) out.push(m[1].toUpperCase() + i);
    else out.push(String(item).trim().toUpperCase());
  }
  return out;
}
const RESTR = new Set(expandir(C.restringidas));
// Posiciones compartidas: la primera de cada grupo es la clave que se muestra en pantalla.
const MIEMBROS = {}, CLAVE = {};
(C.posiciones_compartidas || []).forEach(g => { const m = g.map(x => String(x).toUpperCase()); MIEMBROS[m[0]] = m; m.forEach(x => { CLAVE[x] = m[0]; }); });
const ZONAS = C.zonas.map(z => ({ ...z, lista: expandir(z.posiciones).filter(p => (C.pantalla.mostrar_restringidas || !RESTR.has(p)) && (!CLAVE[p] || CLAVE[p] === p)) }))
                     .filter(z => z.lista.length);
const ZONA_DE = {};
ZONAS.forEach(z => z.lista.forEach(p => { ZONA_DE[p] ??= z; (MIEMBROS[p] || []).forEach(m => { ZONA_DE[m] ??= z; }); }));
function elegirMiembro(clave, porPos){
  const ms = MIEMBROS[clave] || [clave];
  return ms.find(m => porPos[m] && (porPos[m].en_posicion || porPos[m].llegada)) || ms.find(m => porPos[m]) || clave;
}
const TODAS = ZONAS.flatMap(z => z.lista);

function requeridas(pos, v){
  const ex = C.excepciones?.[pos];
  if (ex && ex.requiere != null) return ex.requiere;
  if (RESTR.has(pos)) return C.reglas.restringida_requiere;
  let r = ZONA_DE[pos]?.requiere ?? C.reglas.por_defecto;
  if (v?.transito_mixto) r = Math.max(r, C.reglas.transito_mixto_requiere);
  return r;
}
const minutos = iso => iso ? Math.round((Date.parse(iso) - Date.now()) / 60000) : null;
function exige(v){
  if (!v) return false;
  if (v.en_posicion) return true;
  const m = v.llegada ? minutos(v.llegada.hora) : null;
  return m != null && m <= C.reglas.anticipacion_min;
}
function evaluar(pos, v){
  const req = requeridas(pos, v);
  const asig = v?.escaleras?.length || 0;
  const camino = v?.en_camino?.length || 0;
  const enPos = !!v?.en_posicion;
  const mLlega = v?.llegada ? minutos(v.llegada.hora) : null;
  const hayAvion = enPos || !!v?.llegada;
  let estado;
  if (!hayAvion && C.reglas.solo_con_vuelo) estado = 'lib';
  else if (!exige(v) && C.reglas.solo_con_vuelo) estado = 'prox';
  else if (asig < req) estado = 'def';
  else if (RESTR.has(pos)) estado = 'res';
  else estado = 'ok';
  return { pos, v, req, asig, camino, enPos, mLlega, zona: ZONA_DE[pos], restr: RESTR.has(pos),
           falta: Math.max(0, req - asig), sobra: hayAvion ? Math.max(0, asig - req) : asig, estado };
}

/* ---------- Red de vías (para recorridos simulados) ---------- */
const RUTAS = (() => {
  const N = M.nodos, T = M.tramos;
  function proyectar(p){
    let best = null;
    for (const [ia, ib] of T) {
      const a = N[ia], b = N[ib], dx = b[0] - a[0], dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      const q = [a[0] + t * dx, a[1] + t * dy], d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (!best || d < best.d) best = { q, d, ia, ib };
    }
    return best;
  }
  return function ruta(p, q){
    const P = proyectar(p), Q = proyectar(q);
    const pts = { ...N, _p: P.q, _q: Q.q }, ady = {};
    const une = (a, b) => { const d = Math.hypot(pts[a][0] - pts[b][0], pts[a][1] - pts[b][1]); (ady[a] ??= []).push([b, d]); (ady[b] ??= []).push([a, d]); };
    T.forEach(([a, b]) => une(a, b));
    une('_p', P.ia); une('_p', P.ib); une('_q', Q.ia); une('_q', Q.ib);
    if ((P.ia === Q.ia && P.ib === Q.ib)) une('_p', '_q');
    const dist = { _p: 0 }, prev = {}, vis = new Set();
    for (;;) {
      let u = null;
      for (const k in dist) if (!vis.has(k) && (u === null || dist[k] < dist[u])) u = k;
      if (u === null || u === '_q') break;
      vis.add(u);
      for (const [w, d] of ady[u] || []) if (dist[u] + d < (dist[w] ?? Infinity)) { dist[w] = dist[u] + d; prev[w] = u; }
    }
    const camino = [];
    for (let k = '_q'; k; k = prev[k]) camino.unshift(pts[k]);
    return [p, ...camino, q];
  };
})();

/* ---------- Puntos del mapa: lado del avión y base GSE ---------- */
const PMAP = C.mapa.posiciones;
function puntoSlot(pos, slot){
  const [x, y, h = 0] = PMAP[pos] || PMAP[CLAVE[pos]] || [0, 0, 0];
  const r = h * Math.PI / 180, f = [Math.sin(r), -Math.cos(r)], d = [Math.cos(r), Math.sin(r)];
  const lx = -10, ly = slot === 0 ? -5 : 9;
  return { x: x + d[0] * lx - f[0] * ly, y: y + d[1] * lx - f[1] * ly, rumbo: h + 90 };
}
function puntoBase(i){
  const b = C.mapa.bases[i % C.mapa.bases.length], k = Math.floor(i / C.mapa.bases.length);
  return { x: b.x - 30 + (k % 6) * 12, y: b.y - 8 + Math.floor(k / 6) * 9 };
}

/* ---------- Simulación interna (solo si datos.usar_mock = true) ---------- */
const MUNDO = (() => {
  const VEL = 38;                       // px/s simulados (acelerado para la demo)
  const rnd = n => Math.floor(Math.random() * n);
  const de = a => a[rnd(a.length)];
  const iso = min => new Date(Date.now() + min * 60000).toISOString();
  const aer = ['A320', 'A320', 'A319', 'A321', 'A320N'];
  const cia = ['AV', 'AV', 'AV', 'LA', 'CM', 'JA', 'P5'];
  const nac = ['MDE', 'CTG', 'CLO', 'BAQ', 'SMR', 'BGA', 'PEI', 'ADZ', 'CUC', 'PSO', 'MTR', 'EYP', 'LET', 'NVA'];
  const unidades = [
    ...Array.from({length:10}, (_, i) => ({ nombre: 'TST ' + (16 + i), tipo: 'carro' })),
    ...Array.from({length:20}, (_, i) => ({ nombre: 'AESC ' + String(i + 1).padStart(2, '0'), tipo: 'tiro' })),
    ...Array.from({length:24}, (_, i) => ({ nombre: 'LEA ' + String(58 + i).padStart(3, '0'), tipo: 'tiro' }))
  ];
  const vuelos = {};
  const P = C.mapa.posiciones;

  function nuevoVuelo(clave, inicial){
    const pos = de(MIEMBROS[clave] || [clave]);
    if (Math.random() < 0.4) return { posicion: clave };
    const c = de(cia), n = 4000 + rnd(2900) * 2;
    const enPos = inicial ? Math.random() < 0.6 : false;
    const tLlega = enPos ? -(5 + rnd(40)) : inicial ? 3 + rnd(55) : 10 + rnd(50);
    const v = { posicion: pos, aeronave: de(aer), en_posicion: enPos, transito_mixto: !RESTR.has(pos) && Math.random() < 0.08,
      salida: { vuelo: `${c} ${n + 1}`, destino: de(nac), hora: iso(tLlega + 45 + rnd(40)) } };
    if (!(enPos && Math.random() < 0.12)) v.llegada = { vuelo: `${c} ${n}`, origen: de(nac), hora: iso(tLlega) };
    return v;
  }
  function enviar(u, destino, tipo){
    const meta = tipo === 'pos' ? puntoSlot(destino, u.slot) : puntoBase(u.i);
    u.dest = tipo === 'pos' ? destino : null;
    u.ruta = RUTAS([u.x, u.y], [meta.x, meta.y]);
    u.rumboFinal = meta.rumbo ?? u.rumbo;
    u.estado = 'camino';
  }
  function init(){
    TODAS.forEach(p => { vuelos[p] = nuevoVuelo(p, true); });
    unidades.forEach((u, i) => { Object.assign(u, { i, ...puntoBase(i), rumbo: 90, estado: 'base', dest: null, ruta: [], rastro: [], slot: 0 }); });
    const libres = [...unidades].sort(() => Math.random() - 0.5);
    for (const p of TODAS) {
      if (!exige(vuelos[p]) || !P[p]) continue;
      const req = requeridas(p, vuelos[p]);
      const k = Math.random() < 0.12 ? req - 1 : req;
      for (let s = 0; s < k && libres.length; s++) {
        const u = libres.pop(); u.slot = s; u.dest = p; u.estado = 'posicion';
        Object.assign(u, puntoSlot(p, s));
      }
    }
  }
  function mover(dt){
    const ahora = performance.now() / 1000;
    for (const u of unidades) {
      if (u.estado !== 'camino') continue;
      let paso = VEL * dt;
      while (paso > 0 && u.ruta.length > 1) {
        const [nx, ny] = u.ruta[1], dx = nx - u.x, dy = ny - u.y, d = Math.hypot(dx, dy);
        if (d < 0.01) { u.ruta.shift(); continue; }
        u.rumbo = Math.atan2(dx, -dy) * 180 / Math.PI;
        if (d <= paso) { u.x = nx; u.y = ny; u.ruta.shift(); paso -= d; } else { u.x += dx / d * paso; u.y += dy / d * paso; paso = 0; }
      }
      const ult = u.rastro[u.rastro.length - 1];
      if (!ult || Math.hypot(ult[0] - u.x, ult[1] - u.y) > 3) u.rastro.push([u.x, u.y, ahora]);
      if (u.ruta.length <= 1) { u.estado = u.dest ? 'posicion' : 'base'; u.rumbo = u.rumboFinal; }
    }
    for (const u of unidades) while (u.rastro.length && ahora - u.rastro[0][2] > C.mapa.rastro_seg) u.rastro.shift();
  }
  function despachar(){
    for (const p of TODAS) {
      const v = vuelos[p];
      if (v.salida && minutos(v.salida.hora) < 0) {
        vuelos[p] = nuevoVuelo(p, false);
        unidades.filter(u => u.dest === p).forEach(u => enviar(u, null, 'base'));
      } else if (v.llegada && !v.en_posicion && minutos(v.llegada.hora) <= 0) v.en_posicion = true;
    }
    for (const p of TODAS) {
      if (!P[p]) continue;
      const v = vuelos[p], need = exige(v) ? requeridas(p, v) : 0;
      const tiene = unidades.filter(u => u.dest === p);
      if (tiene.length > need) tiene.slice(need).forEach(u => enviar(u, null, 'base'));
      else if (tiene.length < need && Math.random() < 0.18) {
        const libres = unidades.filter(u => !u.dest);
        if (!libres.length) continue;
        const [x, y] = P[p];
        libres.sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y));
        const u = libres[0], usados = new Set(tiene.map(t => t.slot));
        u.slot = usados.has(0) ? 1 : 0;
        enviar(u, p, 'pos');
      }
    }
    if (Math.random() < 0.06) {
      const enPos = unidades.filter(u => u.estado === 'posicion');
      if (enPos.length) enviar(de(enPos), null, 'base');      // novedad: una escalera se retira
    }
  }
  function foto(){
    return {
      generado: new Date().toISOString(), fuente: 'mock',
      posiciones: TODAS.map(p => ({ ...vuelos[p],
        escaleras: unidades.filter(u => u.dest === p && u.estado === 'posicion').map(u => u.nombre),
        en_camino: unidades.filter(u => u.dest === p && u.estado === 'camino').map(u => u.nombre) })),
      unidades: unidades.map(u => ({ nombre: u.nombre, tipo: u.tipo, x: u.x, y: u.y, rumbo: u.rumbo, estado: u.estado, posicion: u.dest, rastro: u.rastro }))
    };
  }
  return { init, mover, despachar, foto, lista: () => unidades };
})();

/* ---------- Georreferencia (datos reales con lat/lon) ---------- */
const GEO = (() => {
  const g = C.mapa.georef || [];
  if (g.length < 3) return null;
  const [a, b, c] = g;
  const det = (a.lon * (b.lat - c.lat) - a.lat * (b.lon - c.lon) + (b.lon * c.lat - c.lon * b.lat));
  if (!det) return null;
  const sol = k => {
    const A = (a[k] * (b.lat - c.lat) - a.lat * (b[k] - c[k]) + (b[k] * c.lat - c[k] * b.lat)) / det;
    const B = (a.lon * (b[k] - c[k]) - a[k] * (b.lon - c.lon) + (b.lon * c[k] - c.lon * b[k])) / det;
    const D = (a.lon * (b.lat * c[k] - c.lat * b[k]) - a.lat * (b.lon * c[k] - c.lon * b[k]) + a[k] * (b.lon * c.lat - c.lon * b.lat)) / det;
    return (lon, lat) => A * lon + B * lat + D;
  };
  const fx = sol('x'), fy = sol('y');
  return (lat, lon) => [fx(lon, lat), fy(lon, lat)];
})();
const rastrosReales = {};
function normalizarUnidades(lista){
  const ahora = performance.now() / 1000, slots = {};
  let ib = 0;
  return (lista || []).map(u => {
    let x = u.x, y = u.y, rumbo = u.rumbo;
    if ((x == null || y == null) && GEO && u.lat != null) [x, y] = GEO(u.lat, u.lon);
    // Sin calibración GPS: se dibuja junto a la posición asignada, o en la base si está libre.
    if (x == null || y == null) {
      if (u.posicion && (PMAP[u.posicion] || PMAP[CLAVE[u.posicion]])) {
        const k = CLAVE[u.posicion] || u.posicion, s = slots[k] = (slots[k] ?? -1) + 1, p = puntoSlot(u.posicion, s);
        x = p.x; y = p.y; rumbo ??= p.rumbo;
      } else { const p = puntoBase(ib++); x = p.x; y = p.y; rumbo ??= 90; }
    }
    const r = (rastrosReales[u.nombre] ??= []);
    const ult = r[r.length - 1];
    if (!ult || ult[0] !== x || ult[1] !== y) r.push([x, y, ahora]);
    while (r.length && ahora - r[0][2] > C.mapa.rastro_seg) r.shift();
    return { ...u, x, y, rumbo: rumbo ?? 0, tipo: /^TST/i.test(u.nombre) ? 'carro' : (u.tipo || 'tiro'), rastro: r };
  }).filter(Boolean);
}

/* ---------- Estado compartido ---------- */
let unidadesReales = [], datos = null, evals = [], ultimaOk = null, errorFuente = '', simulacion = !!C.datos.usar_mock, firma = '';
const fmt = new Intl.DateTimeFormat('es-CO', { timeZone: C.zona_horaria, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const fmtHM = new Intl.DateTimeFormat('es-CO', { timeZone: C.zona_horaria, hour: '2-digit', minute: '2-digit', hour12: false });
const hm = iso => { const t = Date.parse(iso); return isNaN(t) ? '' : fmtHM.format(t); };
window.CCO = { C, M, ZONAS, CLAVE, evals: () => evals, unidades: () => (simulacion ? MUNDO.lista() : unidadesReales), hm, minutos, esc };

function aplicar(d, forzar){
  if (!d || !Array.isArray(d.posiciones)) throw new Error('El JSON debe tener "posiciones": [ ... ]');
  datos = d;
  if (!simulacion) unidadesReales = normalizarUnidades(d.unidades);
  ultimaOk = d.generado ? new Date(d.generado) : new Date();
  const porPos = {};
  d.posiciones.forEach(p => { porPos[String(p.posicion).trim().toUpperCase()] = p; });
  evals = ZONAS.map(z => ({ z, items: z.lista.map(clave => {
    const pos = elegirMiembro(clave, porPos), e = evaluar(pos, porPos[pos]);
    e.clave = clave; e.grupo = MIEMBROS[clave] || null;
    return e;
  }) }));
  const f = evals.flatMap(g => g.items).map(e => [e.pos, e.estado, e.asig, e.req, e.camino, e.v?.salida?.vuelo, e.mLlega, (e.v?.escaleras || []).join(',')].join(':')).join('|');
  if (forzar || f !== firma) { firma = f; render(); refrescarTip(); }
  window.CCOMapa?.actualizar?.();
  revisarAlarma(true);
}

/* ---------- Vista cuadros ---------- */
const ICO_ESC = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20h5v-4h4v-4h4V8h5V5h-8v4h-4v4H5v4H3z"/></svg>';
const enMin = m => m <= 0 ? 'ya' : m < 60 ? `en ${m} min` : `en ${Math.floor(m / 60)} h ${m % 60} min`;
function lineaEstado(e){
  const v = e.v || {}, partes = [];
  if (e.estado === 'def') partes.push(e.falta === 1 ? 'Falta 1' : `Faltan ${e.falta}`);
  if (e.camino) partes.push(`${e.camino} en camino`);
  if (e.estado === 'lib') partes.push(e.asig ? `${e.asig} escalera${e.asig > 1 ? 's' : ''} sin avión` : 'Libre');
  else if (e.enPos) {
    const ms = v.salida ? minutos(v.salida.hora) : null;
    partes.push(ms != null && ms <= 30 ? `Sale ${enMin(ms)}` : 'En posición');
  } else if (e.mLlega != null) partes.push(`Llega ${enMin(e.mLlega)}`);
  if (e.sobra && e.estado !== 'lib') partes.push(`+${e.sobra} de más`);
  return partes.map(esc).join(' · ') + (v.transito_mixto ? ' · <span class="mx">Tránsito mixto</span>' : '');
}
window.CCO.lineaEstado = lineaEstado;
window.CCO.ICO_ESC = ICO_ESC;
const ETQ = { def: 'Faltan escaleras', ok: 'Completa', res: 'Restringida', prox: 'Avión por llegar', lib: 'Libre' };
window.CCO.ETQ = ETQ;
function card(e){
  const v = e.v || {};
  const fila = (t, f, c) => f ? `<div class="fl"><span class="t">${t}</span><b>${esc(f.vuelo)}</b><span class="c">${esc(c)}</span><span class="h">${hm(f.hora)}</span></div>` : '';
  const chip = e.estado === 'lib' && !e.asig ? '' : `<span class="esc">${ICO_ESC}${e.asig}/${e.req}</span>`;
  const lista = (v.escaleras || []).join(', ');
  return `<article class="card s-${e.estado}" id="p-${esc(e.pos)}"${lista ? ` data-esc="${esc(lista)}"` : ''}
    aria-label="Posición ${esc(e.pos)}, ${ETQ[e.estado]}, escaleras ${e.asig} de ${e.req}"><div class="in">
    <div class="top"><span class="pos">${esc(e.pos)}${e.grupo ? `<small class="gr">${e.grupo.map(esc).join('·')}</small>` : ''}</span>${chip}</div>
    ${fila('Llega', v.llegada, v.llegada?.origen)}${fila('Sale', v.salida, v.salida?.destino)}
    <div class="st">${lineaEstado(e)}</div>
  </div></article>`;
}
function render(){
  const all = evals.flatMap(g => g.items);
  const cuenta = s => all.filter(e => e.estado === s).length;
  const def = all.filter(e => e.estado === 'def');
  const faltan = def.reduce((a, e) => a + e.falta, 0);
  $('#sum').innerHTML = [
    ['def', def.length, 'En déficit'], ['ok', cuenta('ok'), 'Completas'],
    ...(C.pantalla.mostrar_restringidas ? [['res', cuenta('res'), 'Restringidas']] : []), ['', faltan, 'Escaleras faltantes']
  ].map(([c, n, t]) => `<div class="k ${c}"><b>${n}</b><span>${t}</span></div>`).join('');
  const al = $('#alerta');
  al.classList.toggle('vacia', !def.length);
  al.innerHTML = def.length ? `<span>${faltan === 1 ? 'Falta 1 escalera' : `Faltan ${faltan} escaleras`} en:</span>` +
    def.map(e => `<a href="#p-${esc(e.pos)}" data-pos="${esc(e.pos)}">${esc(e.pos)}</a>`).join('') : '';
  $('#zonas').innerHTML = evals.map(({ z, items }) => {
    const zd = items.filter(e => e.estado === 'def').length;
    return `<section class="zona"><div class="zh"><i class="zc" style="background:${esc(z.color)}"></i><h2>${esc(z.nombre)}</h2>
      <span class="r">${z.requiere === 2 ? 'Doble escalera' : z.requiere + ' escalera'}</span>
      ${zd ? `<span class="zd">${zd} en déficit</span>` : ''}</div>
      <div class="grid">${items.map(card).join('')}</div></section>`;
  }).join('');
  ajustar();
  reloj();
}

/* ---------- Todo en una pantalla, sin scroll ---------- */
function ajustar(){
  const root = document.documentElement, main = $('#zonas');
  if (vista === 'mapa') { root.classList.add('tv'); return; }
  if (!C.pantalla.sin_scroll || !evals.length) { root.classList.remove('tv'); return; }
  const cs = getComputedStyle(main);
  const W = main.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const H = window.innerHeight - main.getBoundingClientRect().top - window.scrollY - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const gap = 8, zh = 30, nz = evals.length;
  let best = null;
  for (let c = 2; c <= 24; c++) {
    const filas = evals.reduce((a, g) => a + Math.ceil(g.items.length / c), 0);
    const cw = (W - (c - 1) * gap) / c;
    const ch = (H - nz * zh - (nz - 1) * gap - (filas - nz) * gap) / filas;
    if (ch <= 0 || cw <= 0) continue;
    const s = Math.min(cw / 1.7, ch);
    if (!best || s > best.s) best = { c, ch: Math.floor(ch), s };
  }
  const cabe = best && best.ch >= C.pantalla.alto_min_tarjeta && W >= 560;
  root.classList.toggle('tv', !!cabe);
  if (cabe) { root.style.setProperty('--cols', best.c); root.style.setProperty('--ch', best.ch + 'px'); }
}
window.addEventListener('resize', () => { clearTimeout(ajustar.t); ajustar.t = setTimeout(ajustar, 120); });

function reloj(){
  const ahora = new Date();
  $('#clock').textContent = fmtHM.format(ahora);
  if (!ultimaOk) { reintento(); return; }
  const seg = Math.max(0, Math.round((ahora - ultimaOk) / 1000));
  if (!ultimaOk) return;
  const hace = seg < 60 ? `hace ${seg} s` : `hace ${Math.round(seg / 60)} min`;
  const vencido = seg > C.datos.vencidos_min * 60;
  const u = $('#upd');
  u.textContent = `Última actualización: ${fmt.format(ultimaOk)} (${hace})${vencido ? ' · datos desactualizados' : ''}`;
  u.classList.toggle('stale', vencido);
  const av = $('#aviso'), mostrar = !!errorFuente && !!datos;
  if (av.hidden !== !mostrar) { av.hidden = !mostrar; ajustar(); }
  av.textContent = errorFuente;
  const cx = $('#conexion .cx-t');
  if (cx && !simulacion) cx.textContent = `Reintentando en ${Math.max(0, Math.ceil((proximoIntento - Date.now()) / 1000))} s`;
}

/* ---------- Tooltip de escaleras (propio: el nativo del navegador se ve mal en la TV) ----------
   Solo aparece si la posición tiene escaleras asignadas (atributo data-esc de la tarjeta). */
const tip = Object.assign(document.createElement('div'), { className: 'tip', hidden: true });
tip.setAttribute('role', 'tooltip');
document.body.appendChild(tip);
let tipId = null;
function ponerTip(card){
  const texto = card?.dataset?.esc;
  tipId = card?.id || null;
  if (!texto) { tip.hidden = true; return; }
  tip.textContent = texto;
  tip.hidden = false;
  const r = card.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
  const x = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8));
  let y = r.top - h - 10, abajo = false;
  if (y < 8) { y = r.bottom + 10; abajo = true; }
  tip.classList.toggle('abajo', abajo);
  tip.style.setProperty('--fx', `${Math.round(r.left + r.width / 2 - x)}px`);
  tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}
function refrescarTip(){ if (tipId) ponerTip(document.getElementById(tipId)); }
document.addEventListener('mouseover', ev => {
  const c = ev.target.closest?.('.card') || null;
  if ((c?.id || null) !== tipId) ponerTip(c);
});
document.documentElement.addEventListener('mouseleave', () => ponerTip(null));
window.addEventListener('resize', () => ponerTip(null));

/* ---------- Fuente de datos real ---------- */
let proximoIntento = 0;
async function leerFuente(){
  if (simulacion) return;
  proximoIntento = Date.now() + C.datos.refresco_seg * 1000;
  try {
    const r = await fetch(C.datos.fuente + '?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status === 404 ? `no existe ${C.datos.fuente}` : 'HTTP ' + r.status);
    let d;
    try { d = await r.json(); } catch { throw new Error(`${C.datos.fuente} no es un JSON válido`); }
    aplicar(d, !datos);
    errorFuente = '';
    $('#src').hidden = !d.simulado; $('#src').textContent = 'Vuelos simulados';
    pintarConexion();
  } catch (err) {
    errorFuente = `Error de conexión: ${err.message === 'Failed to fetch' ? `no se pudo leer ${C.datos.fuente}` : err.message}.` +
      (datos ? ` Se muestra el último dato recibido (${fmt.format(ultimaOk)}).` : '');
    pintarConexion();
    reloj();
  }
}
function reintento(){ const cx = $('#conexion .cx-t'); if (cx && !simulacion) cx.textContent = `Reintentando en ${Math.max(0, Math.ceil((proximoIntento - Date.now()) / 1000))} s`; }
function pintarConexion(){
  const sin = !!errorFuente && !datos, box = $('#conexion');
  box.hidden = !sin;
  if (sin) box.querySelector('.cx-d').textContent = errorFuente.replace(/^Error de conexión: /, '');
  document.documentElement.classList.toggle('sin-datos', sin);
}

/* ---------- Tema claro / oscuro ---------- */
let modoTema = LS.get('cco-tema') || C.tema.modo;
const hhmm = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
function temaAuto(){
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: C.zona_horaria, hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(new Date()).map(x => [x.type, x.value]));
  const min = (+p.hour % 24) * 60 + +p.minute;
  return min >= hhmm(C.tema.claro_desde) && min < hhmm(C.tema.oscuro_desde) ? 'claro' : 'oscuro';
}
function aplicarTema(){
  const t = modoTema === 'auto' ? temaAuto() : modoTema;
  const root = document.documentElement;
  if (root.dataset.tema !== t) { root.dataset.tema = t; window.CCOMapa?.tema?.(t); }
  $('#tema-txt').textContent = modoTema === 'auto' ? `Auto (${t})` : t === 'claro' ? 'Claro' : 'Oscuro';
  $('#tema').setAttribute('aria-label', `Tema: ${$('#tema-txt').textContent}. Cambiar`);
}
$('#tema').addEventListener('click', () => {
  modoTema = { auto: 'claro', claro: 'oscuro', oscuro: 'auto' }[modoTema] || 'auto';
  LS.set('cco-tema', modoTema); aplicarTema();
});

/* ---------- Vista: cuadros o mapa ---------- */
let vista = location.hash === '#mapa' ? 'mapa' : location.hash === '#cuadros' ? 'cuadros' : (LS.get('cco-vista') || C.pantalla.vista_inicial);
function ponerVista(v){
  vista = v === 'mapa' ? 'mapa' : 'cuadros';
  LS.set('cco-vista', vista);
  document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === vista)));
  $('#zonas').hidden = vista !== 'cuadros';
  $('#mapa').hidden = vista !== 'mapa';
  document.documentElement.dataset.vista = vista;
  if (vista === 'mapa') {
    if (!window.CCOMapa) $('#mapa').innerHTML = '<p class="nomapa">No se pudo cargar el mapa (mapa.js).</p>';
    else window.CCOMapa.mostrar($('#mapa'), document.documentElement.dataset.tema);
  } else window.CCOMapa?.ocultar?.();
  ajustar();
}
document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => ponerVista(b.dataset.v)));
window.addEventListener('hashchange', () => { if (location.hash === '#mapa' || location.hash === '#cuadros') ponerVista(location.hash.slice(1)); });
$('#alerta').addEventListener('click', ev => {
  const a = ev.target.closest('a[data-pos]');
  if (!a) return;
  ev.preventDefault();
  if (vista === 'mapa') window.CCOMapa?.enfocar?.(a.dataset.pos);
  else document.getElementById('p-' + a.dataset.pos)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
});

/* ---------- Audio ---------- */
let ctx = null, muted = LS.get('cco-mute') === '1', ultimoBeep = 0, defPrevio = new Set();
const ICO_ON = 'M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z';
const ICO_OFF = 'M16.5 12A4.5 4.5 0 0 0 14 8v2.2l2.5 2.5V12zM19 12c0 .9-.2 1.8-.5 2.6l1.5 1.5A9 9 0 0 0 14 3.2v2.1A7 7 0 0 1 19 12zM4.3 3 3 4.3 7.7 9H3v6h4l5 5v-6.7l4.3 4.3c-.7.5-1.4.9-2.3 1.1v2.1a9 9 0 0 0 3.7-1.8l2 2 1.3-1.3L4.3 3zM12 4 9.9 6.1 12 8.2V4z';
function pintarMute(){
  const bloqueado = !ctx || ctx.state !== 'running';
  $('#mute').setAttribute('aria-pressed', String(muted));
  $('#mute-ico').setAttribute('d', muted ? ICO_OFF : ICO_ON);
  $('#mute-txt').textContent = muted ? 'Silenciado' : bloqueado ? 'Sonido bloqueado · tocar' : 'Sonido activo';
}
async function desbloquear(){
  try { ctx ??= new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state !== 'running') await ctx.resume(); } catch {}
  pintarMute();
}
function beep(tonos = C.alarma.tonos_hz){
  if (!ctx || ctx.state !== 'running') return;
  let t = ctx.currentTime + 0.02;
  for (let rep = 0; rep < 2; rep++) for (const f of tonos) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'square'; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(C.alarma.volumen, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.2);
    t += 0.22;
  }
}
function revisarAlarma(porDatos){
  const def = new Set(evals.flatMap(g => g.items).filter(e => e.estado === 'def').map(e => e.pos));
  const nuevo = [...def].some(p => !defPrevio.has(p));
  defPrevio = def;
  if (!def.size || muted) return;
  const ahora = Date.now();
  if ((porDatos && nuevo) || ahora - ultimoBeep >= C.alarma.repetir_seg * 1000) { ultimoBeep = ahora; beep(); }
}

/* ---------- Eventos ---------- */
$('#titulo').textContent = C.titulo;
document.title = C.titulo;
$('#src').hidden = !simulacion;
if (!C.pantalla.mostrar_restringidas) document.querySelector('.d-res')?.parentElement.remove();
const cerrarVelo = () => { $('#veil').hidden = true; };
$('#activar').addEventListener('click', async () => { muted = false; LS.set('cco-mute', '0'); await desbloquear(); beep([660, 990]); cerrarVelo(); });
$('#sin-son').addEventListener('click', () => { muted = true; LS.set('cco-mute', '1'); pintarMute(); cerrarVelo(); });
$('#mute').addEventListener('click', async () => {
  const bloqueado = !ctx || ctx.state !== 'running';
  if (bloqueado && !muted) { await desbloquear(); return; }
  muted = !muted; LS.set('cco-mute', muted ? '1' : '0');
  if (!muted) await desbloquear();
  pintarMute();
});
$('#probar').addEventListener('click', async () => { await desbloquear(); beep(); });
$('#opc').addEventListener('click', () => { $('#panel').hidden = false; });
$('#cerrar').addEventListener('click', () => { $('#panel').hidden = true; });
document.addEventListener('keydown', ev => { if (ev.key === 'Escape') $('#panel').hidden = true; });
$('#aplicar').addEventListener('click', () => {
  try { const d = JSON.parse($('#json').value); d._pegado = true; simulacion = false; $('#src').textContent = 'JSON pegado'; aplicar(d, true); $('#json-err').textContent = ''; $('#panel').hidden = true; }
  catch (err) { $('#json-err').textContent = err.message; }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && ctx && ctx.state === 'suspended') ctx.resume().then(pintarMute, pintarMute); });

/* ---------- Arranque ---------- */
aplicarTema();
pintarMute();
if (simulacion) {
  MUNDO.init();
  aplicar(MUNDO.foto(), true);
  let t0 = performance.now();
  setInterval(() => { if (!simulacion) return; const t = performance.now(); MUNDO.mover(Math.min(0.5, (t - t0) / 1000)); t0 = t; }, 100);
  setInterval(() => { if (!simulacion) return; MUNDO.despachar(); aplicar(MUNDO.foto()); }, 1000);
} else {
  $('#src').hidden = true;
  leerFuente();
  setInterval(leerFuente, C.datos.refresco_seg * 1000);
  $('#reintentar').addEventListener('click', leerFuente);
}
setInterval(() => { reloj(); revisarAlarma(false); }, 1000);
setInterval(() => { aplicarTema(); if (datos && !simulacion) aplicar(datos, true); }, 30000);
ponerVista(vista);
}
