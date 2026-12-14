"""
Coordenadas (lat/lon) de las posiciones de BOG, sin digitarlas a mano.

Fuentes, de mayor a menor prioridad (la primera que tenga una posición gana):
  1. config_escaleras.json -> vuelos_reales -> coordenadas_manual   (correcciones puntuales)
  2. posiciones_osm.json     (OpenStreetMap: aeroway=parking_position con ref = número de
                              posición). El robot lo descarga solo si falta o tiene más de
                              refrescar_coordenadas_dias días, y lo guarda en la rama "datos".
  3. Áreas de proveo         (GET /api/areas, que el robot pide en cada corrida): solo las
                              áreas cuyo nombre completo es una posición (regex_area_posicion).
  4. posiciones_coords.json  (lo que encuentre  python posiciones_bog.py --proveo)

Uso (Colab / PC):
    python posiciones_bog.py --osm                 # solo OpenStreetMap -> posiciones_osm.json
    python posiciones_bog.py --proveo              # login proveo, captura lo que carga el mapa,
                                                   # busca posiciones con coordenadas
                                                   # -> posiciones_coords.json + descubrir_red.json
    python posiciones_bog.py --revisar             # qué posiciones de las zonas tienen o no coordenadas
"""
import argparse
import json
import os
import re
import time
from datetime import datetime, timezone

OVERPASS = "https://overpass-api.de/api/interpreter"
MSEC_POR_GRADO = 3_600_000


def norm_ref(v) -> str | None:
    """'E-06' / 'E 6' / 'Stand 101' / '083' -> 'E6' / 'E6' / '101' / '83'."""
    if v in (None, ""):
        return None
    s = re.sub(r"^(STAND|POSICION|POS|PARKING|GATE)\s*", "", str(v).strip().upper())
    s = re.sub(r"[\s\-_.]", "", s)
    m = re.fullmatch(r"([A-Z]*)0*(\d+)([A-Z]*)", s)
    return f"{m.group(1)}{int(m.group(2))}{m.group(3)}" if m else (s or None)


def _grados(v):
    try:
        v = float(v)
    except (TypeError, ValueError):
        return None
    return v / MSEC_POR_GRADO if abs(v) > 1000 else v


# --------------------------------------------------------------------------
# Fuente OpenStreetMap
# --------------------------------------------------------------------------
def desde_osm(bbox: dict, timeout=60) -> dict:
    import requests
    b = f"{bbox['min_lat']},{bbox['min_lon']},{bbox['max_lat']},{bbox['max_lon']}"
    q = (f'[out:json][timeout:50];(node["aeroway"="parking_position"]({b});'
         f'way["aeroway"="parking_position"]({b}););out center tags;')
    r = requests.post(OVERPASS, data={"data": q}, timeout=timeout,
                      headers={"User-Agent": "escaleras-bog/1.0"})
    r.raise_for_status()
    out = {}
    for e in r.json().get("elements", []):
        t = e.get("tags", {})
        ref = norm_ref(t.get("ref") or t.get("name"))
        lat = e.get("lat") or (e.get("center") or {}).get("lat")
        lon = e.get("lon") or (e.get("center") or {}).get("lon")
        if ref and lat and lon:
            out[ref] = [round(lat, 7), round(lon, 7)]
    return out


# --------------------------------------------------------------------------
# Fuente proveo: busca en cualquier JSON objetos con nombre de posición + lat/lon
# --------------------------------------------------------------------------
CLAVES_NOMBRE = ("stand", "standName", "standCode", "code", "name", "label", "number", "ref")
CLAVES_LAT = ("latMsec", "lat", "latitude", "y")
CLAVES_LON = ("longMsec", "lonMsec", "lon", "lng", "longitude", "x")


def buscar_coordenadas(obj, out=None) -> dict:
    out = {} if out is None else out
    if isinstance(obj, list):
        for x in obj:
            buscar_coordenadas(x, out)
    elif isinstance(obj, dict):
        lat = next((_grados(obj[k]) for k in CLAVES_LAT if k in obj), None)
        lon = next((_grados(obj[k]) for k in CLAVES_LON if k in obj), None)
        if lat is None or lon is None:  # coordenadas anidadas: {"geoInfo": {...}} / {"center": {...}}
            for k in ("geoInfo", "center", "position", "location", "coordinates"):
                if isinstance(obj.get(k), dict):
                    d = obj[k]
                    lat = lat or next((_grados(d[c]) for c in CLAVES_LAT if c in d), None)
                    lon = lon or next((_grados(d[c]) for c in CLAVES_LON if c in d), None)
        nombre = next((obj[k] for k in CLAVES_NOMBRE if isinstance(obj.get(k), (str, int))), None)
        if lat and lon and nombre is not None and 4.5 < lat < 4.9 and -74.3 < lon < -74.0:
            ref = norm_ref(nombre)
            if ref:
                out.setdefault(ref, [round(lat, 7), round(lon, 7)])
        for v in obj.values():
            if isinstance(v, (list, dict)):
                buscar_coordenadas(v, out)
    return out


