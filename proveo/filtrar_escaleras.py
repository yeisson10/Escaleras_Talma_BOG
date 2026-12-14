"""
Paso 1.2 - Filtra escaleras de tiro y carros escalera, excluye bodus y
une la posición de initial2.

Entrada : unidades.json (de proveo_extractor.py) + config_escaleras.json
Salida  : escaleras_filtradas.csv   -> una fila por escalera (con lat/lon)
          tipos_resumen.csv         -> todos los tipos con su conteo, para revisar
                                       que la clasificación no deja nada por fuera
          data.json                 -> lo que lee la pantalla CCO (cco/index.html).
                                       Escaleras REALES. Vuelos REALES de FIS_STAND
                                       (sección "vuelos_reales" de config_escaleras.json)
                                       o SIMULADOS mientras FIS_STAND no esté listo.
          fis_estado.json           -> vuelos por posición acumulados entre corridas
                                       (el robot lo guarda en la rama "datos").

Uso:  python filtrar_escaleras.py [unidades.json] [config_escaleras.json]
"""
import csv
import json
import os
import random
import re
import sys
import unicodedata
from collections import Counter
from datetime import datetime, timedelta, timezone

import fis_stand

MSEC_POR_GRADO = 3_600_000  # latMsec/longMsec = milisegundos de arco


def norm(s) -> str:
    s = unicodedata.normalize("NFKD", str(s or "")).encode("ascii", "ignore").decode()
    return s.lower().replace("_", " ").replace("-", " ")


def clasificar(u: dict, cfg: dict) -> str | None:
    """Devuelve 'carro_escalera', 'escalera_tiro', 'excluir' o None."""
    uid = str(u["unitId"])
    forzado = cfg.get("forzar", {}).get("unit_ids", {})
    if uid in forzado:
        return forzado[uid]

    nombre = str(u.get("unitName") or "")
    tipo = norm(u.get("tipo"))
    icono = u.get("icono") or ""
    texto = " | ".join(norm(u.get(k)) for k in ("tipo", "icono", "unitName", "remark"))

    def cumple(regla: dict) -> bool:
        return (
            int(uid) in regla.get("unit_ids", [])
            or tipo in [norm(t) for t in regla.get("tipos", [])]
            or icono in regla.get("iconos", [])
            or any(re.search(rx, nombre, re.I) for rx in regla.get("regex_nombre", []))
            or any(norm(p) in texto for p in regla.get("palabras", []))
        )

    # Orden importa: primero se excluyen las bodus
    for clave, clase in (("excluir_bodu", "excluir"),
                         ("carro_escalera", "carro_escalera"),
                         ("escalera_tiro", "escalera_tiro")):
        if cumple(cfg.get(clave, {})):
            return clase
    return None


def indexar_initial2(initial2) -> dict:
    """initial2 puede venir como lista o dict; lo dejamos como {unitId: registro}."""
    if isinstance(initial2, dict):
        initial2 = list(initial2.values())
    return {r["unitId"]: r for r in initial2 if isinstance(r, dict) and "unitId" in r}


def a_grados(v):
    if v in (None, "", 0):
        return None
    v = float(v)
    return v / MSEC_POR_GRADO if abs(v) > 1000 else v  # por si ya viene en grados


def fecha(ts):
    if not ts:
        return ""
    ts = float(ts)
    if ts > 1e12:  # milisegundos
        ts /= 1000
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")


