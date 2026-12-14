# 🛫 Escaleras BOG · Monitoreo en tiempo real de escaleras de pasajeros

> Pantalla 24/7 para el Centro de Control de Operaciones (CCO) que muestra, posición por posición, si cada avión en el Aeropuerto Internacional El Dorado (BOG) tiene las escaleras que necesita, y avisa con alarma cuando falta alguna.

**🔴 En vivo:** [escaleras-talma-bog.vercel.app](https://escaleras-talma-bog.vercel.app/)

<p align="center">
  <img src="docs/capturas/cuadros.png" alt="Vista de cuadros: semáforo por posición" width="100%">
</p>

| Mapa 2D | Detalle del mapa | Tooltip de escaleras |
|---|---|---|
| ![Vista de mapa](docs/capturas/mapa.png) | ![Detalle del mapa](docs/capturas/mapa-detalle.png) | ![Tooltip](docs/capturas/tooltip.png) |

---

## El problema

En las posiciones remotas de El Dorado los pasajeros suben y bajan por escalera, y muchas posiciones exigen **dos** escaleras (una por puerta). La flota se compone de carros escalera motorizados y escaleras de tiro, repartidos por toda la plataforma, y el CCO tenía que cruzar a mano tres fuentes de información:

- dónde está cada escalera (GPS de la plataforma de flota),
- qué vuelo está o va a llegar a cada posición,
- qué regla aplica a cada posición (doble escalera, restringida, compartida).

Cuando hay un pico operativo, una escalera que falta se traduce en un avión que espera con los pasajeros a bordo. Este proyecto automatiza ese cruce de punta a punta, **sin intervención humana**, y lo muestra en una pantalla que se lee desde el otro lado de la sala.

## Qué hace

- 🔄 Cada 5 minutos extrae la posición GPS de toda la flota y los vuelos asignados a cada posición.
- 🧹 Clasifica las unidades: carros escalera A320 y escaleras de tiro entran, y los equipos para fuselaje ancho se excluyen.
- 📐 Aplica las reglas operativas: doble escalera en las 100s, Echos y remotas 60–68; posiciones restringidas; posiciones compartidas (E6/E7, E8/E9, E15/E15A/E15B).
- 📍 Asigna cada escalera a la posición más cercana con coordenadas de OpenStreetMap y de las áreas de la plataforma.
- 🚦 Semáforo por posición (déficit / completa / restringida), alarma sonora con silencio, vista de tarjetas y mapa 2D sin scroll, y tema claro u oscuro según la hora de Colombia.
- ⚙️ **Todo es parametrizable**: las reglas viven en `config_escaleras.json` y `public/config.js`, no en el código.

## Stack tecnológico

| Capa | Tecnología | Para qué |
|---|---|---|
| Extracción | **Python 3.12** · **Playwright** | Login SSO automatizado y captura del token de sesión desde el tráfico de red |
| Tiempo real | **WebSockets** (`websocket-client`) | Suscripción al feed en vivo de vuelos por posición, con ping/pong |
| Datos | **REST** (`requests`) · OpenStreetMap Overpass | Inventario de unidades, posición GPS, foto de vuelos y geometría de posiciones |
| Orquestación | **GitHub Actions** · cron-job.org | Corrida cada 5 min, caché de Chromium y publicación versionada de datos |
| Backend | **Vercel Serverless Functions** (Node.js) | `/api/data`: entrega el último `data.json` sin caché y sin exponer tokens |
| Frontend | **HTML · CSS · JavaScript vanilla** · SVG | Pantalla de TV 24/7, sin frameworks ni dependencias |

## Arquitectura

```
                 ┌───────────────────────────────┐
  cron-job.org ─▶│  GitHub Actions (cada 5 min)  │
 (workflow_      │                               │
  dispatch)      │  1. proveo_extractor.py       │
                 │     Playwright ─ login SSO ───┼──▶  Plataforma de flota
                 │     token de sesión           │     (REST + WebSocket)
                 │     REST: unidades + GPS ◀────┼───  inventario, posiciones,
                 │     WS:   vuelos por posición◀┼───  vuelos en vivo
                 │                               │
                 │  2. filtrar_escaleras.py      │
                 │     + config_escaleras.json   │◀──  OpenStreetMap
                 │     clasifica · reglas ·      │     (coordenadas posiciones)
                 │     asigna por GPS            │
                 │                               │
                 │  3. git push -f ─▶ rama datos │  (1 solo commit: data.json)
                 └───────────────────────────────┘
                                 │
                                 ▼
                 ┌───────────────────────────────┐
                 │  Vercel                       │
                 │  /api/data  ──▶ GitHub API    │  token de solo lectura
                 │  (no-store)     rama datos    │  en variables de entorno
                 │  /public    ──▶ HTML/CSS/JS   │
                 └───────────────────────────────┘
                                 │  fetch cada 60 s
                                 ▼
                 ┌───────────────────────────────┐
                 │  📺 Pantalla CCO (TV 24/7)     │
                 │  tarjetas · mapa 2D · alarma  │
                 └───────────────────────────────┘
```

**Decisiones de diseño**
- **Los datos no viven en `main`.** Cada corrida reemplaza un único commit en la rama `datos`, así el historial no crece y Vercel no redespliega cada 5 minutos.
- **El navegador nunca ve un token.** La pantalla llama a `/api/data` en su propio dominio y la función serverless es la que lee GitHub.
- **Costo cero.** Todo corre en los planes gratuitos de GitHub Actions, Vercel y cron-job.org.

## Retos técnicos

### 1. Autenticación SSO automatizada
La plataforma no expone una API pública con llave. El acceso pasa por un SSO que redirige con un token temporal en la URL, y la sesión útil llega en una **cabecera de respuesta**, no en una cookie ni como Bearer. Además, el SSO emite un primer token que la API rechaza con 401.
**Solución:** Playwright inicia sesión con credenciales autorizadas (GitHub Secrets) y escucha el tráfico de red. Solo acepta el token que emite el dominio de la API y lo usa en las llamadas REST y en el WebSocket.

### 2. Capturar un WebSocket que solo envía cambios
El feed en vivo manda cientos de mensajes por minuto (GPS, estados, telemetría) y apenas unos pocos de vuelos por posición. Como solo envía **cambios**, una corrida de 20 s no ve los vuelos que no se movieron.
**Solución:** se arranca con una foto completa por REST, se le suman los cambios del WebSocket (respondiendo ping/pong y detectando la sesión vencida) y el estado se acumula entre corridas en la rama `datos`.

### 3. El cron de GitHub no es puntual
El `schedule` de GitHub Actions es de mejor esfuerzo, y en producción pasó **más de 2 horas sin correr**, inaceptable para una pantalla operativa.
**Solución:** cron-job.org dispara `workflow_dispatch` por la API de GitHub cada 5 minutos, y el `schedule` queda como respaldo. Un `concurrency` evita que dos corridas se pisen.

### 4. Datos frescos sin caché ni redeploys
Servir `data.json` como archivo estático exigía un redeploy por actualización y la CDN entregaba datos viejos.
**Solución:** una función serverless lee la rama `datos` en cada petición, con `Cache-Control: no-store` en el navegador, la CDN y los proxies.

### 5. Posiciones sin coordenadas
La fuente de vuelos indica la posición por nombre, sin coordenadas.
**Solución:** se resuelven en cascada: coordenadas manuales, OpenStreetMap (`aeroway=parking_position`) y por último áreas de la plataforma. Una escalera cuenta como asignada si está dentro de un radio configurable.

### 6. UX para una TV que nadie toca
Sin mouse ni scroll: todo cabe en una pantalla, el déficit parpadea en rojo y suena una alarma, la columna de faltantes es fija para que nada salte durante un turno de 10 horas, y el tema cambia solo según la hora.

## Estructura del repositorio

```
.github/workflows/actualizar_datos.yml   Robot cada 5 min
proveo/proveo_extractor.py               Login SSO + REST + WebSocket
proveo/fis_stand.py                      Vuelos por posición (feed en vivo)
proveo/posiciones_bog.py                 Coordenadas de posiciones (OSM / plataforma)
proveo/filtrar_escaleras.py              Clasificación, reglas y asignación → data.json
proveo/config_escaleras.json             ⚙️ Reglas operativas (editable)
api/data.js                              Función Vercel /api/data
public/                                  Pantalla CCO (HTML/CSS/JS vanilla)
public/config.js                         ⚙️ Zonas, colores, umbrales, refresco
docs/capturas/                           Capturas de pantalla para este README
```

## Instalación

### Requisitos
- Python 3.12+
- Credenciales autorizadas de la plataforma de flota
- Cuentas gratuitas de GitHub, Vercel y cron-job.org (solo para desplegar)

### 1. Ejecutar en local

```bash
git clone https://github.com/yeisson10/Escaleras_Talma_BOG.git
cd Escaleras_Talma_BOG

python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
playwright install chromium

# Credenciales SOLO como variables de entorno (nunca en el código)
export PROVEO_USER="tu_usuario"
export PROVEO_PASS="tu_clave"

cd proveo
python proveo_extractor.py --out unidades.json --fis 20          # unidades + 20 s de feed en vivo
python filtrar_escaleras.py unidades.json config_escaleras.json  # genera data.json

# Ver la pantalla con los datos locales
cp data.json ../public/ && cd ../public
python -m http.server 8000    # abrir http://localhost:8000
```

> En `localhost` el frontend lee `data.json` directo; en producción usa `/api/data`.

### 2. Desplegar (24/7, costo cero)

1. **GitHub Secrets** (*Settings › Secrets and variables › Actions*): crea `PROVEO_USER` y `PROVEO_PASS`.
2. **Token de lectura**: crea un *fine-grained token* con permiso **Contents: Read-only** sobre este repo.
3. **Vercel**: importa el repo (Framework: *Other*, Output: `public`) y define las variables:
   - `GITHUB_REPO` = `usuario/repositorio`
   - `GITHUB_TOKEN` = token del paso 2
4. **Primera corrida**: *Actions › Actualizar datos de escaleras › Run workflow*. Debe aparecer la rama `datos`.
5. **Disparo puntual** (recomendado): en cron-job.org crea un job cada 5 min con
   `POST https://api.github.com/repos/<usuario>/<repo>/actions/workflows/actualizar_datos.yml/dispatches`,
   cabeceras `Authorization: Bearer <token con permiso Actions: write>` y `Accept: application/vnd.github+json`,
   y cuerpo `{"ref":"main"}`.
6. Abre `https://<tu-proyecto>.vercel.app` en la TV del CCO.

### 3. Ajustar reglas sin tocar código
- `proveo/config_escaleras.json`: qué unidades cuentan como escalera, qué posiciones llevan doble, cuáles son restringidas o compartidas, y radios y coordenadas.
- `public/config.js`: zonas, colores, umbrales de alerta, refresco y tema.

## Seguridad
- Las credenciales solo existen en GitHub Secrets y en las variables de entorno de Vercel.
- El token de sesión se enmascara en los logs (`::add-mask::`) y las URLs se imprimen sin parámetros.
- El navegador nunca recibe un token y la pantalla tiene `noindex`.

## Autor

**Yeisson Peña A.** 
[LinkedIn](https://www.linkedin.com/in/yeisson10/)
Proyecto construido para el CCO de operaciones en tierra del Aeropuerto El Dorado, BOG.