def desde_proveo(segundos_extra=20):
    """Login con Playwright, deja cargar el mapa y revisa todas las respuestas JSON."""
    from proveo_extractor import obtener_token
    capturas = []
    obtener_token(os.environ["PROVEO_USER"], os.environ["PROVEO_PASS"],
                  capturar=capturas, espera_extra=segundos_extra)
    resumen, coords = [], {}
    for c in capturas:
        if c["url"].endswith("/api/areas"):
            nombres = sorted({str(a.get("areaName")) for a in c["json"] if isinstance(a, dict)
                              and re.search(r"\d", str(a.get("areaName") or ""))})
            print(f"\n/api/areas: {len(c['json'])} áreas; nombres con números ({len(nombres)}):")
            print(" | ".join(nombres)[:6000])
            for k, v in desde_areas(c["json"]).items():
                coords.setdefault(k, v)
        hallado = buscar_coordenadas(c["json"])
        texto = json.dumps(c["json"])[:200000].lower()
        resumen.append({"url": c["url"], "metodo": c["metodo"], "bytes": c["bytes"],
                        "posiciones_con_coordenadas": len(hallado),
                        "menciona": [w for w in ("stand", "parking", "flight", "fis", "lat", "polygon")
                                     if w in texto]})
        for k, v in hallado.items():
            coords.setdefault(k, v)
    with open("descubrir_red.json", "w", encoding="utf-8") as f:
        json.dump({"respuestas": resumen, "cuerpos": capturas}, f, ensure_ascii=False)
    print("\nRespuestas JSON del mapa (url | bytes | posiciones con coordenadas | menciona):")
    for r in sorted(resumen, key=lambda r: -r["posiciones_con_coordenadas"]):
        print(f"  {r['metodo']:4s} {r['url'][:70]:70s} {r['bytes']:8d} {r['posiciones_con_coordenadas']:4d}  "
              f"{','.join(r['menciona'])}")
    print("Todo quedó en descubrir_red.json (no lo subas al repo: es local).")
    return coords


# --------------------------------------------------------------------------
# Fuente proveo /api/areas: [{areaName, minLatMsec.., areaPoints:[{latMsec, longMsec}]}]
# --------------------------------------------------------------------------
REGEX_AREA = r"^\s*(?:STAND|POSICI[OÓ]N|POS\.?|PUESTO|REMOTA|PARKING|PARQUEO)?\s*[-#:]?\s*([A-Z]{0,2}\s*-?\s*\d{1,3}[A-Z]?)\s*$"


def desde_areas(areas, regex: str | None = None) -> dict:
    """Solo áreas cuyo nombre COMPLETO es una posición ('63', 'Stand 63', 'E-12'...);
    'Mezanine D15A-D15B' y similares no cuentan. Centro = promedio de los vértices."""
    rx = re.compile(regex or REGEX_AREA, re.I)
    out = {}
    for a in areas if isinstance(areas, list) else []:
        if not isinstance(a, dict) or a.get("deleted"):
            continue
        m = rx.match(str(a.get("areaName") or ""))
        if not m:
            continue
        pts = [p for p in a.get("areaPoints") or [] if "latMsec" in p and "longMsec" in p]
        if len(pts) > 2 and pts[0]["latMsec"] == pts[-1]["latMsec"] and pts[0]["longMsec"] == pts[-1]["longMsec"]:
            pts = pts[:-1]  # polígono cerrado: el último vértice repite el primero
        if pts:
            lat = sum(p["latMsec"] for p in pts) / len(pts) / MSEC_POR_GRADO
            lon = sum(p["longMsec"] for p in pts) / len(pts) / MSEC_POR_GRADO
        elif a.get("minLatMsec") is not None and a.get("maxLatMsec") is not None:
            lat = (a["minLatMsec"] + a["maxLatMsec"]) / 2 / MSEC_POR_GRADO
            lon = (a["minLongMsec"] + a["maxLongMsec"]) / 2 / MSEC_POR_GRADO
        else:
            continue
        ref = norm_ref(m.group(1))
        if ref and 4.5 < lat < 4.9 and -74.3 < lon < -74.0:
            out.setdefault(ref, [round(lat, 7), round(lon, 7)])
    return out


