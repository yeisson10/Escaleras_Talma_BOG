"""
Vuelos reales por posición desde el mensaje FIS_STAND del WebSocket de proveo.

    wss://map.sai.quantum1.aero/liveFeed?accessToken=<token>
      servidor "ping" -> cliente "pong" ; "expired" = sesión vencida
      resto: JSON {"messageType": "GEO" | "STATE" | "FIS_STAND" | ..., "data": {...}}
      FIS_STAND -> vuelo por posición (data.pk.stand)

Este módulo hace tres cosas:
  1. escuchar_fis()      se conecta unos segundos y devuelve los FIS_STAND crudos
                         (lo usa proveo_extractor.py --fis N).
  2. vuelos_por_posicion() convierte esos mensajes al formato de la pantalla CCO
                         (lo usa filtrar_escaleras.py). Qué campo del mensaje es el
                         vuelo, la hora, el origen... se define en config_escaleras.json
                         -> "vuelos_reales" -> "campos". Nada de eso está fijo en el código.
  3. Modo diagnóstico    para ver cómo vienen REALMENTE los mensajes y ajustar "campos":

    # En Colab / PC (no en GitHub Actions: los logs del repo son públicos)
    export PROVEO_USER=...  PROVEO_PASS=...
    python fis_stand.py --diagnostico 60          # escucha 60 s, guarda fis_crudo.jsonl
    python fis_stand.py --archivo fis_crudo.jsonl # re-analiza sin volver a conectarse

  Imprime cada ruta de campo que aparece (ej. data.pk.stand) con ejemplos de valores,
  y luego cómo quedan los vuelos con el mapeo actual. Si una columna sale vacía,
  se copia la ruta correcta en config_escaleras.json y se vuelve a correr --archivo.
"""
import argparse
import json
import math
import re
import sys
import time
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

WS_URL = "wss://map.sai.quantum1.aero/liveFeed?accessToken={token}"
ORIGEN = "https://map.sai.quantum1.aero"


# --------------------------------------------------------------------------
# 1. Captura del WebSocket
# --------------------------------------------------------------------------
def escuchar_fis(token: str, segundos: int, crudo: str | None = None,
                 tipos=("FIS_STAND",)) -> list:
    """Escucha el liveFeed `segundos` y devuelve los mensajes cuyo messageType esté
    en `tipos` (dicts completos). Si `crudo` es una ruta, guarda AHÍ todos los
    mensajes recibidos (todos los tipos) en JSONL para diagnóstico.
    Nunca imprime el token ni la URL con el token."""
    import websocket  # websocket-client

    ws = websocket.create_connection(WS_URL.format(token=token),
                                     header=["Origin: " + ORIGEN], timeout=5)
    fin = time.time() + segundos
    tipos_vistos, salida = Counter(), []
    f = open(crudo, "w", encoding="utf-8") if crudo else None
    try:
        while time.time() < fin:
            try:
                msg = ws.recv()
            except websocket.WebSocketTimeoutException:
                continue
            except websocket.WebSocketConnectionClosedException:
                print("El servidor cerró el WebSocket", file=sys.stderr)
                break
            if isinstance(msg, bytes):
                msg = msg.decode("utf-8", "replace")
            if msg == "ping":
                ws.send("pong")
                continue
            if msg == "expired":
                print("WebSocket: sesión vencida (expired)", file=sys.stderr)
                break
            if f:
                f.write(msg + "\n")
            try:
                obj = json.loads(msg)
            except ValueError:
                tipos_vistos["(no JSON)"] += 1
                continue
            for m in obj if isinstance(obj, list) else [obj]:
                t = m.get("messageType") if isinstance(m, dict) else None
                tipos_vistos[t] += 1
                if t in tipos:
                    salida.append(m)
    finally:
        if f:
            f.close()
        try:
            ws.close()
        except Exception:
            pass
    resumen = ", ".join(f"{k}={v}" for k, v in tipos_vistos.most_common()) or "ninguno"
    print(f"WebSocket {segundos} s -> mensajes por tipo: {resumen}")
    return salida


