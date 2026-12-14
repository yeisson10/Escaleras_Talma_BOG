/* ==========================================================================
   CONFIGURACIÓN DE LA PANTALLA CCO — BOG Control de Escaleras
   Toda regla operativa vive aquí. Edita este archivo, no app.js ni mapa.js.
   Rangos: "101-107", "E1-E27", "80-89" se expanden solos.
   Escaleras requeridas por posición, en este orden:
     1) excepciones[posicion]          (manda siempre)
     2) posición restringida           -> reglas.restringida_requiere (sin doble)
     3) vuelo con tránsito mixto       -> al menos reglas.transito_mixto_requiere
     4) zona.requiere                  (o reglas.por_defecto)
   Coordenadas del mapa: píxeles de la captura de proveo (1896 x 953), x a la
   derecha, y hacia abajo. Se ajustan aquí si una posición quedó corrida.
   ========================================================================== */
window.CCO_CONFIG = {
  titulo: "BOG - Control de Escaleras",
  zona_horaria: "America/Bogota",

  datos: {
    usar_mock: false,                // true = simulación interna (demo sin datos); false = lee la fuente
    // PRODUCCIÓN (Vercel): la pantalla lee /api/data, una función de Vercel que trae
    // data.json de la rama "datos" del repo (la actualiza GitHub Actions cada ~5 min).
    // En el PC (python -m http.server) sigue leyendo el data.json local.
    fuente: /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? "data.json" : "/api/data",
    refresco_seg: 60,               // cada cuánto la pantalla consulta /api/data
    vencidos_min: 15                 // el cron de GitHub suele atrasarse 5-15 min: avisar solo pasado esto
  },

  reglas: {
    por_defecto: 1,
    restringida_requiere: 0,         // confirmado 2026-12-10: las restringidas NO llevan escalera
    transito_mixto_requiere: 2,
    solo_con_vuelo: true,
    anticipacion_min: 15             // una llegada exige escaleras desde X min antes
  },

  pantalla: {
    vista_inicial: "cuadros",        // "cuadros" o "mapa"
    sin_scroll: true,
    alto_min_tarjeta: 60,
    mostrar_restringidas: false      // true = mostrarlas (en azul) aunque no lleven escalera
  },

  tema: {
    modo: "auto",                    // "auto" (por hora de Colombia), "claro" u "oscuro"
    claro_desde: "06:00",
    oscuro_desde: "18:00"
  },

  // Zonas operativas. color y mapa (polígono) dibujan la división en el mapa.
  zonas: [
    { id: "100s",  nombre: "Remotas 100",   requiere: 2, color: "#22b8d6", posiciones: ["101-107"],
      mapa: [[197,712],[640,712],[640,832],[197,832]] },
    { id: "echos", nombre: "Echos",         requiere: 2, color: "#3b7cff", posiciones: ["E1-E28"],
      mapa: [[760,712],[1830,712],[1830,915],[1565,915],[1565,835],[760,835]] },
    { id: "60s",   nombre: "Remotas 60",    requiere: 2, color: "#8b5cf6", posiciones: ["60-68"],
      mapa: [[1210,195],[1355,195],[1355,420],[1210,420]] },
    { id: "nac",   nombre: "Nacional",      requiere: 1, color: "#b5c934", posiciones: ["71", "72", "74", "80-89"],
      mapa: [[195,525],[525,525],[525,712],[195,712]] },
    { id: "int",   nombre: "Internacional", requiere: 1, color: "#e5484d", posiciones: ["36"],
      mapa: [[520,195],[1205,195],[1205,455],[520,455]] }
  ],

  // Posiciones que comparten el mismo espacio físico: solo una puede estar ocupada a la vez.
  // Se muestran como UNA tarjeta/placa con el nombre de la que esté en uso. La primera es la principal.
  posiciones_compartidas: [["E6", "E7"], ["E8", "E9"], ["E15", "E15A", "E15B"]],

  // Posiciones restringidas: NO llevan escalera (confirmado por Operaciones).
  restringidas: ["36", "71", "72", "74", "80-89"],

  // Casos puntuales: { "E12": { requiere: 1, nota: "Obra en plataforma" } }
  excepciones: {},

  mapa: {
    escala_unidades: 3,              // tamaño de las escaleras 3D (1 = tamaño real)
    rastro_seg: 120,                 // cuánto recorrido se dibuja detrás de cada escalera
    fps_max: 30,                     // tope de cuadros por segundo (cuida PCs modestos)
    // Dónde se parquea el avión en cada posición [x, y, rumbo en grados; 0 = nariz al norte]
    posiciones: {
      "101":[432,772,0], "102":[397,772,0], "103":[363,772,0], "104":[328,772,0], "105":[295,772,0], "106":[260,772,0], "107":[225,772,0],
      "E1":[790,792,0], "E2":[862,800,0], "E3":[943,796,0], "E4":[1012,796,0], "E5":[1080,796,0],
      "E6":[1150,758,0], "E8":[1208,756,0], "E10":[1264,744,0],
      "E11":[1323,744,0], "E12":[1385,744,0], "E13":[1443,744,0], "E14":[1503,744,0], "E15":[1576,756,0],
      "E16":[1610,746,0], "E17":[1656,750,0], "E18":[1716,796,270], "E19":[1716,762,270], "E20":[1788,762,90],
      "E21":[1790,794,90], "E22":[1790,826,90], "E23":[1772,872,315], "E24":[1740,886,0], "E25":[1706,886,0],
      "E26":[1668,886,0], "E27":[1632,886,0], "E28":[1596,886,0],
      "60":[1240,208,270], "61":[1240,243,270], "62":[1240,278,270], "63":[1240,312,270], "64":[1240,348,270], "65":[1322,340,90], "66":[1322,302,90],
      "67":[1322,264,90], "68":[1322,222,90],
      "71":[467,556,180], "72":[432,556,180], "74":[365,556,180],
      "80":[222,655,270], "81":[228,684,270], "82":[260,690,0], "83":[292,686,0], "84":[328,686,0],
      "85":[362,686,0], "86":[397,686,0], "87":[430,686,0], "88":[465,686,0], "89":[498,686,0],
      "36":[595,288,0]
    },
    bases: [
      { nombre: "Base GSE Filtro OPAIN", x: 700, y: 800, rotulo: "abajo" },
      { nombre: "Base GSE Echos",        x: 1755, y: 932, rotulo: "izquierda" }
    ],
    // Calibración GPS -> mapa para datos reales de proveo (lat/lon de cada unidad).
    // Pon 3 puntos conocidos (por ejemplo 3 posiciones con su lat/lon de FIS_STAND).
    georef: [
      // { lat: 4.6970, lon: -74.1420, x: 432, y: 772 },
    ]
  },

  alarma: {
    repetir_seg: 6,
    volumen: 0.35,
    tonos_hz: [880, 660]
  }
};