# --------------------------------------------------------------------------
# data.json para la pantalla CCO
# --------------------------------------------------------------------------
def expandir(lista):
    """'101-107' -> 101..107 ; 'E1-E28' -> E1..E28 ; lo demás tal cual."""
    out = []
    for item in lista:
        m = re.match(r"^([A-Za-z]*)(\d+)\s*-\s*\1?(\d+)$", str(item).strip(), re.I)
        if m:
            out += [f"{m.group(1).upper()}{i}" for i in range(int(m.group(2)), int(m.group(3)) + 1)]
        else:
            out.append(str(item).strip().upper())
    return out


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def unidades_base(filas):
    return [{
        "nombre": f["unitName"],
        "tipo": "carro" if f["clase"] == "carro_escalera" else "tiro",
        "unitId": f["unitId"],
        "lat": f["lat"] if f["lat"] != "" else None,
        "lon": f["lon"] if f["lon"] != "" else None,
        "ultima_senal": f["ultima_senal"],
        "estado": "base",
        "posicion": None,
    } for f in filas]


def posiciones_de_zonas(dc):
    """Todas las posiciones de las zonas, incluidos los miembros de posiciones compartidas."""
    grupos = [[str(x).upper() for x in g] for g in dc.get("posiciones_compartidas", [])]
    todas = set()
    for z in dc.get("zonas", {}).values():
        todas.update(expandir(z["posiciones"]))
    for g in grupos:
        if todas & set(g):
            todas.update(g)
    return todas, grupos


def generar_data_json_real(filas, cfg, estado, ahora=None):
    """data.json con los vuelos reales de FIS_STAND (estado = salida de fis_stand.fusionar).
    Escaleras -> posición: la posición más cercana por GPS, si la posición tiene
    coordenadas en vuelos_reales.coordenadas_posiciones (si no, la escalera queda en base)."""
    dc, vr = cfg.get("data_json", {}), cfg.get("vuelos_reales", {})
    ahora = ahora or datetime.now(timezone.utc)
    todas, grupos = posiciones_de_zonas(dc)
    grupo_de = {m: g for g in grupos for m in g}

    vuelos = {}
    for pos, v in estado.get("posiciones", {}).items():
        if vr.get("solo_posiciones_de_zonas", True) and pos not in todas:
            continue
        vuelos[pos] = {k: x for k, x in v.items() if not k.startswith("_")}
        vuelos[pos]["escaleras"], vuelos[pos]["en_camino"] = [], []

    coords = {str(k).upper(): v for k, v in vr.get("coordenadas_posiciones", {}).items()
              if not str(k).startswith("_") and isinstance(v, (list, tuple)) and len(v) >= 2}
    radio = float(vr.get("radio_escalera_m", 40))
    unidades = unidades_base(filas)
    for u in unidades:
        pos = fis_stand.posicion_cercana(u["lat"], u["lon"], coords, radio)
        if not pos:
            continue
        # Posición compartida (E6/E7...): se cuenta en el miembro que tiene el avión
        pos = next((m for m in grupo_de.get(pos, []) if m in vuelos), pos)
        u["estado"], u["posicion"] = "posicion", pos
        vuelos.setdefault(pos, {"posicion": pos, "escaleras": [], "en_camino": []})["escaleras"].append(u["nombre"])

    return {
        "generado": iso(ahora),
        "fuente": "proveo (escaleras reales) + FIS_STAND (vuelos reales)",
        "simulado": False,
        "vuelos_actualizados": estado.get("ultimo_fis"),
        "asignacion": "gps" if coords else "sin_coordenadas",
        "posiciones": sorted(vuelos.values(), key=lambda v: (len(v["posicion"]), v["posicion"])),
        "unidades": unidades,
    }