def leer_jsonl(ruta: str, tipos=("FIS_STAND",)) -> list:
    out = []
    for linea in open(ruta, encoding="utf-8"):
        linea = linea.strip()
        if not linea or linea in ("ping", "expired"):
            continue
        try:
            obj = json.loads(linea)
        except ValueError:
            continue
        for m in obj if isinstance(obj, list) else [obj]:
            if isinstance(m, dict) and m.get("messageType") in tipos:
                out.append(m)
    return out


# --------------------------------------------------------------------------
# 2. Mapeo de campos (definido en config) y normalización
# --------------------------------------------------------------------------
def obtener(obj, ruta: str):
    """'data.pk.stand' -> obj['data']['pk']['stand'] ; admite índices: 'data.flights.0.no'."""
    for parte in ruta.split("."):
        if isinstance(obj, dict):
            obj = obj.get(parte)
        elif isinstance(obj, list) and parte.isdigit() and int(parte) < len(obj):
            obj = obj[int(parte)]
        else:
            return None
        if obj is None:
            return None
    return obj


def primero(obj, rutas):
    """Primer valor no vacío entre varias rutas candidatas."""
    if isinstance(rutas, str):
        rutas = [rutas]
    for r in rutas or []:
        v = obtener(obj, r)
        if v not in (None, "", [], {}):
            return v
    return None


def a_fecha(v, tz_defecto: timezone):
    """Epoch (s o ms) o texto ISO -> datetime UTC. None si no se entiende."""
    if v in (None, "", 0):
        return None
    if isinstance(v, (int, float)) or (isinstance(v, str) and re.fullmatch(r"\d{9,13}", v)):
        x = float(v)
        if x > 1e11:  # milisegundos
            x /= 1000
        return datetime.fromtimestamp(x, timezone.utc)
    s = str(v).strip().replace("Z", "+00:00")
    for fmt in (None, "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%d/%m/%Y %H:%M"):
        try:
            dt = datetime.fromisoformat(s) if fmt is None else datetime.strptime(s, fmt)
            break
        except ValueError:
            dt = None
    if dt is None:
        return None
    if dt.tzinfo is None:  # sin zona: se asume la de config (Colombia = UTC-5)
        dt = dt.replace(tzinfo=tz_defecto)
    return dt.astimezone(timezone.utc)


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if dt else None


def norm_posicion(v, vr: dict) -> str | None:
    """'E06' -> 'E6', ' 101 ' -> '101'; luego alias de config ("RMT101": "101")."""
    if v in (None, ""):
        return None
    s = str(v).strip().upper()
    alias = {str(k).upper(): str(x).upper() for k, x in vr.get("alias_posiciones", {}).items()
             if not str(k).startswith("_")}
    if s in alias:
        return alias[s]
    for rx in vr.get("limpiar_posicion_regex", []):  # ej. "^STAND\\s*" para quitar prefijos
        s = re.sub(rx, "", s, flags=re.I).strip()
    m = re.fullmatch(r"([A-Z]*)0*(\d+)([A-Z]*)", s)
    if m:
        s = f"{m.group(1)}{int(m.group(2))}{m.group(3)}"
    return alias.get(s, s)


def _tz(vr):
    return timezone(timedelta(hours=float(vr.get("utc_offset_si_sin_zona", -5))))


