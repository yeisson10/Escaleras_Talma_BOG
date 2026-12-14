// Función de Vercel: GET /api/data
// Lee data.json de la rama "datos" del repo en GitHub (la escribe GitHub Actions)
// y se lo entrega a la pantalla. Así:
//   - un dato nuevo NO necesita redeploy de Vercel,
//   - funciona aunque el repo sea privado (el token vive en Vercel, nunca en el navegador).
// Variables de entorno en Vercel (Settings > Environment Variables):
//   GITHUB_REPO   = usuario/repositorio        (obligatoria)
//   GITHUB_TOKEN  = token de solo lectura       (obligatoria si el repo es privado; recomendada siempre)
//   DATA_BRANCH   = datos                       (opcional)
//   DATA_PATH     = data.json                   (opcional)
module.exports = async (req, res) => {
  const repo = process.env.GITHUB_REPO;
  const rama = process.env.DATA_BRANCH || 'datos';
  const ruta = process.env.DATA_PATH || 'data.json';
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // Nunca cachear: ni el navegador, ni la CDN de Vercel, ni proxies intermedios.
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('CDN-Cache-Control', 'no-store');
  res.setHeader('Vercel-CDN-Cache-Control', 'no-store');

  if (!repo) {
    res.statusCode = 500;
    return res.end(JSON.stringify({ error: 'Falta la variable GITHUB_REPO en Vercel' }));
  }
  const headers = {
    Accept: 'application/vnd.github.raw+json',
    'User-Agent': 'cco-escaleras',
    'X-GitHub-Api-Version': '2022-11-28',
    'Cache-Control': 'no-cache'
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

  try {
    const url = `https://api.github.com/repos/${repo}/contents/${encodeURIComponent(ruta)}?ref=${encodeURIComponent(rama)}`;
    const r = await fetch(url, { headers, cache: 'no-store' });
    if (!r.ok) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ error: `GitHub respondió ${r.status} al leer ${ruta} (rama ${rama})` }));
    }
    const texto = await r.text();
    JSON.parse(texto); // si el archivo viniera dañado, mejor error claro que pantalla rota
    res.statusCode = 200;
    return res.end(texto);
  } catch (e) {
    res.statusCode = 502;
    return res.end(JSON.stringify({ error: 'No se pudo leer data.json: ' + e.message }));
  }
};