def generar_data_json(filas, cfg, ahora=None):
    """Arma el JSON que consume el frontend (mismo formato que cco/data/estado.json)
    con vuelos SIMULADOS (se usa solo mientras FIS_STAND no esté listo)."""
    dc = cfg.get("data_json", {})
    ahora = ahora or datetime.now(timezone.utc)
    # Semilla por hora: la simulación no "salta" cada vez que corre el script dentro de la misma hora.
    hora0 = ahora.replace(minute=0, second=0, microsecond=0)
    rnd = random.Random(hora0.strftime("%Y%m%d%H"))

    grupos = {g[0]: g for g in dc.get("posiciones_compartidas", [])}
    miembro_de = {m: g[0] for g in grupos.values() for m in g}
    posiciones = []  # (clave, requiere)
    for z in dc.get("zonas", {}).values():
        for p in expandir(z["posiciones"]):
            if miembro_de.get(p, p) == p:
                posiciones.append((p, int(z.get("requiere", 1))))

    unidades = unidades_base(filas)
    libres = unidades[:]
    rnd.shuffle(libres)
    # Los carros escalera primero: son los que se usan en las remotas de doble escalera.
    libres.sort(key=lambda u: u["tipo"] != "carro")

    salida = []
    for clave, req in posiciones:
        pos = rnd.choice(grupos.get(clave, [clave]))
        if not dc.get("simular_vuelos", True) or rnd.random() > dc.get("ocupacion", 0.6):
            salida.append({"posicion": clave, "escaleras": [], "en_camino": []})
            continue
        cia, num = rnd.choice(dc["aerolineas"]), 4000 + rnd.randrange(2900) * 2
        t_llega = hora0 + timedelta(minutes=rnd.randrange(-50, 70))
        t_sale = t_llega + timedelta(minutes=45 + rnd.randrange(40))
        if t_sale < ahora:  # ya salió: la posición queda libre en esta corrida
            salida.append({"posicion": clave, "escaleras": [], "en_camino": []})
            continue
        en_pos = t_llega <= ahora
        v = {
            "posicion": pos,
            "aeronave": rnd.choice(dc["aeronaves"]),
            "en_posicion": en_pos,
            "transito_mixto": False,
            "llegada": {"vuelo": f"{cia} {num}", "origen": rnd.choice(dc["aeropuertos"]), "hora": iso(t_llega)},
            "salida": {"vuelo": f"{cia} {num + 1}", "destino": rnd.choice(dc["aeropuertos"]), "hora": iso(t_sale)},
            "escaleras": [], "en_camino": [],
        }
        exige = en_pos or (t_llega - ahora) <= timedelta(minutes=dc.get("anticipacion_min", 15))
        if exige:
            n = req - 1 if rnd.random() < dc.get("faltante_prob", 0.12) else req
            for _ in range(max(0, n)):
                if not libres:
                    break  # no alcanzan las escaleras reales: la pantalla lo mostrará en rojo
                u = libres.pop(0)
                u["estado"], u["posicion"] = "posicion", pos
                v["escaleras"].append(u["nombre"])
        salida.append(v)

    return {
        "generado": iso(ahora),
        "fuente": "proveo (escaleras reales) + simulación de vuelos",
        "simulado": bool(dc.get("simular_vuelos", True)),
        "posiciones": salida,
        "unidades": unidades,
    }


def escribir_atomico(destino, obj):
    tmp = destino + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    os.replace(tmp, destino)  # la pantalla nunca lee un archivo a medias