# Mapeo confirmado con el diagnóstico real del 2026-12-13 (mensaje del 83, AV8509/AV8532)
# y con GET /fis/stands (posición en "stand", aeronave "acType", matrícula "reg").
# Se usa cuando config_escaleras.json no trae "vuelos_reales.campos" (o le falta un campo).
CAMPOS_DEFECTO = {
    "posicion": ["data.pk.stand", "data.stand"],
    "aeronave": ["data.inbFlight.aircraftType", "data.outbFlight.aircraftType", "data.acType"],
    "matricula": ["data.inbFlight.registration", "data.outbFlight.registration", "data.reg"],
    "aerolinea_llegada": ["data.inbFlight.iataAirlineCode"],
    "vuelo_llegada": ["data.inbFlight.flightNumber"],
    "origen": ["data.inbFlight.origin"],
    "llegada_programada": ["data.inbFlight.scheduledTime"],
    "llegada_estimada": ["data.inbFlight.estimatedTime"],
    "llegada_real": ["data.inbFlight.onOffBlockTime"],
    "llegada_borrada": ["data.inbFlight.deleted"],
    "aerolinea_salida": ["data.outbFlight.iataAirlineCode"],
    "vuelo_salida": ["data.outbFlight.flightNumber"],
    "destino": ["data.outbFlight.destination"],
    "salida_programada": ["data.outbFlight.scheduledTime"],
    "salida_estimada": ["data.outbFlight.estimatedTime"],
    "salida_real": ["data.outbFlight.onOffBlockTime"],
    "salida_borrada": ["data.outbFlight.deleted"],
    "en_posicion": [],
    "transito_mixto": [],
}


def campos(vr: dict) -> dict:
    c = dict(CAMPOS_DEFECTO)
    c.update({k: v for k, v in (vr.get("campos") or {}).items() if not k.startswith("_")})
    return c


def normalizar(msg: dict, vr: dict, ahora: datetime):
    """Un FIS_STAND -> (posicion, vuelo|None). vuelo=None = la posición no tiene un vuelo
    que nos interese (libre, vuelo borrado, ya salió o aerolínea fuera de solo_aerolineas)."""
    c, tz = campos(vr), _tz(vr)
    pos = norm_posicion(primero(msg, c.get("posicion")), vr)
    if not pos:
        return None, None
    cias = {str(x).upper() for x in vr.get("solo_aerolineas", [])}

    def hora(clave):
        return a_fecha(primero(msg, c.get(clave)), tz)

    def texto(clave):
        v = primero(msg, c.get(clave))
        return None if v is None else str(v).strip()

    def lado(cia_k, num_k, borrada_k, horas):
        """Datos de la llegada o de la salida; None si no hay, está borrada o no es de las aerolíneas."""
        num = texto(num_k)
        hs = [hora(h) for h in horas]
        if not (num or any(hs)) or primero(msg, c.get(borrada_k)) is True:
            return None
        cia = (texto(cia_k) or re.match(r"[A-Z0-9]{2}", (num or "").upper() + "  ").group(0)).upper().strip()
        if cias and cia not in cias:
            return None
        vuelo = num if not cia or (num or "").upper().startswith(cia) else f"{cia} {num}"
        return {"vuelo": vuelo or "", "real": hs[0], "hora": hs[0] or hs[1] or hs[2]}

    lle = lado("aerolinea_llegada", "vuelo_llegada", "llegada_borrada",
               ("llegada_real", "llegada_estimada", "llegada_programada"))
    sal = lado("aerolinea_salida", "vuelo_salida", "salida_borrada",
               ("salida_real", "salida_estimada", "salida_programada"))
    if sal and sal["real"] and sal["real"] <= ahora:
        return pos, None  # off-block de la salida: el avión ya se fue
    if not (lle or sal):
        return pos, None

    en_pos = bool(lle and lle["real"] and lle["real"] <= ahora) or bool(primero(msg, c.get("en_posicion")))
    if not en_pos and vr.get("deducir_en_posicion_por_hora", False) and lle and lle["hora"] and lle["hora"] <= ahora:
        en_pos = True
    if not lle and sal:
        en_pos = True  # solo salida (avión pernoctado / ya en posición)

    v = {"posicion": pos, "aeronave": texto("aeronave") or "", "en_posicion": en_pos,
         "transito_mixto": bool(primero(msg, c.get("transito_mixto"))),
         "escaleras": [], "en_camino": []}
    if texto("matricula"):
        v["matricula"] = texto("matricula")
    if lle:
        v["llegada"] = {"vuelo": lle["vuelo"], "origen": texto("origen") or "", "hora": iso(lle["hora"])}
    if sal:
        v["salida"] = {"vuelo": sal["vuelo"], "destino": texto("destino") or "", "hora": iso(sal["hora"])}
    return pos, v