# --------------------------------------------------------------------------
# Carga para filtrar_escaleras.py
# --------------------------------------------------------------------------
def _leer(ruta):
    try:
        d = json.load(open(ruta, encoding="utf-8"))
        return d
    except (OSError, ValueError):
        return None


def cargar_coordenadas(vr: dict, bbox: dict | None, ahora=None, areas=None) -> tuple[dict, dict]:
    """Devuelve ({posicion: [lat, lon]}, {posicion: fuente})."""
    ahora = ahora or datetime.now(timezone.utc)
    f_osm = vr.get("archivo_coordenadas_osm", "posiciones_osm.json")
    osm = _leer(f_osm)
    edad_dias = None
    if osm and osm.get("descargado"):
        try:
            edad_dias = (ahora - datetime.fromisoformat(osm["descargado"].replace("Z", "+00:00"))).days
        except ValueError:
            pass
    if vr.get("usar_osm", True) and bbox and (
            not osm or edad_dias is None or edad_dias >= vr.get("refrescar_coordenadas_dias", 7)):
        try:
            nuevas = desde_osm(bbox)
            # Se guarda aunque venga vacío: así no se consulta OSM cada 5 min.
            osm = {"descargado": ahora.strftime("%Y-%m-%dT%H:%M:%SZ"), "fuente": "OpenStreetMap",
                   "posiciones": nuevas or (osm or {}).get("posiciones", {})}
            with open(f_osm, "w", encoding="utf-8") as f:
                json.dump(osm, f, ensure_ascii=False, indent=1)
            print(f"OpenStreetMap: {len(nuevas)} posiciones con coordenadas -> {f_osm}")
        except Exception as e:
            print(f"Aviso: no pude consultar OpenStreetMap ({type(e).__name__}); uso lo que haya guardado.")

    coords, fuente = {}, {}
    capas = [
        ("manual", {k: v for k, v in vr.get("coordenadas_manual", {}).items() if not str(k).startswith("_")}),
        ("osm", (osm or {}).get("posiciones", {})),
        ("proveo_areas", desde_areas(areas, vr.get("regex_area_posicion")) if areas else {}),
        ("proveo", (_leer(vr.get("archivo_coordenadas", "posiciones_coords.json")) or {}).get("posiciones", {})),
    ]
    for nombre, capa in capas:
        for k, v in capa.items():
            ref = norm_ref(k)
            if ref and ref not in coords and isinstance(v, (list, tuple)) and len(v) >= 2:
                coords[ref], fuente[ref] = [float(v[0]), float(v[1])], nombre
    return coords, fuente


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--osm", action="store_true")
    ap.add_argument("--proveo", action="store_true")
    ap.add_argument("--revisar", action="store_true")
    ap.add_argument("--config", default="config_escaleras.json")
    a = ap.parse_args()
    cfg = json.load(open(a.config, encoding="utf-8"))
    vr = cfg.get("vuelos_reales", {})
    bbox = vr.get("bbox_posiciones") or cfg.get("filtro_geografico", {}).get("bbox_bog")

    if a.osm:
        c = desde_osm(bbox)
        json.dump({"descargado": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                   "fuente": "OpenStreetMap", "posiciones": c},
                  open(vr.get("archivo_coordenadas_osm", "posiciones_osm.json"), "w"), indent=1)
        print(f"OpenStreetMap: {len(c)} posiciones: {', '.join(sorted(c, key=lambda x: (len(x), x)))}")
    if a.proveo:
        c = desde_proveo()
        destino = vr.get("archivo_coordenadas", "posiciones_coords.json")
        json.dump({"generado": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "fuente": "proveo",
                   "posiciones": c}, open(destino, "w"), indent=1)
        print(f"proveo: {len(c)} posiciones con coordenadas -> {destino}"
              + ("" if c else "  (ninguna: mira descubrir_red.json y mándame las URL con 'stand')"))
    if a.revisar or not (a.osm or a.proveo):
        from filtrar_escaleras import posiciones_de_zonas
        coords, fuente = cargar_coordenadas(vr, bbox)
        todas, _ = posiciones_de_zonas(cfg.get("data_json", {}))
        faltan = sorted((p for p in todas if p not in coords), key=lambda x: (len(x), x))
        print(f"Posiciones de las zonas: {len(todas)} | con coordenadas: {len(todas) - len(faltan)}")
        for p in sorted(todas - set(faltan), key=lambda x: (len(x), x)):
            print(f"  {p:5s} {coords[p][0]:.6f}, {coords[p][1]:.6f}  ({fuente[p]})")
        if faltan:
            print("SIN coordenadas:", ", ".join(faltan))


if __name__ == "__main__":
    main()
