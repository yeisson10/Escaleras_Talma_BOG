# Despliegue 24/7 — BOG Control de Escaleras

Esta carpeta es el repositorio completo, listo para subir a GitHub tal cual.

```
.github/workflows/actualizar_datos.yml   el robot: cada ~5 min extrae de proveo y publica data.json
requirements.txt                         librerías de Python del robot
proveo/                                  extractor, filtro, fis_stand.py (vuelos) y config_escaleras.json (reglas)
public/                                  la pantalla CCO (lo único que Vercel publica)
api/data.js                              función de Vercel: entrega data.json a la pantalla
vercel.json                              le dice a Vercel qué publicar y que ignore la rama "datos"
.gitignore                               evita subir CSV, unidades.json y capturas de error
```

## Cómo fluye el dato

```
GitHub Actions (cada ~5 min)          rama "datos" del repo           Vercel
 login proveo -> extractor -> filtro -> data.json (1 solo commit) <- /api/data <- pantalla (cada 30 s)
```

- `data.json` NO va a `main`: va a una rama aparte llamada `datos`, y siempre es un único commit que se reemplaza. El repo no crece y Vercel no redespliega cada 5 minutos (el plan gratis de Vercel permite 100 despliegues al día; 288 commits diarios lo romperían).
- La pantalla no lee GitHub directamente: llama a `/api/data` en su propio dominio, y esa función lee GitHub con un token guardado en Vercel. El token nunca llega al navegador y funciona con repo público o privado.
- Si `data.json` no cambió, el robot no hace commit.

## Paso a paso (una sola vez)

### 1. GitHub
1. Crear el repositorio y subir el contenido de esta carpeta (incluida la carpeta oculta `.github`).
   En la web: *Add file > Upload files* y arrastrar todo. Si `.github` no se sube al arrastrar, crear el archivo a mano con *Add file > Create new file* y nombre `.github/workflows/actualizar_datos.yml`, pegando el contenido.
2. *Settings > Secrets and variables > Actions > New repository secret*:
   - `PROVEO_USER` = usuario de proveo
   - `PROVEO_PASS` = contraseña de proveo
3. *Actions > Actualizar datos de escaleras > Run workflow* para la primera corrida. Al terminar (verde) debe existir la rama `datos` con `data.json`.

### 2. Token de lectura para Vercel
GitHub > foto de perfil > *Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token*:
- Repository access: *Only select repositories* > este repo.
- Permissions > Repository > *Contents: Read-only*. Nada más.
- Anotar la fecha de vencimiento: cuando venza, la pantalla mostrará "Error de conexión" hasta poner uno nuevo en Vercel.

### 3. Vercel
1. *Add New > Project* > importar el repo. Framework Preset: **Other**. No tocar Build ni Output (lo define `vercel.json`).
2. *Environment Variables* (antes de darle Deploy, o después en *Settings* y redesplegar):
   - `GITHUB_REPO` = `yeisson10/Escaleras_Talma_BOG`
   - `GITHUB_TOKEN` = el token del paso 2
3. Deploy. Abrir `https://<proyecto>.vercel.app/api/data`: debe mostrar el JSON. Luego abrir la raíz: la pantalla.

## Vuelos reales (FIS_STAND)

```
proveo_extractor.py --fis 20      login -> unidades (REST) -> escucha 20 s el WebSocket liveFeed
        │                         y guarda los mensajes FIS_STAND en unidades.json["fis_stand"]
        ▼
filtrar_escaleras.py              escaleras (igual que antes)
        │  + fis_stand.py         FIS_STAND -> vuelos por posición, usando el mapeo de
        │                         config_escaleras.json -> "vuelos_reales" -> "campos"
        │  + fis_estado.json      vuelos de la corrida anterior (el robot lo guarda en la rama "datos")
        ▼
data.json                         posiciones[] con llegada/salida reales + escaleras por cercanía GPS
```

- **Confirmar el formato una vez** (en Colab o el PC, no en Actions porque sus logs son públicos):
  `python fis_stand.py --diagnostico 60` escucha 60 s, guarda todo en `fis_crudo.jsonl` e imprime cada
  campo del mensaje con ejemplos y cómo quedan los vuelos con el mapeo actual. Se corrige la ruta que
  salga vacía en `vuelos_reales.campos` y se repite sin conectarse: `python fis_stand.py --archivo fis_crudo.jsonl`.
- **Coordenadas de posiciones**: `vuelos_reales.coordenadas_posiciones` = `{"101": [lat, lon], ...}`.
  Una escalera a menos de `radio_escalera_m` de una posición cuenta como asignada. Sin coordenadas
  ninguna escalera se puede ubicar.
- **`vuelos_reales.fuente`**: `auto` (por defecto) usa vuelos reales solo cuando llegan FIS_STAND
  legibles y hay coordenadas; si falta algo sigue simulando y la pantalla dice "Vuelos simulados".
  `fis_stand` = siempre reales. `simulado` = siempre simulados.
- Si el WebSocket solo manda cambios, `fis_estado.json` conserva los vuelos entre corridas; un vuelo se
  borra cuando sale (off-block), 20 min después de su hora de salida, o tras 6 h sin noticias.

## config.js de producción

Ya viene puesto en `public/config.js`:

```js
datos: {
  usar_mock: false,
  fuente: /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? "data.json" : "/api/data",
  refresco_seg: 30,
  vencidos_min: 15
},
```

En Vercel lee `/api/data`; en el PC (`python -m http.server`) sigue leyendo el `data.json` local. `vencidos_min` sube de 5 a 15 porque el cron de GitHub se atrasa.

## Cosas que hay que saber

- **El cron no es puntual.** `*/5` es el mínimo de GitHub y en horas de mucha carga se atrasa 5–15 min o se salta corridas. La pantalla muestra "Última actualización" y avisa "datos desactualizados" pasados 15 min.
- **Minutos de GitHub Actions.** En repo público son gratis e ilimitados. En repo privado el plan gratis trae ~2.000 min/mes y este robot gasta unos 8.600 (288 corridas/día de 1–2 min), así que se acabarían en la primera semana.
- **Logs.** El extractor ya no imprime la URL de redirección (traía un token temporal) y GitHub tapa el token con `***` si llegara a aparecer.
- **Rama `datos`.** No la borres ni la protejas: el robot la reescribe en cada corrida.
- **Cambiar reglas de la pantalla**: editar `public/config.js` y subirlo a `main` (eso sí despliega en Vercel, una vez). **Cambiar clasificación de escaleras**: `proveo/config_escaleras.json` (lo usa la siguiente corrida, sin desplegar).
- La carpeta maestra del diseño sigue siendo `cco/` del proyecto. Si cambia, copiar sus archivos a `public/` conservando el bloque `datos` de arriba.