# --------------------------------------------------------------------------
# 3. Estado acumulado entre corridas (por si el feed solo manda cambios)
# --------------------------------------------------------------------------
def desde_instantanea(resp) -> list:
    """Respuesta de GET /fis/stands (foto de TODAS las posiciones al abrir el mapa) ->
    lista de mensajes con la misma forma que FIS_STAND del WebSocket.
    Acepta lista, {"data": [...]}, {"stands": [...]} o {stand: {...}}; cada elemento puede
    venir ya envuelto ({"messageType", "data"}) o ser directamente el "data"."""
    if isinstance(resp, dict):
        for k in ("data", "stands", "content", "items", "result"):
            if isinstance(resp.get(k), (list, dict)):
                return desde_instantanea(resp[k])
        resp = list(resp.values())
    out = []
    for x in resp if isinstance(resp, list) else []:
        if not isinstance(x, dict):
            continue
        out.append(x if "messageType" in x else {"messageType": "FIS_STAND", "data": x})
    return out


def fusionar(anterior: dict | None, mensajes: list, vr: dict, ahora: datetime,
             instantanea: list | None = None) -> dict:
    """{posicion: vuelo}. Si hay instantánea (/fis/stands) se parte de ella; si no, del estado
    de la corrida anterior. Luego se aplican los mensajes del WebSocket en orden (el último
    gana) y se limpian vuelos que ya salieron o envejecieron."""
    estado = {} if instantanea else dict((anterior or {}).get("posiciones", {}))
    for m in (instantanea or []) + list(mensajes):
        pos, v = normalizar(m, vr, ahora)
        if not pos:
            continue
        if v is None:
            estado.pop(pos, None)
        else:
            v["_visto"] = iso(ahora)
            estado[pos] = v

    margen = timedelta(minutes=vr.get("margen_tras_salida_min", 20))
    vida = timedelta(hours=vr.get("olvidar_sin_noticias_horas", 6))
    limpio = {}
    for pos, v in estado.items():
        sal = a_fecha((v.get("salida") or {}).get("hora"), timezone.utc)
        visto = a_fecha(v.get("_visto"), timezone.utc)
        if sal and sal + margen < ahora:
            continue  # su salida ya pasó
        if visto and visto + vida < ahora:
            continue  # nadie volvió a hablar de este vuelo en horas
        limpio[pos] = v
    return {"actualizado": iso(ahora), "posiciones": limpio}


# --------------------------------------------------------------------------
# 4. Escaleras -> posición por cercanía GPS
# --------------------------------------------------------------------------
def distancia_m(a, b):
    lat1, lon1, lat2, lon2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = (math.sin((lat2 - lat1) / 2) ** 2
         + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2)
    return 2 * 6_371_000 * math.asin(math.sqrt(h))


def posicion_cercana(lat, lon, coords: dict, radio_m: float):
    """Posición más cercana a (lat, lon) dentro de radio_m, o None."""
    if lat in (None, "") or lon in (None, ""):
        return None
    mejor, dmin = None, radio_m
    for pos, c in coords.items():
        d = distancia_m((float(lat), float(lon)), (float(c[0]), float(c[1])))
        if d <= dmin:
            mejor, dmin = pos, d
    return mejor


# --------------------------------------------------------------------------
# 5. Diagnóstico
# --------------------------------------------------------------------------
def rutas_hoja(obj, pref=""):
    """Todas las rutas 'a.b.c' que llevan a un valor simple."""
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield from rutas_hoja(v, f"{pref}.{k}" if pref else str(k))
    elif isinstance(obj, list):
        for i, v in enumerate(obj[:3]):
            yield from rutas_hoja(v, f"{pref}.{i}")
    else:
        yield pref, obj


