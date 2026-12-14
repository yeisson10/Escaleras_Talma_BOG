"""
Extractor mínimo de unidades de proveo (Quantum1) - BOG.

Lo que se descubrió en la auditoría (2026-12-10):
  * Login: SSO en https://sai.analytics.proveo.com/login/sso  ->  redirige a
    https://map.sai.quantum1.aero/?exgtoken=...  ->  la app llama
    GET  /session/fetch-token?exgtoken=...   y el token llega en la CABECERA
    de respuesta "accessToken" (no es cookie ni Bearer).
  * Todas las llamadas a la API llevan la cabecera   accessToken: <token>
    (sin ella responden 401).
  * Foto inicial de unidades:   POST /api/initial2   body JSON: []
  * Árbol de tipos de unidad:   GET  /api/units/types/tree?permissionChecked=true
  * Tiempo real: WebSocket      wss://map.sai.quantum1.aero/liveFeed?accessToken=<token>
      - el servidor manda "ping" (texto), el cliente responde "pong"
      - "expired" = sesión vencida
      - resto: JSON {"messageType": "GEO" | "STATE" | "FIS_STAND" | ..., "data": {...}}
        GEO   -> data.unitId + posición (geoInfo, con beginTime)
        STATE -> estado de la unidad
        FIS_STAND -> info de vuelo por posición (data.pk.stand)
  * Iconos de tipo vistos: PassengerStepSelfPropelled (= carro escalera).

Uso:
    pip install playwright requests websocket-client
    playwright install chromium
    export PROVEO_USER=...  PROVEO_PASS=...
    python proveo_extractor.py               # snapshot -> unidades.json
    python proveo_extractor.py --live 60     # además escucha el WebSocket 60 s
    python proveo_extractor.py --fis 20      # además guarda en unidades.json los FIS_STAND
                                             # (vuelos por posición) de 20 s de WebSocket

Nunca pongas usuario/clave en el código: usa variables de entorno o GitHub Secrets.
"""
import argparse
import json
import os
import sys
import time

import requests

BASE = "https://map.sai.quantum1.aero"
LIVE_URL = f"{BASE}/live"


# --------------------------------------------------------------------------
# 1. Login vía SSO con Playwright y captura del accessToken
# --------------------------------------------------------------------------
def sin_query(url: str) -> str:
    """URL sin parámetros: el ?exgtoken=... de la redirección es una credencial
    y no debe quedar en los logs (en GitHub Actions los logs se pueden leer)."""
    return url.split("?")[0]