def vuelos_fis(data, cfg, ahora):
    """Fusiona los FIS_STAND de esta corrida con el estado anterior y decide si
    data.json usa vuelos reales. Devuelve (estado, usar_real, motivo)."""
    vr = cfg.get("vuelos_reales", {})
    modo = vr.get("fuente", "auto")  # "fis_stand" | "auto" | "simulado"
    if modo == "simulado":
        return {}, False, "Vuelos simulados (vuelos_reales.fuente = simulado)."

    archivo = vr.get("estado_archivo", "fis_estado.json")
    anterior = None
    if os.path.exists(archivo):
        try:
            anterior = json.load(open(archivo, encoding="utf-8"))
        except ValueError:
            print(f"Aviso: {archivo} estaba dañado; empiezo de cero.")
    mensajes = data.get("fis_stand") or []
    estado = fis_stand.fusionar(anterior, mensajes, vr, ahora)
    # Cuándo llegó por última vez un FIS_STAND que se pudo leer (con posición)
    validos = sum(1 for m in mensajes if fis_stand.normalizar(m, vr, ahora)[0])
    estado["ultimo_fis"] = (fis_stand.iso(ahora) if validos
                            else (anterior or {}).get("ultimo_fis"))
    escribir_atomico(archivo, estado)
    print(f"FIS_STAND: {len(mensajes)} mensajes en esta corrida ({validos} con posición); "
          f"{len(estado['posiciones'])} posiciones con vuelo en {archivo}")
    if data.get("fis_stand_error"):
        print(f"Aviso: el extractor no pudo leer el WebSocket ({data['fis_stand_error']}); uso el estado anterior.")

    if modo == "fis_stand":
        return estado, True, "Vuelos reales (vuelos_reales.fuente = fis_stand)."
    # auto: reales solo si FIS_STAND está funcionando Y hay coordenadas de posiciones
    ult = fis_stand.a_fecha(estado.get("ultimo_fis"), timezone.utc)
    fis_ok = ult is not None and ahora - ult <= timedelta(hours=vr.get("auto_horas_sin_fis", 2))
    hay_coords = any(not str(k).startswith("_") for k in vr.get("coordenadas_posiciones", {}))
    if fis_ok and hay_coords:
        return estado, True, "Vuelos reales (auto: FIS_STAND al día)."
    falta = [x for x, ok in (("FIS_STAND legible reciente", fis_ok),
                             ("coordenadas_posiciones", hay_coords)) if not ok]
    return estado, False, f"Vuelos simulados (auto: falta {' y '.join(falta)})."