def diagnostico(mensajes: list, vr: dict):
    print(f"\n=== {len(mensajes)} mensajes FIS_STAND ===")
    if not mensajes:
        print("No llegó ningún FIS_STAND. Prueba más segundos (--diagnostico 120) o revisa en el\n"
              "navegador (F12 > Red > WS > liveFeed) si el mapa los recibe al abrir.")
        return
    ejemplos, cuenta = defaultdict(list), Counter()
    for m in mensajes:
        for r, v in rutas_hoja(m):
            cuenta[r] += 1
            if v not in (None, "") and len(ejemplos[r]) < 3 and v not in ejemplos[r]:
                ejemplos[r].append(v)
    print("\nCampos presentes (veces | ruta | ejemplos). Copia la ruta que corresponda a\n"
          "config_escaleras.json -> vuelos_reales -> campos:\n")
    for r in sorted(cuenta):
        ej = ", ".join(repr(x)[:40] for x in ejemplos[r])
        print(f"{cuenta[r]:5d} | {r:45s} | {ej}")

    print("\nPrimer mensaje completo:")
    print(json.dumps(mensajes[0], ensure_ascii=False, indent=1)[:3000])

    ahora = datetime.now(timezone.utc)
    est = fusionar(None, mensajes, vr, ahora)["posiciones"]
    print(f"\n=== Con el mapeo actual: {len(est)} posiciones con vuelo ===")
    print(f"{'pos':6s} {'en_pos':6s} {'aeronave':8s} {'llega':10s} {'origen':6s} {'hora llega':20s} "
          f"{'sale':10s} {'destino':7s} {'hora sale':20s}")
    for pos in sorted(est, key=lambda p: (len(p), p)):
        v = est[pos]
        lle, sal = v.get("llegada") or {}, v.get("salida") or {}
        print(f"{pos:6s} {str(v['en_posicion']):6s} {v['aeronave'][:8]:8s} {lle.get('vuelo', '')[:10]:10s} "
              f"{lle.get('origen', '')[:6]:6s} {str(lle.get('hora') or ''):20s} {sal.get('vuelo', '')[:10]:10s} "
              f"{sal.get('destino', '')[:7]:7s} {str(sal.get('hora') or ''):20s}")
    res = [normalizar(m, vr, ahora) for m in mensajes]
    sin_pos = sum(1 for p, _ in res if not p)
    sin_vuelo = sorted({p for p, v in res if p and v is None})
    if sin_pos:
        print(f"\nOJO: {sin_pos} mensajes sin posición con el mapeo actual (revisa campos.posicion).")
    if sin_vuelo:
        print(f"\nPosiciones sin vuelo de interés (libres, borrado, ya salió o aerolínea fuera de "
              f"solo_aerolineas): {', '.join(sin_vuelo)}")


def main():
    ap = argparse.ArgumentParser(description="Diagnóstico de FIS_STAND (vuelos por posición)")
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--diagnostico", type=int, metavar="SEG", help="conectarse SEG segundos (pide PROVEO_USER/PROVEO_PASS)")
    g.add_argument("--archivo", help="analizar un JSONL ya capturado, sin conectarse")
    ap.add_argument("--config", default="config_escaleras.json")
    ap.add_argument("--crudo", default="fis_crudo.jsonl", help="dónde guardar todos los mensajes crudos")
    ap.add_argument("--ver", action="store_true", help="navegador visible en el login")
    a = ap.parse_args()

    vr = json.load(open(a.config, encoding="utf-8")).get("vuelos_reales", {})
    if a.archivo:
        mensajes = leer_jsonl(a.archivo)
    else:
        import os
        from proveo_extractor import obtener_token
        token = obtener_token(os.environ["PROVEO_USER"], os.environ["PROVEO_PASS"], headless=not a.ver)
        mensajes = escuchar_fis(token, a.diagnostico, crudo=a.crudo)
        print(f"Todos los mensajes crudos (GEO, STATE, FIS_STAND...) quedaron en {a.crudo}")
    diagnostico(mensajes, vr)


if __name__ == "__main__":
    main()