def obtener_token(user: str, pwd: str, headless: bool = True,
                  capturar: list | None = None, espera_extra: int = 0) -> str:
    """capturar: si es una lista, se le agregan las respuestas JSON que cargue el mapa
    (url sin query, método, cuerpo) -> para descubrir capas como la de posiciones.
    espera_extra: segundos que se deja cargar el mapa después del login."""
    from playwright.sync_api import sync_playwright

    respuestas = []

    token = {"v": None, "fuente": None}

    # OJO: el SSO (sai.analytics.proveo.com) también devuelve su propio
    # "accessToken", que NO sirve en el mapa (da 401). Solo aceptamos el
    # que viene de map.sai.quantum1.aero (session/fetch-token).
    def es_del_mapa(url: str) -> bool:
        return "map.sai.quantum1.aero" in url

    def on_response(resp):
        if capturar is not None and es_del_mapa(resp.url) \
                and "json" in (resp.headers.get("content-type") or ""):
            respuestas.append(resp)
        if token["v"] is None and es_del_mapa(resp.url):
            v = resp.headers.get("accesstoken")
            if v:
                token["v"], token["fuente"] = v, resp.url.split("?")[0]

    def on_request(req):
        # Respaldo: las llamadas de la app del mapa lo envían como cabecera
        if token["v"] is None and es_del_mapa(req.url):
            v = req.headers.get("accesstoken")
            if v:
                token["v"], token["fuente"] = v, req.url.split("?")[0]

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=headless)
        page = browser.new_page()
        page.on("response", on_response)
        page.on("request", on_request)
        page.set_default_timeout(60000)

        # 1. Esperar a que terminen las redirecciones (map -> SSO de proveo)
        try:
            page.goto(LIVE_URL, wait_until="networkidle", timeout=60000)
        except Exception as e:
            # networkidle puede no llegar nunca si la página hace sondeos; seguimos igual
            print("Aviso: networkidle no se alcanzó:", type(e).__name__)

        # 2. Ver dónde quedamos
        print("URL actual:", sin_query(page.url))

        # Si no redirigió al SSO, ir directo al formulario de login
        if "proveo.com" not in page.url:
            sso = ("https://sai.analytics.proveo.com/login/sso?sso=1"
                   "&returnUrl=https%3A%2F%2Fmap.sai.quantum1.aero%2F")
            page.goto(sso, wait_until="networkidle", timeout=60000)
            print("URL actual (SSO directo):", sin_query(page.url))

        # 3 y 4. Esperar el campo de contraseña hasta 60 s; si falla, captura
        try:
            page.wait_for_selector("input[type=password]", state="visible", timeout=60000)
        except Exception:
            page.screenshot(path="error_login.png", full_page=True)
            with open("error_login.html", "w", encoding="utf-8") as f:
                f.write(page.content())
            print("No apareció el campo de contraseña. URL:", sin_query(page.url))
            print("Guardé error_login.png y error_login.html")
            browser.close()
            raise

        # Formulario SSO de proveo: campos "User" y "Password", botón "Sign in"
        page.locator("input:not([type=password]):not([type=hidden])").first.fill(user)
        page.locator("input[type=password]").first.fill(pwd)
        page.get_by_role("button", name="Sign in").click()

        # Esperar a volver al mapa y a que aparezca SU token
        deadline = time.time() + 90
        while token["v"] is None and time.time() < deadline:
            page.wait_for_timeout(500)
        print("URL tras login:", sin_query(page.url))
        print("Token tomado de:", token["fuente"])  # solo la URL, nunca el token
        if not token["v"]:
            page.screenshot(path="error_token.png", full_page=True)
            print("Guardé error_token.png")
        if capturar is not None and token["v"]:
            page.wait_for_timeout(espera_extra * 1000)  # que el mapa cargue sus capas
            for r in respuestas:
                try:
                    cuerpo = r.body()
                    capturar.append({"url": sin_query(r.url), "metodo": r.request.method,
                                     "bytes": len(cuerpo), "json": json.loads(cuerpo)})
                except Exception:
                    pass
        browser.close()

    if not token["v"]:
        raise RuntimeError("No se capturó el accessToken del mapa (¿credenciales?)")
    if os.environ.get("GITHUB_ACTIONS") == "true":
        print(f"::add-mask::{token['v']}")  # GitHub tapa el token con *** si llegara a imprimirse
    return token["v"]


# --------------------------------------------------------------------------
# 2. Llamadas REST con el token
# --------------------------------------------------------------------------
def api(token: str, path: str, method: str = "GET", body=None):
    r = requests.request(
        method,
        f"{BASE}/{path.lstrip('/')}",
        headers={"accessToken": token, "Content-Type": "application/json"},
        data=None if body is None else json.dumps(body),
        timeout=60,
    )
    r.raise_for_status()
    return r.json()


def recolectar_unidades(tipos) -> list:
    """Aplana el árbol de tipos: una fila por unidad con su tipo.
    Recorre todo el árbol por si hay subniveles (tipos dentro de tipos)."""
    filas = []

    def walk(nodo, tipo=None):
        if isinstance(nodo, list):
            for x in nodo:
                walk(x, tipo)
        elif isinstance(nodo, dict):
            if "unitId" in nodo:
                filas.append({
                    "unitId": nodo["unitId"],
                    "unitName": nodo.get("unitName"),
                    "unitTypeId": nodo.get("unitTypeId"),
                    "tipo": tipo.get("name") if tipo else None,
                    "icono": tipo.get("imgName") if tipo else None,
                    "remark": nodo.get("remark"),
                })
            es_tipo = "units" in nodo or "imgName" in nodo
            for v in nodo.values():
                if isinstance(v, (list, dict)):
                    walk(v, nodo if es_tipo else tipo)

    walk(tipos)
    vistos, unicas = set(), []
    for f in filas:
        if f["unitId"] not in vistos:
            vistos.add(f["unitId"])
            unicas.append(f)
    return unicas