def main():
    f_datos = sys.argv[1] if len(sys.argv) > 1 else "unidades.json"
    f_cfg = sys.argv[2] if len(sys.argv) > 2 else "config_escaleras.json"
    data = json.load(open(f_datos, encoding="utf-8"))
    cfg = json.load(open(f_cfg, encoding="utf-8"))

    unidades = data["unidades"]
    vivo = indexar_initial2(data.get("initial2", []))

    # Resumen de todos los tipos (para revisar la clasificación)
    conteo = Counter((u.get("tipo"), u.get("icono")) for u in unidades)
    with open("tipos_resumen.csv", "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["tipo", "icono", "unidades", "clase_asignada"])
        for (tipo, icono), n in conteo.most_common():
            clase = clasificar({"unitId": 0, "tipo": tipo, "icono": icono}, cfg) or ""
            w.writerow([tipo, icono, n, clase])

    # --- Filtro geográfico (se aplica ANTES de clasificar) -------------------
    geo_cfg = cfg.get("filtro_geografico", {})
    bbox = geo_cfg.get("bbox_bog")
    politica_sin_pos = geo_cfg.get("sin_posicion", "excluir")

    def dentro(lat, lon):
        if not bbox:
            return True
        return (bbox["min_lat"] <= lat <= bbox["max_lat"]
                and bbox["min_lon"] <= lon <= bbox["max_lon"])

    filas, fuera, sin_pos = [], [], []
    excluidas = 0
    for u in unidades:
        r = vivo.get(u["unitId"], {})
        geo = r.get("geoInfo") or {}
        lat, lon = a_grados(geo.get("latMsec")), a_grados(geo.get("longMsec"))
        con_pos = lat is not None and lon is not None
        fila = {
            "unitId": u["unitId"],
            "unitName": u.get("unitName"),
            "clase": None,
            "tipo": u.get("tipo"),
            "icono": u.get("icono"),
            "lat": round(lat, 7) if con_pos else "",
            "lon": round(lon, 7) if con_pos else "",
            "con_posicion": con_pos,
            "ultima_senal": fecha(geo.get("beginTime") or r.get("timestamp")),
            "remark": u.get("remark"),
        }
        clase = clasificar(u, cfg)
        fila["clase"] = clase
        es_escalera = clase in ("carro_escalera", "escalera_tiro", "excluir")

        # 1. Fuera de BOG -> se ignora por completo (no cuenta en nada)
        if con_pos and not dentro(lat, lon):
            if es_escalera:
                fuera.append(fila)
            continue
        # 2. Sin posición -> según la política de la config
        if not con_pos and politica_sin_pos == "excluir":
            if es_escalera:
                sin_pos.append(fila)
            continue
        # 3. Dentro de BOG -> clasificación normal
        if clase == "excluir":
            excluidas += 1
            continue
        if clase in ("carro_escalera", "escalera_tiro"):
            filas.append(fila)

    def guardar(nombre, datos):
        datos = sorted(datos, key=lambda x: (str(x["clase"]), str(x["unitName"])))
        campos = ["unitId", "unitName", "clase", "tipo", "icono", "lat", "lon",
                  "con_posicion", "ultima_senal", "remark"]
        with open(nombre, "w", newline="", encoding="utf-8-sig") as f:
            w = csv.DictWriter(f, fieldnames=campos)
            w.writeheader()
            w.writerows(datos)

    guardar("escaleras_filtradas.csv", filas)
    guardar("auditoria_fuera_bog.csv", fuera)          # para revisar, no cuentan
    guardar("auditoria_sin_posicion.csv", sin_pos)     # para revisar, no cuentan

    c = Counter(x["clase"] for x in filas)
    print(f"Unidades totales: {len(unidades)} | con estado en initial2: {len(vivo)}")
    print(f"BOG -> Carros escalera: {c['carro_escalera']} | Escaleras de tiro: {c['escalera_tiro']}"
          f" | Bodus excluidas: {excluidas}")
    print(f"Escaleras ignoradas fuera de BOG: {len(fuera)} | sin posición: {len(sin_pos)}"
          f" (política sin posición: {politica_sin_pos})")
    print("Guardé escaleras_filtradas.csv, auditoria_fuera_bog.csv, auditoria_sin_posicion.csv y tipos_resumen.csv")

    # data.json para la pantalla CCO
    if cfg.get("data_json"):
        ahora = datetime.now(timezone.utc)
        estado, usar_real, motivo = vuelos_fis(data, cfg, ahora)
        if usar_real:
            dj = generar_data_json_real(filas, cfg, estado, ahora)
        else:
            dj = generar_data_json(filas, cfg, ahora)
        destino = cfg["data_json"].get("salida", "data.json")
        escribir_atomico(destino, dj)
        asignadas = sum(1 for u in dj["unidades"] if u["posicion"])
        con_vuelo = sum(1 for p in dj["posiciones"] if p.get("salida") or p.get("llegada"))
        print(f"Guardé {destino}: {len(dj['unidades'])} escaleras ({asignadas} asignadas), "
              f"{len(dj['posiciones'])} posiciones ({con_vuelo} con vuelo "
              f"{'REAL' if usar_real else 'SIMULADO'}). {motivo}")
        if usar_real and dj["asignacion"] == "sin_coordenadas":
            print("Aviso: vuelos_reales.coordenadas_posiciones está vacío: ninguna escalera se puede"
                  " ubicar en una posición y todas quedan 'en base'.")

    # Verificación rápida de coordenadas (BOG ~ 4.70 N, -74.14 W)
    con_pos = [x for x in filas if x["con_posicion"]]
    if con_pos:
        lat_m = sum(x["lat"] for x in con_pos) / len(con_pos)
        lon_m = sum(x["lon"] for x in con_pos) / len(con_pos)
        ok = 4.5 < lat_m < 4.9 and -74.3 < lon_m < -74.0
        print(f"Centro promedio: {lat_m:.5f}, {lon_m:.5f} -> {'OK, es El Dorado' if ok else 'REVISAR conversión'}")
    if not c:
        print("\nNo se clasificó ninguna escalera. Abre tipos_resumen.csv, mira cómo se llaman"
              " los tipos de escalera y agrégalos en config_escaleras.json.")


if __name__ == "__main__":
    main()
