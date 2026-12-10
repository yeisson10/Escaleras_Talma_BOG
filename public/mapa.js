/* Vista de mapa 2D (SVG, sin librerías). Lee todo de window.CCO (app.js). */
{
const NS = 'http://www.w3.org/2000/svg';
const PXM = 0.62;
const VB0 = { x: 185, y: 168, w: 1665, h: 790 };        // recorte con todas las posiciones
const VEL = 38;                                          // velocidad de la simulación (px/s), para el tiempo estimado
let C, M, cont, svg, capas = {}, panel, det, listo = false, activo = false, vb = { ...VB0 }, anim = null, ultInter = 0, sel = null;
const placas = {}, uni = {}, vis = {};
const el = (tag, at = {}, padre) => { const e = document.createElementNS(NS, tag); for (const k in at) e.setAttribute(k, at[k]); if (padre) padre.appendChild(e); return e; };
const CCOa = () => window.CCO;

function avionD(){
  const L = 37.6, h = L / 2;
  const p = [[0,-h],[1.2,-h+3],[2,-h+7],[2,-4],[17,3],[17,5],[2,2],[2,h-6],[6.2,h-2],[6.2,h-0.6],[1,h-1.5],[0,h]];
  const lado = p.slice(1, -1), todo = [...p, ...lado.reverse().map(([x, y]) => [-x, y])];
  return 'M' + todo.map(([x, y]) => `${(x * PXM).toFixed(2)},${(y * PXM).toFixed(2)}`).join('L') + 'Z';
}
const AVION = avionD();
// Íconos vistos desde arriba, mirando hacia la derecha (este).
const ICONO = {
  carro: '<rect x="-8" y="-3.4" width="16" height="6.8" rx="1.6" class="u-car"/><rect x="3.6" y="-3.4" width="4.4" height="6.8" rx="1.2" class="u-cab"/><path d="M-6.5 0H3" class="u-esc"/><path d="M-6 -1.8H2.5M-6 1.8H2.5" class="u-esc2"/>',
  tiro:  '<rect x="-6" y="-3" width="11" height="6" rx="1" class="u-tiro"/><path d="M5 0H10M5 -2L9 0L5 2" class="u-barra"/><path d="M-4.5 0H3.5" class="u-esc"/><path d="M-4.5 -1.6H3M-4.5 1.6H3" class="u-esc2"/>'
};

/* ---------- Plano base ---------- */
function dibujarBase(){
  const g = capas.base;
  el('rect', { x: -200, y: -200, width: M.ancho + 400, height: M.alto + 400, class: 'b-pasto' }, g);
  for (const [x1, y1, x2, y2, w] of M.rodajes) { el('line', { x1, y1, x2, y2, 'stroke-width': w, class: 'b-rod' }, g); el('line', { x1, y1, x2, y2, class: 'b-eje' }, g); }
  for (const pol of M.plataformas) el('polygon', { points: pol.join(' '), class: 'b-plat' }, g);
  for (const v of M.vias) el('polyline', { points: v.join(' '), class: 'b-via' }, g);
  for (const [x1, y1, x2, y2] of M.edificios) el('rect', { x: x1, y: y1, width: x2 - x1, height: y2 - y1, rx: 4, class: 'b-edif' }, g);
  for (const r of M.rotulos) el('text', { x: r.x, y: r.y, class: 'b-rot' }, g).textContent = r.t;
  for (const b of C.mapa.bases) {
    el('rect', { x: b.x - 40, y: b.y - 16, width: 80, height: 34, rx: 6, class: 'b-base' }, g);
    b._t = b.rotulo === 'izquierda' ? el('text', { x: b.x - 46, y: b.y + 4, class: 'b-baset', 'text-anchor': 'end' }, capas.zonas) : el('text', { x: b.x, y: b.y + 42, class: 'b-baset' }, capas.zonas);
  }
  const activas = Object.fromEntries(CCOa().ZONAS.map(z => [z.id, z]));
  for (const z of C.zonas) {
    if (!z.mapa) continue;
    const za = activas[z.id];
    const gz = el('g', { class: 'zona', style: `--zc:${z.color}` }, capas.zonas);
    el('polygon', { points: z.mapa.join(' '), class: 'z-area' }, gz);
    const x0 = Math.min(...z.mapa.map(p => p[0])), y0 = Math.min(...z.mapa.map(p => p[1]));
    const t = el('text', { x: x0 + 2, y: y0 - 7, class: 'z-nom' }, gz); t.textContent = z.nombre.toUpperCase();
    const r = el('tspan', { class: 'z-res', dx: 10 }, t);
    if (za) { za._res = r; gz.addEventListener('click', () => verZona(za)); }
    else { gz.classList.add('sin'); r.textContent = 'sin escaleras'; }
  }
}

/* ---------- Posiciones ---------- */
function tamPlaca(id){
  return Math.max(32, tamBase(id));
}
function tamBase(id){
  const [x, y] = C.mapa.posiciones[id];
  let d = Infinity;
  for (const k of CCOa().ZONAS.flatMap(z => z.lista)) { if (k === id || !C.mapa.posiciones[k]) continue; const [a, b] = C.mapa.posiciones[k]; d = Math.min(d, Math.max(Math.abs(a - x) * 0.85, Math.abs(b - y) * 1.25)); }
  return Math.max(30, Math.min(54, d - 3));
}
function crearPlaca(id){
  const [x, y, h = 0] = C.mapa.posiciones[id];
  const W = tamPlaca(id), H = W * 0.66, s = W / 34;
  const r = h * Math.PI / 180, f = [Math.sin(r), -Math.cos(r)];
  const g = el('g', { class: 'st', 'data-pos': id }, capas.stands);
  const av = el('path', { d: AVION, transform: `translate(${x} ${y}) rotate(${h})`, class: 'avion' }, g);
  const off = 8 + (Math.abs(f[0]) > 0.5 ? W : H) / 2;
  const tx = x + f[0] * off, ty = y + f[1] * off;
  const pl = el('g', { transform: `translate(${tx} ${ty}) scale(${s.toFixed(3)})`, class: 'placa' }, g);
  el('rect', { x: -19, y: -13, width: 38, height: 26, rx: 6, class: 'halo' }, pl);
  el('rect', { x: -17, y: -11, width: 34, height: 22, rx: 5, class: 'pl' }, pl);
  const num = el('text', { x: 0, y: -1, class: 'pn' }, pl); num.textContent = id;
  const sub = el('g', { class: 'pd' }, pl);
  const ex = el('g', { class: 'px', transform: 'translate(15 -10)' }, pl);
  el('circle', { r: 5.5 }, ex); el('text', { y: 0.5 }, ex).textContent = '!';
  const info = el('text', { x: x - f[0] * 18, y: y - f[1] * 18 + 2.5, class: 'pv' }, g);
  g.addEventListener('click', ev => { ev.stopPropagation(); detallePos(id); });
  return placas[id] = { g, av, sub, info, num };
}
function actualizar(){
  if (!listo) return;
  const { evals, esc, hm } = CCOa();
  const resumen = {};
  evals().forEach(({ z, items }) => {
    const r = resumen[z.id] = { req: 0, asig: 0, def: 0 };
    items.forEach(e => {
      const k = e.clave || e.pos;
      if (!C.mapa.posiciones[k]) return;
      const p = placas[k] || crearPlaca(k), v = e.v || {};
      if (p.num.textContent !== e.pos) p.num.textContent = e.pos;
      p.g.setAttribute('class', `st s-${e.estado}`);
      p.av.setAttribute('class', e.enPos ? 'avion' : e.estado === 'prox' ? 'avion fantasma' : 'avion oculto');
      let sub = '';
      if (e.estado === 'prox') sub = `<text y="8" class="pm">${e.mLlega != null ? (e.mLlega > 99 ? '+99' : e.mLlega) + '′' : ''}</text>`;
      else if (e.estado !== 'lib' || e.asig) {
        const n = Math.max(e.req, e.asig), w = (n - 1) * 6;
        for (let i = 0; i < n; i++) sub += `<circle cx="${-w / 2 + i * 6}" cy="6" r="2.1" class="${i < e.asig ? 'on' : ''}"/>`;
      }
      p.sub.innerHTML = sub;
      p.num.setAttribute('y', sub ? (e.estado === 'prox' ? -3 : -1.5) : 1);
      const f = v.salida || v.llegada;
      p.info.textContent = f ? `${v.salida ? v.salida.destino : v.llegada.origen} ${hm(f.hora)}` : '';
      p.g.querySelector('title')?.remove(); if (f) el('title', {}, p.g).textContent = `${id_(e.pos)} · ${f.vuelo}`;
      if (exigeOk(e)) { r.req += e.req; r.asig += Math.min(e.asig, e.req); }
      if (e.estado === 'def') r.def++;
    });
  });
  for (const z of CCOa().ZONAS) {
    const r = resumen[z.id]; if (!r || !z._res) continue;
    z._res.textContent = `${r.asig}/${r.req} escaleras${r.def ? ` · ${r.def} en déficit` : ''}`;
    z._res.classList.toggle('mal', !!r.def);
  }
  panelZonas(resumen);
  panelFalta();
  if (sel?.pos) detallePos(sel.pos, true);
}
const id_ = x => x;
const exigeOk = e => e.estado === 'def' || e.estado === 'ok' || e.estado === 'res';

/* ---------- Escaleras y recorridos ---------- */
function nodoUnidad(u){
  const g = el('g', { class: 'un', 'data-u': u.nombre }, capas.unidades);
  el('circle', { r: 9.5, class: 'uh' }, g);
  const ic = el('g', { class: 'ui' }, g); ic.innerHTML = ICONO[u.tipo === 'carro' ? 'carro' : 'tiro'];
  const t = el('text', { y: 17, class: 'ut' }, g); t.textContent = u.nombre;
  g.addEventListener('click', ev => { ev.stopPropagation(); detalleUnidad(u.nombre); });
  const tr = [0, 1, 2, 3].map(k => el('polyline', { class: `tr tr${k}` }, capas.rastros));
  const ru = el('polyline', { class: 'ru' }, capas.rutas);
  return uni[u.nombre] = { g, ic, tr, ru };
}
let ultLin = 0, ultimo = 0;
function cuadro(t){
  if (!activo) return;
  requestAnimationFrame(cuadro);
  if (document.hidden || t - ultimo < 33) return;
  const dt = Math.min(0.2, (t - ultimo) / 1000); ultimo = t;
  if (anim) {
    const k = Math.min(1, (t - anim.t0) / 600), e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    for (const p of ['x', 'y', 'w', 'h']) vb[p] = anim.de[p] + (anim.a[p] - anim.de[p]) * e;
    if (k >= 1) anim = null;
    ponerVB();
  } else if (ultInter && performance.now() - ultInter > 90000) { ultInter = 0; irA(VB0); }

  const lista = CCOa().unidades() || [], k = 1 - Math.exp(-dt * 10), vistos = new Set();
  const enBase = C.mapa.bases.map(() => 0);
  for (const u of lista) {
    vistos.add(u.nombre);
    const n = uni[u.nombre] || nodoUnidad(u);
    const s = vis[u.nombre] ??= { x: u.x, y: u.y, r: u.rumbo || 0 };
    s.x += (u.x - s.x) * k; s.y += (u.y - s.y) * k;
    s.r += (((u.rumbo || 0) - s.r + 540) % 360 - 180) * k;
    n.g.setAttribute('transform', `translate(${s.x.toFixed(1)} ${s.y.toFixed(1)})`);
    n.ic.setAttribute('transform', `rotate(${(s.r - 90).toFixed(1)})`);
    n.g.setAttribute('class', `un e-${u.estado || 'base'}${sel?.u === u.nombre ? ' sel' : ''}`);
    if (u.estado === 'base') { let bi = 0, bd = Infinity; C.mapa.bases.forEach((b, i) => { const d = Math.hypot(b.x - u.x, b.y - u.y); if (d < bd) { bd = d; bi = i; } }); enBase[bi]++; }
  }
  for (const nom in uni) if (!vistos.has(nom)) { uni[nom].g.remove(); uni[nom].tr.forEach(x => x.remove()); uni[nom].ru.remove(); delete uni[nom]; }
  C.mapa.bases.forEach((b, i) => { if (b._t) b._t.textContent = `${b.nombre.replace('Base GSE ', 'Base ')} · ${enBase[i]} libres`; });

  if (t - ultLin > 300) {
    ultLin = t;
    const ahora = performance.now() / 1000, R = C.mapa.rastro_seg;
    for (const u of lista) {
      const n = uni[u.nombre], pts = [...(u.rastro || []), [u.x, u.y, ahora]];
      const tramos = [[], [], [], []];
      for (let j = 1; j < pts.length; j++) {
        const edad = ahora - pts[j][2], q = Math.min(3, Math.floor((1 - Math.min(1, edad / R)) * 4));
        const tr = tramos[q]; if (!tr.length || tr._last !== j - 1) tr.push(null);
        tr.push(pts[j - 1], pts[j]); tr._last = j;
      }
      tramos.forEach((tr, q) => n.tr[q].setAttribute('points', tr.filter(Boolean).map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')));
      n.ru.setAttribute('points', u.estado === 'camino' && u.ruta ? [[u.x, u.y], ...u.ruta.slice(1)].map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ') : '');
    }
    panelMov(lista);
  }
}

/* ---------- Zoom y paneo ---------- */
function ponerVB(){
  svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
  cont.classList.toggle('cerca', vb.w < 1000);
  cont.classList.toggle('muy-cerca', vb.w < 560);
}
function irA(dest){ anim = { t0: performance.now(), de: { ...vb }, a: { ...dest } }; }
function encuadre(x0, y0, x1, y1, margen = 60){
  const r = svg.getBoundingClientRect(), asp = r.width / r.height || 2;
  let w = x1 - x0 + margen * 2, h = y1 - y0 + margen * 2;
  if (w / h < asp) w = h * asp; else h = w / asp;
  return { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w, h };
}
function verZona(z){
  ultInter = performance.now();
  const xs = z.mapa.map(p => p[0]), ys = z.mapa.map(p => p[1]);
  irA(encuadre(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)));
}
function enfocar(pos){
  const p = C.mapa.posiciones[pos] || C.mapa.posiciones[CCOa().CLAVE[pos]]; if (!p) return;
  ultInter = performance.now();
  irA(encuadre(p[0] - 120, p[1] - 70, p[0] + 120, p[1] + 70, 20));
  detallePos(pos);
}
function puntoSVG(ev){ const r = svg.getBoundingClientRect(), s = Math.max(vb.w / r.width, vb.h / r.height); return { x: vb.x + (ev.clientX - r.left - (r.width - vb.w / s) / 2) * s, y: vb.y + (ev.clientY - r.top - (r.height - vb.h / s) / 2) * s, s }; }
function controles(){
  svg.addEventListener('wheel', ev => {
    ev.preventDefault(); anim = null; ultInter = performance.now();
    const p = puntoSVG(ev), f = Math.exp(ev.deltaY * 0.0015), w = Math.min(2400, Math.max(260, vb.w * f)), k = w / vb.w;
    vb = { x: p.x - (p.x - vb.x) * k, y: p.y - (p.y - vb.y) * k, w, h: vb.h * k }; ponerVB();
  }, { passive: false });
  let arr = null;
  svg.addEventListener('pointerdown', ev => { arr = { x: ev.clientX, y: ev.clientY, vb: { ...vb }, s: puntoSVG(ev).s, mov: false }; });
  window.addEventListener('pointermove', ev => {
    if (!arr) return;
    const dx = ev.clientX - arr.x, dy = ev.clientY - arr.y;
    if (!arr.mov && Math.hypot(dx, dy) < 5) return;
    if (!arr.mov) { arr.mov = true; svg.setPointerCapture?.(ev.pointerId); }
    anim = null; ultInter = performance.now();
    vb.x = arr.vb.x - dx * arr.s; vb.y = arr.vb.y - dy * arr.s; ponerVB();
  });
  window.addEventListener('pointerup', () => { if (arr?.mov) svg.addEventListener('click', e => e.stopPropagation(), { capture: true, once: true }); arr = null; });
  svg.addEventListener('click', () => { sel = null; det.hidden = true; });
  cont.querySelector('.m-ctrl').addEventListener('click', ev => {
    const a = ev.target.closest('button')?.dataset.a; if (!a) return;
    ultInter = performance.now();
    if (a === 'todo') { irA(VB0); ultInter = 0; }
    if (a === 'mas' || a === 'menos') { const k = a === 'mas' ? 0.7 : 1.4, cx = vb.x + vb.w / 2, cy = vb.y + vb.h / 2; irA({ x: cx - vb.w * k / 2, y: cy - vb.h * k / 2, w: vb.w * k, h: vb.h * k }); }
  });
}

/* ---------- Columna izquierda: faltantes y próximas llegadas ---------- */
function panelFalta(){
  const { esc, evals } = CCOa(), todos = evals().flatMap(g => g.items);
  const def = todos.filter(e => e.estado === 'def'), faltan = def.reduce((a, e) => a + e.falta, 0);
  const prox = todos.filter(e => e.estado === 'prox' && e.mLlega != null).sort((a, b) => a.mLlega - b.mLlega).slice(0, 6);
  const box = cont.querySelector('.m-falta');
  box.classList.toggle('ok', !def.length);
  box.innerHTML = (def.length
    ? `<h3><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 1 21h22L12 2zm1 15h-2v-2h2v2zm0-4h-2V9h2v4z"/></svg>${faltan === 1 ? 'Falta 1 escalera' : `Faltan ${faltan} escaleras`}</h3>
       <div class="fx">${def.map(e => `<button type="button" class="fc" data-p="${esc(e.pos)}"><b>${esc(e.pos)}</b><span>${e.falta === 1 ? 'falta 1' : `faltan ${e.falta}`}${e.camino ? ` · ${e.camino} en camino` : ''}</span><small>${esc(e.zona?.nombre || '')}</small></button>`).join('')}</div>`
    : `<h3><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>Sin faltantes</h3><p class="fok">Todas las posiciones con avión tienen sus escaleras.</p>`)
    + `<h4>Llegan pronto</h4><ul class="fp">${prox.map(e => `<li data-p="${esc(e.pos)}"><b>${esc(e.pos)}</b><span>${esc(e.v?.llegada?.vuelo || '')}</span><em>${e.mLlega <= 0 ? 'ya' : e.mLlega + ' min'}</em></li>`).join('') || '<li class="vacio">Sin llegadas próximas</li>'}</ul>`;
}

/* ---------- Panel inferior ---------- */
function panelZonas(res){
  const { esc } = CCOa();
  panel.querySelector('.pz').innerHTML = CCOa().ZONAS.map(z => {
    const r = res[z.id] || { req: 0, asig: 0, def: 0 }, pct = r.req ? Math.round(r.asig / r.req * 100) : 100;
    return `<button type="button" class="zr${r.def ? ' mal' : ''}" data-z="${esc(z.id)}" style="--zc:${esc(z.color)}">
      <span class="zn"><i></i>${esc(z.nombre)}</span><span class="zv">${r.asig}/${r.req}</span>
      <span class="zb"><b style="width:${pct}%"></b></span>${r.def ? `<span class="zd">${r.def} en déficit</span>` : ''}</button>`;
  }).join('');
}
function panelMov(lista){
  const { esc } = CCOa();
  const mov = lista.filter(u => u.estado === 'camino').map(u => {
    let d = 0; const pts = [[u.x, u.y], ...(u.ruta || []).slice(1)];
    for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return { u, eta: u.ruta ? Math.round(d / VEL) : null };
  }).sort((a, b) => (a.eta ?? 1e9) - (b.eta ?? 1e9));
  panel.querySelector('.pmv').innerHTML = mov.length ? mov.slice(0, 6).map(({ u, eta }) => {
    const dest = u.dest ?? u.posicion;
    return `<li data-u="${esc(u.nombre)}"><svg viewBox="-11 -6 22 12" class="mi">${ICONO[u.tipo === 'carro' ? 'carro' : 'tiro']}</svg>
      <b>${esc(u.nombre)}</b><span class="fl2">→ ${dest ? esc(dest) : 'base'}</span><span class="eta">${eta != null ? (eta < 60 ? eta + ' s' : Math.round(eta / 60) + ' min') : ''}</span></li>`;
  }).join('') + (mov.length > 6 ? `<li class="mas">y ${mov.length - 6} más</li>` : '') : '<li class="vacio">Ninguna escalera en movimiento</li>';
}
function detallePos(pos, silencioso){
  const e = CCOa().evals().flatMap(g => g.items).find(x => x.pos === pos || x.clave === pos); if (!e) return;
  const { esc, hm, ETQ, lineaEstado } = CCOa(), v = e.v || {};
  sel = { pos };
  const fila = (t, f, c) => f ? `<tr><th>${t}</th><td><b>${esc(f.vuelo)}</b> ${esc(c)}</td><td class="n">${hm(f.hora)}</td></tr>` : '';
  det.innerHTML = `<button type="button" class="m-x" aria-label="Cerrar">×</button>
    <div class="m-dt s-${e.estado}"><span class="m-dp">${esc(e.pos)}</span><span>${esc(e.zona?.nombre || '')}${e.grupo ? ` (comparte con ${e.grupo.filter(x => x !== e.pos).map(esc).join(', ')})` : ''} · ${ETQ[e.estado]}</span></div>
    <table>${fila('Llega', v.llegada, v.llegada?.origen)}${fila('Sale', v.salida, v.salida?.destino)}
    <tr><th>Escaleras</th><td colspan="2"><b>${e.asig} de ${e.req}</b>${e.restr ? ' (restringida)' : e.req === 2 ? ' (doble)' : ''}</td></tr></table>
    <p>${lineaEstado(e)}</p>
    <p class="m-un">${(v.escaleras || []).map(n => `<span>${esc(n)}</span>`).join('') || 'Sin escaleras asignadas'}${(v.en_camino || []).map(n => `<span class="cam">${esc(n)} en camino</span>`).join('')}</p>`;
  det.hidden = false;
}
function detalleUnidad(nom){
  const u = (CCOa().unidades() || []).find(x => x.nombre === nom); if (!u) return;
  const { esc } = CCOa(); sel = { u: nom };
  const est = { posicion: 'En posición', camino: 'En camino', base: 'En base' }[u.estado] || esc(u.estado || '');
  det.innerHTML = `<button type="button" class="m-x" aria-label="Cerrar">×</button>
    <div class="m-dt"><span class="m-dp">${esc(u.nombre)}</span><span>${u.tipo === 'carro' ? 'Carro escalera (motorizada)' : 'Escalera de tiro'}</span></div>
    <p>${est}${(u.dest ?? u.posicion) ? ` · posición <b>${esc(u.dest ?? u.posicion)}</b>` : ''}</p>`;
  det.hidden = false;
}

/* ---------- Montaje ---------- */
function crear(){
  C = window.CCO_CONFIG; M = window.MAPA_BOG;
  cont.innerHTML = `
    <aside class="m-falta" aria-live="polite"></aside>
    <div class="m-lienzo">
      <svg class="m-svg" viewBox="${VB0.x} ${VB0.y} ${VB0.w} ${VB0.h}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Mapa de posiciones y escaleras"></svg>
      <div class="m-ctrl">
        <button type="button" data-a="todo">Todo el aeropuerto</button>
        <button type="button" data-a="mas" aria-label="Acercar">+</button>
        <button type="button" data-a="menos" aria-label="Alejar">−</button>
      </div>
      <div class="m-ley">
        <span><svg viewBox="-11 -6 22 12" class="mi">${ICONO.carro}</svg>Carro escalera</span>
        <span><svg viewBox="-11 -6 22 12" class="mi">${ICONO.tiro}</svg>Escalera de tiro</span>
        <span><i class="l-tr"></i>Recorrido</span><span><i class="l-ru"></i>Hacia dónde va</span>
        <span><svg viewBox="-12 -8 24 16" class="mi"><path d="${AVION}" class="avion fantasma" transform="rotate(90) scale(.55)"/></svg>Avión por llegar</span>
      </div>
      <aside class="m-det" hidden></aside>
    </div>
    <aside class="m-panel">
      <div class="pz" aria-label="Zonas"></div>
      <div class="pmw"><h3>En movimiento</h3><ul class="pmv"></ul></div>
    </aside>`;
  svg = cont.querySelector('.m-svg'); panel = cont.querySelector('.m-panel'); det = cont.querySelector('.m-det');
  for (const k of ['base', 'zonas', 'rastros', 'rutas', 'stands', 'unidades']) capas[k] = el('g', { class: 'c-' + k }, svg);
  dibujarBase(); controles();
  det.addEventListener('click', ev => { if (ev.target.closest('.m-x')) { sel = null; det.hidden = true; } });
  cont.querySelector('.m-falta').addEventListener('click', ev => { const b = ev.target.closest('[data-p]'); if (b) enfocar(b.dataset.p); });
  panel.addEventListener('click', ev => {
    const z = ev.target.closest('[data-z]'); if (z) verZona(CCOa().ZONAS.find(x => x.id === z.dataset.z));
    const u = ev.target.closest('[data-u]'); if (u) { detalleUnidad(u.dataset.u); const x = (CCOa().unidades() || []).find(q => q.nombre === u.dataset.u); if (x) { ultInter = performance.now(); irA(encuadre(x.x - 150, x.y - 80, x.x + 150, x.y + 80, 20)); } }
  });
  listo = true;
}
window.CCOMapa = {
  mostrar(c){ if (!listo) { cont = c; crear(); } activo = true; actualizar(); ponerVB(); requestAnimationFrame(cuadro); },
  ocultar(){ activo = false; },
  actualizar, enfocar, tema(){}
};
}