def snapshot(token: str) -> dict:
    # 1. Inventario: árbol de tipos -> lista plana de unidades
    tipos = api(token, "api/units/types/tree?permissionChecked=true")
    unidades = recolectar_unidades(tipos)
    ids = [u["unitId"] for u in unidades]
    print(f"Tipos: {len(tipos)} | Unidades en el árbol: {len(ids)}")

    # 2. initial2 recibe la LISTA DE unitId que se quieren ver (igual que el mapa).
    #    Con [] devuelve vacío; con todos los ids devuelve estado/posición de cada una.
    estado = api(token, "api/initial2", "POST", ids)
    n = len(estado) if isinstance(estado, (list, dict)) else 0
    print(f"initial2 devolvió {n} registros")

    return {
        "capturado": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "unidades": unidades,   # inventario plano con tipo
        "tipos": tipos,         # árbol original
        "initial2": estado,     # estado + posición en vivo
    }


# --------------------------------------------------------------------------
# 3. Feed en tiempo real (opcional)
# --------------------------------------------------------------------------
def escuchar(token: str, segundos: int, salida: str):
    import websocket  # websocket-client

    ws = websocket.create_connection(
        f"wss://map.sai.quantum1.aero/liveFeed?accessToken={token}",
        header=["Origin: " + BASE],
        timeout=10,
    )
    fin = time.time() + segundos
    n = 0
    with open(salida, "w", encoding="utf-8") as f:
        while time.time() < fin:
            try:
                msg = ws.recv()
            except websocket.WebSocketTimeoutException:
                ws.send("pong")
                continue
            if msg == "ping":
                ws.send("pong")
                continue
            if msg == "expired":
                print("Sesión vencida", file=sys.stderr)
                break
            f.write(msg + "\n")
            n += 1
    ws.close()
    print(f"{n} mensajes en vivo guardados en {salida}")


# --------------------------------------------------------------------------
def describir(obj, depth=0, max_depth=4):
    """Esquema resumido (llaves y tipos) para entender el JSON sin volcarlo."""
    if depth > max_depth:
        return "…"
    if isinstance(obj, list):
        return [f"len={len(obj)}", describir(obj[0], depth + 1)] if obj else []
    if isinstance(obj, dict):
        return {k: describir(v, depth + 1) for k, v in list(obj.items())[:40]}
    return type(obj).__name__


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--live", type=int, default=0, help="segundos escuchando el WebSocket")
    ap.add_argument("--out", default="unidades.json")
    ap.add_argument("--ver", action="store_true", help="navegador visible (depurar login)")
    ap.add_argument("--fis", type=int, default=0,
                    help="segundos escuchando FIS_STAND (vuelos por posición); van a unidades.json")
    ap.add_argument("--fis-crudo", default=None,
                    help="además guarda TODOS los mensajes del WebSocket en este JSONL (diagnóstico)")
    a = ap.parse_args()

    token = obtener_token(os.environ["PROVEO_USER"], os.environ["PROVEO_PASS"], headless=not a.ver)
    data = snapshot(token)
    if a.fis:
        from fis_stand import escuchar_fis
        # Foto de vuelos de TODAS las posiciones (lo mismo que carga el mapa al abrir).
        try:
            data["fis_stands"] = api(token, "fis/stands")
            n = len(data["fis_stands"]) if isinstance(data["fis_stands"], (list, dict)) else 0
            print(f"/fis/stands: {n} registros")
        except Exception as e:
            print(f"Aviso: no se pudo leer /fis/stands ({type(e).__name__})", file=sys.stderr)
        # Áreas del mapa (geocercas con polígono): de ahí salen coordenadas de posiciones
        try:
            data["areas"] = api(token, "api/areas")
        except Exception as e:
            print(f"Aviso: no se pudo leer /api/areas ({type(e).__name__})", file=sys.stderr)
        try:
            data["fis_stand"] = escuchar_fis(token, a.fis, crudo=a.fis_crudo)
        except Exception as e:
            # Sin vuelos no se detiene el robot: filtrar_escaleras.py usa el estado anterior.
            print(f"Aviso: no se pudo leer FIS_STAND ({type(e).__name__})", file=sys.stderr)
            data["fis_stand_error"] = type(e).__name__
        print(f"FIS_STAND capturados: {len(data.get('fis_stand', []))}")
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print(f"Snapshot guardado en {a.out}")
    print(json.dumps({k: describir(v) for k, v in data.items() if k not in ("capturado", "fis_stand", "fis_stands", "areas")},
                     ensure_ascii=False, indent=1)[:4000])

    if a.live:
        escuchar(token, a.live, "live_feed.jsonl")


if __name__ == "__main__":
    main()
