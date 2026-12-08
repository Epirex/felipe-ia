// ============================================================
// ALERTAS METEOROLÓGICAS DEL SMN (Servicio Meteorológico Nacional)
// ------------------------------------------------------------
// Fuente: https://ssl.smn.gob.ar/CAP/AR.php
//   Es un RSS 2.0 (el navegador lo muestra como página por una hoja XSL).
//   Cada <item> enlaza a un archivo CAP 1.2 (.xml) con la alerta completa.
//   Hay dos tipos de archivo:
//     · feeds/CAP/xml_generados/...    → alertas (amarilla/naranja/roja). <areaDesc> viene VACÍO:
//                                        la zona afectada solo está como <polygon> de coordenadas.
//                                        Trae <onset> (inicio) y <expires> (fin). No trae <effective>.
//     · feeds/CAP/avisocortoplazo/...  → avisos a muy corto plazo (1-3 h). Traen <areaDesc>
//                                        ("CATAMARCA: VALLE VIEJO.") y el color en el <headline>
//                                        ("AVISO NARANJA POR ..."). No traen <onset>: rigen desde <sent>.
//   Los XML de alertas no tienen prefijo de namespace; los de avisos usan "cap:". Se leen ambos.
//
// Cada emisión del SMN (dos o más por día) publica ~200 archivos nuevos de una vez, uno por zona, con un
// grupo en el nombre ("CAP_20261130092907_Tormenta_Llanura_alertas_alertas_42.xml"). OJO: el grupo NO es
// geográfico ("Patagonia" trae zonas de Misiones). Con el tope de pedidos no entran todos en una consulta,
// así que primero se abren los grupos que alguna vez trajeron zonas cerca de Catamarca y al final los que
// nunca. Mientras falten archivos, las alertas de la emisión anterior se mantienen y se vuelve a consultar
// apenas se libera el cupo.
//
// Color: el SMN usa la severidad CAP → Moderate = amarilla, Severe = naranja, Extreme = roja.
// Felipe avisa de TODA alerta que toque Catamarca: con los límites de los departamentos (catamarca-geo.js)
// calcula qué departamentos cubre cada polígono, y aparte marca si incluye a Valle Viejo (sus puntos caen
// dentro del polígono o el texto de la zona lo nombra).
//
// Todas las fechas se muestran y comparan en hora argentina (America/Argentina/Buenos_Aires).
// ============================================================

const fs   = require("fs");
const path = require("path");

const FEED_URL    = "https://ssl.smn.gob.ar/CAP/AR.php";
// Feed propio de los avisos a muy corto plazo. AR.php a veces queda vacío o atrasado mientras este sí trae
// los avisos (comprobado el 07/12/2026: AR.php con 0 ítems y este con avisos para Catamarca). Se leen los dos.
const FEED_ACP_URL = "https://ssl.smn.gob.ar/feeds/CAP/avisocortoplazo/rss_acpCAP.xml";
const USER_AGENT  = "FelipeBot/1.0 (asistente municipal de Valle Viejo, Catamarca; consulta de alertas SMN)";
const TZ          = "America/Argentina/Buenos_Aires";
const INTERVALO_MS = Math.max(10, Number(process.env.SMN_INTERVALO_MIN) || 15) * 60 * 1000; // 10-15 min recomendado
// Límite del SMN: 180 pedidos cada 10 minutos. Felipe se pone un tope ESTRICTO de 90 (la mitad), contando
// TODOS los pedidos (lista, archivos y reintentos). El registro se guarda en disco, así que ni los reinicios
// seguidos pueden superarlo. Si el SMN igual avisa que llegamos al límite, se hace una pausa de 15 minutos.
const TOPE_PEDIDOS    = 90;
const VENTANA_MS      = 10 * 60 * 1000;
const PAUSA_LIMITE_MS = 15 * 60 * 1000;
// Los avisos a corto plazo dicen la provincia en el feed: solo se abren los de esta provincia
const PROVINCIA = process.env.SMN_PROVINCIA || "CATAMARCA";
const TIMEOUT_MS  = 20000;
const MAX_FALLOS  = 3;   // un archivo que falla 3 veces (no existe, viene roto) deja de contarse como pendiente
const MARGEN_REGION = 1; // grados (~110 km) alrededor de Catamarca para considerar "cercano" un grupo de archivos
// Un departamento cuenta como alcanzado si el polígono cubre al menos esta parte de su superficie. Los polígonos
// del SMN tienen ~2 km de resolución y las zonas vecinas (Tucumán, Santiago...) rozan el borde de Catamarca en
// un 0-2 %: eso no es una alerta para el departamento.
const COBERTURA_MIN = 0.05;
const NOMBRE_ZONA = process.env.SMN_NOMBRE_ZONA || "Valle Viejo";
const NOMBRE_PROVINCIA = process.env.SMN_NOMBRE_PROVINCIA || "Catamarca";
// Texto a buscar en <areaDesc> (avisos de corto plazo), sin tildes y en mayúsculas
const ZONA_TEXTO  = (process.env.SMN_ZONA_TEXTO || "VALLE VIEJO").split(";").map((s) => normalizar(s)).filter(Boolean);

// Puntos que representan al municipio (lat,lon). Configurables con SMN_PUNTOS="lat,lon;lat,lon".
// Por defecto: San Isidro (cabecera de Valle Viejo) y una cruz de ~5 km alrededor.
const PUNTOS = (() => {
  if (process.env.SMN_PUNTOS) {
    const p = process.env.SMN_PUNTOS.split(";").map((s) => s.split(",").map(Number)).filter((x) => x.length === 2 && x.every(Number.isFinite));
    if (p.length) return p;
  }
  const [lat, lon] = [-28.468, -65.722];
  const d = 0.05;
  return [[lat, lon], [lat + d, lon], [lat - d, lon], [lat, lon + d], [lat, lon - d]];
})();

// Departamentos de Catamarca: polígono + una grilla de puntos adentro (cada ~2 km) para medir qué parte
// de cada uno cubre una alerta. Se calcula una sola vez al arrancar (~23.000 puntos, unos milisegundos).
const DEPARTAMENTOS = require("./catamarca-geo").map((d) => {
  const lats = d.poligono.map((p) => p[0]), lons = d.poligono.map((p) => p[1]);
  const caja = { latMin: Math.min(...lats), latMax: Math.max(...lats), lonMin: Math.min(...lons), lonMax: Math.max(...lons) };
  const puntos = [];
  for (let la = caja.latMin; la <= caja.latMax; la += 0.02)
    for (let lo = caja.lonMin; lo <= caja.lonMax; lo += 0.02) if (puntoEnPoligono([la, lo], d.poligono)) puntos.push([la, lo]);
  return { nombre: d.nombre, poligono: d.poligono, caja, puntos };
});
const CAJA_PROVINCIA = {
  latMin: Math.min(...DEPARTAMENTOS.map((d) => d.caja.latMin)), latMax: Math.max(...DEPARTAMENTOS.map((d) => d.caja.latMax)),
  lonMin: Math.min(...DEPARTAMENTOS.map((d) => d.caja.lonMin)), lonMax: Math.max(...DEPARTAMENTOS.map((d) => d.caja.lonMax)),
};

const DATA_DIR = process.env.DB_PATH ? path.dirname(process.env.DB_PATH) : path.join(__dirname, "data");
const AVISADAS_FILE = path.join(DATA_DIR, "clima-avisadas.json");
const CACHE_FILE    = path.join(DATA_DIR, "clima-cache.json"); // archivos ya leídos + registro de pedidos
const MANUAL_FILE   = path.join(DATA_DIR, "clima-manual.json"); // alertas cargadas a mano + alertas del SMN ocultas

const COLORES = {
  amarilla: { orden: 1, nombre: "AMARILLA", emoji: "🟡", hex: "#f1c40f" },
  naranja:  { orden: 2, nombre: "NARANJA",  emoji: "🟠", hex: "#e67e22" },
  roja:     { orden: 3, nombre: "ROJA",     emoji: "🔴", hex: "#c0392b" },
};
const SEVERIDAD_A_COLOR = { Moderate: "amarilla", Severe: "naranja", Extreme: "roja" };

// ── Estado en memoria ─────────────────────────────────────────
const estado = {
  alertas: [],            // alertas que afectan a la zona y no vencieron (vigentes o próximas)
  ultimaConsulta: null,   // ms de la última consulta exitosa
  ultimoError: null,
  pendientes: 0,          // archivos del feed que todavía no se pudieron leer (por el tope de pedidos)
  consultando: false,
};
const cacheCap = new Map();          // url → alerta parseada (los archivos del SMN no cambian: cada emisión es un archivo nuevo)
const fallidos = new Map();          // url → cantidad de intentos fallidos
let regiones = {};                   // "Tormenta_Llanura" → true si alguno de sus polígonos pasó cerca del municipio
const avisadosVecinos = new Map();   // jid → { claves, cuando } para no repetir el aviso en la misma conversación

// ── Utilidades de texto ───────────────────────────────────────
function normalizar(s) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/\s+/g, " ").trim();
}

function decodificarEntidades(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    // Letras con tilde y eñe con nombre (las usan las páginas web del SMN): &aacute; → á, &Ntilde; → Ñ
    .replace(/&([aeiouAEIOU])acute;/g, (_, v) => v.normalize("NFD") + "́").normalize("NFC")
    .replace(/&ntilde;/g, "ñ").replace(/&Ntilde;/g, "Ñ").replace(/&uuml;/g, "ü").replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .trim();
}

// Devuelve el contenido de todas las etiquetas <tag> (con o sin prefijo de namespace)
function etiquetas(xml, tag) {
  const re = new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, "g");
  const out = [];
  let m;
  while ((m = re.exec(xml))) out.push(m[1]);
  return out;
}
const etiqueta = (xml, tag) => { const v = etiquetas(xml, tag)[0]; return v === undefined ? "" : decodificarEntidades(v); };

// ── Parseo ────────────────────────────────────────────────────
function parsearFeed(xml) {
  return etiquetas(xml, "item").map((it) => ({
    titulo: etiqueta(it, "title"),
    url: etiqueta(it, "link"),
    descripcion: etiqueta(it, "description"),
  })).filter((i) => /^https:\/\/ssl\.smn\.gob\.ar\/.+\.xml$/i.test(i.url));
}

function parsearPoligono(txt) {
  return decodificarEntidades(txt).split(/\s+/).map((par) => par.split(",").map(Number))
    .filter((p) => p.length === 2 && p.every(Number.isFinite));
}

function parsearCap(xml, url, ahora = Date.now()) {
  const infos = etiquetas(xml, "info");
  const info = infos.find((i) => /es/i.test(etiqueta(i, "language") || "es")) || infos[0];
  if (!info) return null;

  const areas = etiquetas(info, "area").map((a) => ({
    desc: etiqueta(a, "areaDesc"),
    poligonos: etiquetas(a, "polygon").map(parsearPoligono).filter((p) => p.length >= 3),
  }));

  const headline = etiqueta(info, "headline");
  const severidad = etiqueta(info, "severity");
  // Si el titular dice el color explícitamente ("AVISO NARANJA ..."), manda eso; si no, la severidad CAP
  const colorTitular = (normalizar(headline).match(/\b(AMARILL|NARANJA|ROJ)/) || [])[1];
  const color = colorTitular
    ? { AMARILL: "amarilla", NARANJA: "naranja", ROJ: "roja" }[colorTitular]
    : SEVERIDAD_A_COLOR[severidad] || null;

  const sent = etiqueta(xml, "sent");
  const referencias = etiqueta(xml, "references").split(/\s+/).map((r) => r.split(",")[1]).filter(Boolean);

  // OJO: los avisos a corto plazo traen la hora UTC marcada como hora argentina ("00:50-03:00" para un aviso
  // emitido a las 21:50 de Argentina; comprobado el 07/12/2026 contra el pubDate del feed). Un aviso no puede
  // estar emitido en el futuro: si <sent> cae más de 30 min después de ahora, se corrigen las 3 horas.
  const esAcp = /avisocortoplazo/i.test(url);
  const emitidaCruda = Date.parse(sent) || null;
  const correccion = esAcp && emitidaCruda && emitidaCruda > ahora + 30 * 60 * 1000 ? -3 * 3600 * 1000 : 0;
  const corregir = (ms) => (ms ? ms + correccion : ms);

  return {
    url,
    identificador: etiqueta(xml, "identifier"),
    tipoMensaje: etiqueta(xml, "msgType"),     // Alert | Update | Cancel
    estadoCap: etiqueta(xml, "status"),        // Actual | Exercise | Test ...
    referencias,
    esAvisoCortoPlazo: esAcp,
    horaCorregida: Boolean(correccion),
    evento: etiqueta(info, "event"),
    titular: headline,
    descripcion: etiqueta(info, "description"),
    instruccion: etiqueta(info, "instruction"),
    severidad,
    color,
    emitida: corregir(emitidaCruda),
    inicio: corregir(Date.parse(etiqueta(info, "onset")) || Date.parse(etiqueta(info, "effective")) || emitidaCruda),
    fin: corregir(Date.parse(etiqueta(info, "expires")) || null),
    areas,
  };
}

// ── Geometría: punto en polígono (ray casting). Polígonos CAP: "lat,lon lat,lon ..." ──
function puntoEnPoligono([lat, lon], poli) {
  let dentro = false;
  for (let i = 0, j = poli.length - 1; i < poli.length; j = i++) {
    const [yi, xi] = poli[i], [yj, xj] = poli[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) dentro = !dentro;
  }
  return dentro;
}

function afectaZona(alerta) {
  return alerta.areas.some((a) => {
    const desc = normalizar(a.desc);
    if (desc && ZONA_TEXTO.some((z) => desc.includes(z))) return true;
    return a.poligonos.some((poli) => PUNTOS.some((p) => puntoEnPoligono(p, poli)));
  });
}

const cajaDe = (poli) => {
  const lats = poli.map((p) => p[0]), lons = poli.map((p) => p[1]);
  return { latMin: Math.min(...lats), latMax: Math.max(...lats), lonMin: Math.min(...lons), lonMax: Math.max(...lons) };
};
const cajasSeTocan = (a, b, margen = 0) =>
  a.latMin <= b.latMax + margen && a.latMax >= b.latMin - margen && a.lonMin <= b.lonMax + margen && a.lonMax >= b.lonMin - margen;

// Departamentos de Catamarca que alcanza una alerta: por polígono (parte cubierta ≥ COBERTURA_MIN) y, en los
// avisos a corto plazo, por el texto de la zona ("CATAMARCA: Capital - Valle Viejo."). Se memoriza por archivo.
const memoDeptos = new Map();
function departamentosDe(alerta) {
  if (memoDeptos.has(alerta.url)) return memoDeptos.get(alerta.url);
  const nombres = new Set();
  const polis = alerta.areas.flatMap((a) => a.poligonos).map((p) => ({ p, caja: cajaDe(p) }))
    .filter((x) => cajasSeTocan(x.caja, CAJA_PROVINCIA));
  for (const d of DEPARTAMENTOS) {
    const cerca = polis.filter((x) => cajasSeTocan(x.caja, d.caja));
    if (!cerca.length || !d.puntos.length) continue;
    const dentro = d.puntos.filter((pt) => cerca.some((x) => puntoEnPoligono(pt, x.p))).length;
    if (dentro / d.puntos.length >= COBERTURA_MIN) nombres.add(d.nombre);
  }
  for (const a of alerta.areas) for (const n of departamentosDelTexto(a.desc)) nombres.add(n);
  // En el orden de la lista de departamentos (alfabético)
  const lista = DEPARTAMENTOS.map((d) => d.nombre).filter((n) => nombres.has(n));
  memoDeptos.set(alerta.url, lista);
  return lista;
}

// "MENDOZA: Gral Alvear - La Paz.CATAMARCA: Capital - Valle Viejo." → ["Capital", "Valle Viejo"]
// (solo el tramo de la provincia: "La Paz" y "Santa Rosa" existen también en Mendoza)
function departamentosDelTexto(desc) {
  const txt = normalizar(desc);
  const prov = normalizar(PROVINCIA);
  const i = txt.indexOf(prov + ":");
  if (i < 0) return [];
  const tramo = txt.slice(i + prov.length + 1).split(/\.(?=\s*[A-Z ]+:)|\.\s*$/)[0];
  const sinPuntos = (s) => s.replace(/[.]/g, "").replace(/\s+/g, " ").trim();
  const partes = tramo.split(/\s+-\s+|,/).map(sinPuntos).filter(Boolean);
  return DEPARTAMENTOS.map((d) => d.nombre).filter((n) => {
    const nn = sinPuntos(normalizar(n));
    // acepta abreviaturas del SMN como "FRAY M ESQUIU" o "ANTOFAGASTA DE LA S": misma primera palabra y
    // la última empieza igual ("SANTA R" es Santa Rosa, no Santa María)
    const [n1, nUlt] = [nn.split(" ")[0], nn.split(" ").pop()];
    return partes.some((p) => p === nn || (p.split(" ")[0] === n1 && nUlt.startsWith(p.split(" ").pop())));
  });
}

// Grupo de un archivo de alertas: "CAP_20261130092907_Tormenta_Llanura_alertas_alertas_42.xml" → "Tormenta_Llanura"
function regionDe(url) {
  const m = String(url).match(/\/CAP_\d+_(.+?)_alertas/i);
  return m ? m[1] : null;
}

// ¿Algún polígono de la alerta pasa cerca de Catamarca? (para ordenar las descargas)
function cercaDeLaZona(alerta) {
  return alerta.areas.some((a) => a.poligonos.some((poli) => cajasSeTocan(cajaDe(poli), CAJA_PROVINCIA, MARGEN_REGION)));
}

// Orden de descarga: avisos a corto plazo → regiones cercanas → regiones sin datos → regiones lejanas
function prioridad(url) {
  if (/avisocortoplazo/i.test(url)) return 0;
  const r = regionDe(url);
  if (!r || !(r in regiones)) return 2;
  return regiones[r] ? 1 : 3;
}

// Al terminar de leer una emisión completa, se anota qué regiones pasaron cerca. Una región que estuvo
// cerca alguna vez queda como cercana (un día puede no tener alertas por acá y al siguiente sí).
function aprenderRegiones(caps) {
  const vistas = {};
  for (const c of caps) {
    const r = regionDe(c.url);
    if (r) vistas[r] = vistas[r] || cercaDeLaZona(c);
  }
  for (const [r, cerca] of Object.entries(vistas)) regiones[r] = Boolean(regiones[r] || cerca);
}

// ── Fechas en hora argentina ──────────────────────────────────
const fmtPartes = new Intl.DateTimeFormat("es-AR", {
  timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
function partesAR(ms) {
  const p = Object.fromEntries(fmtPartes.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { dia: `${p.year}-${p.month}-${p.day}`, dd: p.day, mm: p.month, hh: p.hour, min: p.minute, ss: p.second };
}
// Diferencia en días calendario (hora argentina) entre dos instantes
function difDias(ms, refMs) {
  const a = Date.parse(partesAR(ms).dia + "T00:00:00Z"), b = Date.parse(partesAR(refMs).dia + "T00:00:00Z");
  return Math.round((a - b) / 86400000);
}
// "hoy a las 15:00", "mañana a las 06:00", "el 19/11 a las 09:00". Redondea xx:59:59 a la hora siguiente.
function fmtMomento(ms, ahora, redondearFin = false) {
  let medianoche = false;
  if (redondearFin) {
    const p = partesAR(ms);
    if (p.min === "59" && p.ss === "59") {
      if (p.hh === "23") medianoche = true; // 23:59:59 → "24:00" del mismo día, no "00:00" del siguiente
      else ms += 1000;
    }
  }
  const p = partesAR(ms);
  const hora = medianoche ? "24:00" : `${p.hh}:${p.min}`;
  const d = difDias(ms, ahora);
  if (d === 0) return { dia: "hoy", hora };
  if (d === 1) return { dia: "mañana", hora };
  if (d === -1) return { dia: "ayer", hora };
  return { dia: `el ${p.dd}/${p.mm}`, hora };
}
function fmtVigencia(a, ahora = Date.now()) {
  const ini = fmtMomento(a.inicio, ahora);
  const fin = fmtMomento(a.fin, ahora, true);
  const finTxt = fin.dia === ini.dia ? `hasta las ${fin.hora}` : `hasta ${fin.dia} a las ${fin.hora}`;
  return `${ini.dia} desde las ${ini.hora} ${finTxt} (hora de Argentina)`;
}
function fmtEmision(ms) {
  const p = partesAR(ms);
  return `${p.dd}/${p.mm} a las ${p.hh}:${p.min}`;
}

// ── Descarga con timeout y reintentos con backoff ─────────────
// OJO: el SMN limita a 180 pedidos cada 10 minutos para los XML. Al pasarse responde 200 con el texto
// "Demasiadas solicitudes...", por eso se valida el contenido y nunca se guarda una respuesta inválida.
class LimiteSMN extends Error {}
class SinCupo extends Error {}

// Registro de pedidos de los últimos 10 minutos (persistido en disco junto con la caché)
let pedidos = [];
let pausaHasta = 0;
function cupoDisponible(ahora = Date.now()) {
  pedidos = pedidos.filter((t) => ahora - t < VENTANA_MS);
  if (ahora < pausaHasta) return 0;
  return Math.max(0, TOPE_PEDIDOS - pedidos.length);
}

async function descargar(url, intentos = 3, esperado = /<(?:[\w-]+:)?alert[\s>]/) {
  let ultimoError;
  for (let i = 0; i < intentos; i++) {
    // Cada intento (incluidos los reintentos) consume cupo; sin cupo no se pide nada
    if (!cupoDisponible()) throw new SinCupo("tope de 90 pedidos cada 10 min alcanzado; se sigue en la próxima consulta");
    pedidos.push(Date.now());
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, "Accept": "application/xml, text/xml;q=0.9, */*;q=0.5" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 429) throw new LimiteSMN("límite de pedidos del SMN (HTTP 429)");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const txt = await res.text();
      if (/demasiadas solicitudes/i.test(txt)) throw new LimiteSMN("límite de pedidos del SMN (180 cada 10 min)");
      if (!esperado.test(txt)) {
        // A veces el SMN devuelve una página web (título "RSS CAP SMN") en vez del feed. Se muestra el título y el
        // texto visible de la página, no el código HTML, para que se entienda en el panel.
        if (/<!doctype html|<html[\s>]/i.test(txt)) {
          const titulo = decodificarEntidades((txt.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "").replace(/\s+/g, " ").trim();
          const visible = decodificarEntidades(txt
            .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
            .replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 120);
          const detalle = [titulo, visible].filter(Boolean).join(": ");
          const e = new Error(`el SMN devolvió una página web en lugar de los datos${detalle ? ` («${detalle}»)` : ""}`);
          e.html = txt;
          throw e;
        }
        const muestra = txt.replace(/\s+/g, " ").trim().slice(0, 100);
        throw new Error(`respuesta inesperada (no es CAP/RSS; HTTP ${res.status}, ${txt.length} bytes): ${muestra ? `"${muestra}"` : "vacía"}`);
      }
      return txt;
    } catch (e) {
      ultimoError = e;
      if (e instanceof LimiteSMN) { pausaHasta = Date.now() + PAUSA_LIMITE_MS; break; } // reintentar solo empeora el límite
      if (i < intentos - 1) await new Promise((r) => setTimeout(r, 2000 * 2 ** i)); // 2s, 4s
    }
  }
  throw ultimoError;
}

// Descarga solo los CAP nuevos (cada emisión es un archivo nuevo, los ya leídos quedan en caché),
// de a uno con una pausa y respetando el tope de pedidos, empezando por los que pueden afectar al municipio.
// Lo que no entra se baja en la próxima consulta. Devuelve cuántos archivos quedan sin leer.
const faltaLeer = (u) => !cacheCap.has(u) && (fallidos.get(u) || 0) < MAX_FALLOS;
async function obtenerCaps(urls, logger) {
  const nuevas = urls.filter(faltaLeer)
    .map((u, i) => ({ u, i, p: prioridad(u) }))
    .sort((a, b) => a.p - b.p || a.i - b.i)
    .map((x) => x.u);
  for (const u of nuevas) {
    if (!cupoDisponible()) break;
    try {
      const cap = parsearCap(await descargar(u, 2), u);
      if (!cap) throw new Error("el archivo no trae <info>");
      cacheCap.set(u, cap);
      // "Cercana" se puede anotar enseguida; "lejana" recién con la emisión completa (aprenderRegiones)
      const r = regionDe(u);
      if (r && cercaDeLaZona(cap)) regiones[r] = true;
    } catch (e) {
      if (logger) logger.warn(`[Clima] No se pudo leer ${u}: ${e.message}`);
      if (e instanceof LimiteSMN || e instanceof SinCupo) break; // cortar el ciclo; se sigue en la próxima consulta
      fallidos.set(u, (fallidos.get(u) || 0) + 1);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  const pendientes = urls.filter(faltaLeer).length;
  // Recién con la emisión nueva completa se olvidan los archivos que ya no están en el feed. Mientras tanto
  // se conservan: si no, una alerta vigente desaparecería hasta terminar de leer los archivos que la reemplazan.
  if (!pendientes) {
    const vigentesFeed = new Set(urls);
    for (const u of cacheCap.keys()) if (!vigentesFeed.has(u)) cacheCap.delete(u);
    for (const u of fallidos.keys()) if (!vigentesFeed.has(u)) fallidos.delete(u);
    for (const u of memoDeptos.keys()) if (!vigentesFeed.has(u)) memoDeptos.delete(u);
    aprenderRegiones([...cacheCap.values()]);
  }
  return pendientes;
}

// Clave estable de una alerta para no repetir avisos (misma alerta reemitida = misma clave). Si después pasa a
// incluir a Valle Viejo, cambia la clave y se vuelve a avisar.
const claveBase = (a) => `${normalizar(a.evento)}|${a.color}|${a.inicio}|${a.fin}`;
const claveAlerta = (a) => `${claveBase(a)}${a.incluyeLocal ? "|local" : ""}`;

// Filtra, junta y ordena. El SMN manda un archivo por zona: varias zonas con el mismo fenómeno, color y horario
// se juntan en una sola alerta con la unión de sus departamentos. Exportada para poder probarla con datos de ejemplo.
function seleccionarAlertas(caps, ahora = Date.now()) {
  const validas = caps.filter((a) => a && a.estadoCap === "Actual" && a.tipoMensaje !== "Cancel");
  // Una actualización reemplaza a las alertas que referencia; una cancelación anula las suyas
  const reemplazadas = new Set(caps.filter(Boolean).flatMap((a) => a.referencias));
  const grupos = new Map();
  for (const a of validas) {
    if (reemplazadas.has(a.identificador)) continue;
    if (!a.color || !a.fin || !a.inicio) continue;
    if (a.fin <= ahora) continue;                          // vencida
    const deptos = departamentosDe(a);
    const local = afectaZona(a) || deptos.includes(NOMBRE_ZONA);
    if (!deptos.length && !local) continue;                // no toca Catamarca
    const clave = claveBase(a);
    const g = grupos.get(clave) || { base: a, departamentos: new Set(), incluyeLocal: false };
    deptos.forEach((d) => g.departamentos.add(d));
    if (local) { g.incluyeLocal = true; g.departamentos.add(NOMBRE_ZONA); }
    if ((a.emitida || 0) > (g.base.emitida || 0)) g.base = a;   // los textos, de la emisión más nueva
    grupos.set(clave, g);
  }
  const orden = DEPARTAMENTOS.map((d) => d.nombre);
  const armadas = [...grupos.values()].map((g) => {
    const departamentos = [...g.departamentos].sort((x, y) => (orden.indexOf(x) + 1 || 99) - (orden.indexOf(y) + 1 || 99));
    const a = { ...g.base, departamentos, incluyeLocal: g.incluyeLocal, vigenteAhora: g.base.inicio <= ahora };
    return { ...a, clave: claveAlerta(a) };
  });
  // Repetidas: mismo fenómeno, color, departamentos y horario redondeado al minuto (una reemisión puede traer
  // "14:59:59" en vez de "15:00:00"). Se muestran como la misma alerta, así que queda solo la emitida más reciente.
  const minuto = (ms) => Math.round(ms / 60000);
  const unicas = new Map();
  for (const a of armadas) {
    const k = [normalizar(a.evento), a.color, a.departamentos.join(","), a.incluyeLocal, minuto(a.inicio), minuto(a.fin)].join("|");
    const previa = unicas.get(k);
    if (!previa || (a.emitida || 0) > (previa.emitida || 0)) unicas.set(k, a);
  }
  return [...unicas.values()]
    // Primero las que incluyen a Valle Viejo, después las vigentes, las más graves y las más próximas
    .sort((x, y) => (y.incluyeLocal - x.incluyeLocal) || (y.vigenteAhora - x.vigenteAhora)
      || (COLORES[y.color].orden - COLORES[x.color].orden) || (x.inicio - y.inicio));
}

// "Capital, Valle Viejo y Ambato" · "toda la provincia" · "9 departamentos"
function textoZonas(a) {
  const d = a.departamentos || [];
  if (d.length >= DEPARTAMENTOS.length) return "toda la provincia";
  if (d.length > 6) return `${d.length} de los ${DEPARTAMENTOS.length} departamentos`;
  return d.length > 1 ? `${d.slice(0, -1).join(", ")} y ${d[d.length - 1]}` : d[0] || NOMBRE_PROVINCIA;
}
const textoLocal = (a) => (a.incluyeLocal ? `incluye ${NOMBRE_ZONA}` : `no incluye ${NOMBRE_ZONA}`);

// ── Textos ────────────────────────────────────────────────────
function nombreEvento(a) {
  // Los avisos de corto plazo traen el evento en mayúsculas ("TORMENTAS FUERTES")
  const e = a.evento || "fenómenos meteorológicos";
  return e === e.toUpperCase() ? e.charAt(0) + e.slice(1).toLowerCase() : e;
}

function consejo(a) {
  const e = normalizar(a.evento + " " + a.titular);
  if (/TORMENT|LLUVI|GRANIZ/.test(e)) return "Evitá salir si no es necesario, no saques la basura, alejate de ventanas y no cruces calles ni badenes inundados.";
  if (/ZONDA|VIENTO/.test(e))         return "Evitá salir, asegurá objetos sueltos, no te refugies bajo árboles o carteles y no hagas fuego.";
  if (/CALOR|TEMPERATURA/.test(e))    return "Hidratate seguido, evitá el sol entre las 10 y las 17 y cuidá a niños y personas mayores.";
  if (/NIEVE|NEVAD|FRIO|HELAD/.test(e)) return "Abrigate, ventilá los ambientes calefaccionados y evitá viajar si no es necesario.";
  if (/NIEBLA|HUMO|POLVO/.test(e))    return "Si manejás, bajá la velocidad, encendé las luces bajas y guardá distancia.";
  return "Seguí las indicaciones de Defensa Civil y evitá salir si no es necesario.";
}

function lineaResumen(a, ahora = Date.now()) {
  const c = COLORES[a.color];
  return `Alerta ${c.nombre} por ${nombreEvento(a).toLowerCase()} en ${textoZonas(a)} (${textoLocal(a)}), ${fmtVigencia(a, ahora)}. Fuente: SMN, emitida el ${fmtEmision(a.emitida)}`;
}

// La única alerta que se le avisa al vecino: la emitida más recientemente entre las que incluyen a Valle Viejo;
// si ninguna lo incluye, la más reciente de la provincia. En un empate de emisión manda el orden del panel.
function alertaParaVecino(alertas) {
  const locales = alertas.filter((a) => a.incluyeLocal);
  const candidatas = locales.length ? locales : alertas;
  return candidatas.reduce((m, a) => ((a.emitida || 0) > (m.emitida || 0) ? a : m), candidatas[0]) || null;
}

// Mensaje corto para el vecino, con una sola alerta. Devuelve null si no hay nada que avisar.
function textoParaVecino(alertas, ahora = Date.now()) {
  const a = alertaParaVecino(alertas);
  if (!a) return null;
  const c = COLORES[a.color];
  // Solo se nombran las zonas (sin aclarar si incluye o no a Valle Viejo)
  const zonas = capitalizar(textoZonas(a));
  // Las cargadas a mano pueden traer un texto propio (lo que dice el SMN en la web, indicaciones de Defensa Civil...)
  const extra = a.manual && a.descripcion ? `\n${a.descripcion}` : "";
  const linea = `${c.emoji} *Alerta ${c.nombre.toLowerCase()} por ${nombreEvento(a).toLowerCase()}*\n📍 ${zonas}\n${capitalizar(fmtVigencia(a, ahora))}.${extra}`;
  const c0 = consejo(a);
  const cuidado = a.incluyeLocal ? c0 : `Si vas a estar en esa zona: ${c0.charAt(0).toLowerCase()}${c0.slice(1)}`;
  const f = fuenteDe(a);
  return `⚠️ *Alerta ${f.del} en ${NOMBRE_PROVINCIA}*\n\n${linea}\n\n🛡️ ${cuidado}\n\n_Fuente: ${f.corto}, ${a.manual ? "informada" : "emitida"} el ${fmtEmision(a.emitida)}._ Emergencias: *103* (Defensa Civil) · *911*.`;
}

// Quién emite la alerta. Las del feed son siempre del SMN; las cargadas a mano dicen de dónde salen.
const FUENTES = {
  smn:           { del: "del Servicio Meteorológico Nacional", corto: "SMN" },
  defensa_civil: { del: "de Defensa Civil", corto: "Defensa Civil" },
  municipio:     { del: `del Municipio de ${process.env.SMN_NOMBRE_ZONA || "Valle Viejo"}`, corto: `Municipio de ${process.env.SMN_NOMBRE_ZONA || "Valle Viejo"}` },
};
const fuenteDe = (a) => FUENTES[a.manual ? a.fuente : "smn"] || FUENTES.smn;
const capitalizar = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// ── Aviso por correo (una sola vez por alerta, persiste entre reinicios) ──
function leerAvisadas() {
  try { return new Set(JSON.parse(fs.readFileSync(AVISADAS_FILE, "utf8"))); } catch { return new Set(); }
}
function guardarAvisadas(set) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(AVISADAS_FILE, JSON.stringify([...set].slice(-300)));
  } catch { /* si no se puede guardar, en el peor caso se repite un correo tras reiniciar */ }
}
const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

async function avisarPorCorreo(nuevas, notificarAlerta, logger) {
  const ahora = Date.now();
  const peor = nuevas.reduce((m, a) => (COLORES[a.color].orden > COLORES[m.color].orden ? a : m));
  const hayLocal = nuevas.some((a) => a.incluyeLocal);
  const asunto = `${COLORES[peor.color].emoji} Alerta ${COLORES[peor.color].nombre} del SMN en ${NOMBRE_PROVINCIA} — ${nombreEvento(peor)}` +
    ` (${hayLocal ? `incluye ${NOMBRE_ZONA}` : `no incluye ${NOMBRE_ZONA}`})`;
  const texto = nuevas.map((a) => `${lineaResumen(a, ahora)}.\nDepartamentos: ${(a.departamentos || []).join(", ")}.\n${a.descripcion}\nMás info: ${a.url}`).join("\n\n");
  const html = `<h2 style="margin:0 0 12px">Felipe detectó una alerta meteorológica en ${escHtml(NOMBRE_PROVINCIA)}</h2>` +
    nuevas.map((a) => {
      const c = COLORES[a.color];
      const fg = a.color === "amarilla" ? "#000" : "#fff";
      return `<div style="border-left:8px solid ${c.hex};padding:12px 16px;margin:12px 0;background:#fafafa">
        <div style="display:inline-block;background:${c.hex};color:${fg};font-weight:700;padding:4px 10px;border-radius:4px">ALERTA ${c.nombre}</div>
        <h3 style="margin:8px 0 4px">${escHtml(nombreEvento(a))}</h3>
        <p style="margin:4px 0"><b>Zona:</b> ${escHtml(capitalizar(textoZonas(a)))} — <b>${escHtml(textoLocal(a))}</b></p>
        <p style="margin:4px 0;color:#555">Departamentos: ${escHtml((a.departamentos || []).join(", "))}</p>
        <p style="margin:4px 0"><b>Vigencia:</b> ${escHtml(capitalizar(fmtVigencia(a, ahora)))}</p>
        <p style="margin:4px 0">${escHtml(a.descripcion)}</p>
        <p style="margin:4px 0;color:#555">Fuente: SMN, emitida el ${escHtml(fmtEmision(a.emitida))} · <a href="${escHtml(a.url)}">Ver XML CAP</a></p>
      </div>`;
    }).join("") +
    `<p style="color:#555">Felipe ya les avisa a los vecinos que le escriben. Más información: <a href="https://www.smn.gob.ar/alertas">smn.gob.ar/alertas</a></p>`;
  return notificarAlerta(`clima_${nuevas.map((a) => a.clave).join("+")}`, texto, logger, { asunto, html });
}

// ── Persistencia: caché de archivos leídos y registro de pedidos ──
function cargarPersistencia() {
  try {
    const d = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
    pedidos = Array.isArray(d.pedidos) ? d.pedidos.filter(Number.isFinite) : [];
    pausaHasta = Number(d.pausaHasta) || 0;
    for (const [u, cap] of d.caps || []) if (cap && cap.url === u) cacheCap.set(u, cap);
    if (d.regiones && typeof d.regiones === "object") regiones = { ...d.regiones };
    // Con los archivos guardados ya se sabe qué regiones pasan cerca, aunque la caché sea de antes de este cambio
    for (const c of cacheCap.values()) { const r = regionDe(c.url); if (r && cercaDeLaZona(c)) regiones[r] = true; }
  } catch { /* primera vez o archivo dañado: se arranca de cero */ }
}
function guardarPersistencia() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify({ pedidos, pausaHasta, regiones, caps: [...cacheCap.entries()] }));
  } catch { /* si no se puede guardar, solo se pierde la caché */ }
}

// ── Ciclo de consulta ─────────────────────────────────────────
async function actualizar(logger, notificarAlerta) {
  if (estado.consultando) return;
  estado.consultando = true;
  try {
    if (!cupoDisponible()) {
      if (logger) logger.info("[Clima] En pausa para no exceder el límite del SMN; se consulta en el próximo ciclo.");
      return;
    }
    // Se leen los dos feeds. Si uno falla, se sigue con el otro y se conservan los archivos ya leídos del que
    // falló (si no, sus alertas desaparecerían hasta la próxima consulta). Si fallan los dos, es un error.
    const esAcp = (u) => /avisocortoplazo/i.test(u);
    // Si el SMN manda una página web en vez del RSS pero la página enlaza archivos de alertas, se usan esos enlaces
    const leerFeed = (url) => descargar(url, 3, /<rss[\s>]/).then(parsearFeed).catch((e) => {
      const enlaces = e.html ? [...new Set(e.html.match(/https:\/\/ssl\.smn\.gob\.ar\/[^"'<>\s]+\.xml/gi) || [])] : [];
      if (!enlaces.length) throw e;
      return enlaces.map((u) => ({ titulo: "", url: u, descripcion: "" }));
    });
    const [general, acp] = await Promise.allSettled([leerFeed(FEED_URL), leerFeed(FEED_ACP_URL)]);
    if (general.status === "rejected" && acp.status === "rejected") throw general.reason;
    const fallos = [];
    if (general.status === "rejected") fallos.push(`feed general (${general.reason.message})`);
    if (acp.status === "rejected") fallos.push(`feed de avisos a corto plazo (${acp.reason.message})`);
    // Ítems del feed que falló: los archivos que ya estaban leídos (los avisos de la provincia los reconoce por la URL)
    const conservar = (deAcp) => [...cacheCap.keys()].filter((u) => esAcp(u) === deAcp).map((u) => ({ url: u, descripcion: "" }));
    const porUrl = new Map();
    for (const i of [
      ...(general.status === "fulfilled" ? general.value : conservar(false)),
      ...(acp.status === "fulfilled" ? acp.value : conservar(true)),
    ]) {
      const previo = porUrl.get(i.url);
      if (!previo || (!previo.descripcion && i.descripcion)) porUrl.set(i.url, i);
    }
    const items = [...porUrl.values()];
    estado.feeds = {
      general: general.status === "fulfilled" ? general.value.length : null,
      cortoPlazo: acp.status === "fulfilled" ? acp.value.length : null,
    };
    // Avisos a corto plazo: solo los de la provincia (la lista ya lo dice) y primero, porque duran 1-3 h.
    // Alertas comunes: todas (no dicen la zona hasta abrir el archivo).
    const prov = normalizar(PROVINCIA);
    const esAviso = (i) => /avisocortoplazo/i.test(i.url);
    const avisos  = items.filter((i) => esAviso(i) && (!i.descripcion || normalizar(i.descripcion).includes(prov)));
    const alertas = items.filter((i) => !esAviso(i));
    const urls = [...new Set([...avisos, ...alertas].map((i) => i.url))];
    const pendientes = await obtenerCaps(urls, logger);
    const ahora = Date.now();
    estado.alertas = seleccionarAlertas([...cacheCap.values()], ahora);
    estado.ultimaConsulta = ahora;
    estado.pendientes = pendientes;
    estado.ultimoError = fallos.length
      ? `No se pudo leer el ${fallos.join(" ni el ")}. Felipe sigue con el otro feed y lo vuelve a intentar en cada consulta.`
      : null;
    if (fallos.length && logger) logger.warn(`[Clima] ${estado.ultimoError}`);
    if (pendientes) programarContinuacion(logger, notificarAlerta);

    if (notificarAlerta) {
      const avisadas = leerAvisadas();
      const nuevas = estado.alertas.filter((a) => !avisadas.has(a.clave));
      if (nuevas.length) {
        const enviado = await avisarPorCorreo(nuevas, notificarAlerta, logger);
        if (enviado !== false) { nuevas.forEach((a) => avisadas.add(a.clave)); guardarAvisadas(avisadas); }
      }
    }
    if (logger) {
      const resumen = estado.alertas.map((a) => `${COLORES[a.color].nombre} ${a.evento} ${fmtMomento(a.inicio, ahora).dia} ${fmtMomento(a.inicio, ahora).hora}`
        + ` en ${textoZonas(a)}${a.incluyeLocal ? ` [incluye ${NOMBRE_ZONA}]` : ""}`).join("; ");
      const falta = pendientes ? ` Faltan leer ${pendientes} de ${urls.length} archivos (tope de pedidos); se sigue a las ${horaCorta(estado.continuarA)}.` : "";
      logger.info(`[Clima] Feeds SMN leídos (general: ${estado.feeds.general ?? "falló"}, corto plazo: ${estado.feeds.cortoPlazo ?? "falló"} ítems). ${NOMBRE_PROVINCIA}: ${resumen || (pendientes ? "sin alertas por ahora" : "sin alertas")}.${falta}`);
    }
  } catch (e) {
    estado.ultimoError = e.message;
    if (logger) logger.warn(`[Clima] No se pudo consultar el SMN: ${e.message}`);
  } finally {
    guardarPersistencia();
    estado.consultando = false;
  }
}

// Si quedaron archivos sin leer, se sigue apenas se libera todo el cupo (10 min después del último pedido),
// sin esperar a la consulta normal. Así una emisión completa se lee en ~10-20 min y no en 45.
let continuacion = null;
function programarContinuacion(logger, notificarAlerta) {
  if (continuacion) return;
  const cuando = Math.max(pausaHasta, (pedidos[pedidos.length - 1] || Date.now()) + VENTANA_MS) + 5000;
  estado.continuarA = cuando;
  continuacion = setTimeout(() => { continuacion = null; actualizar(logger, notificarAlerta); }, Math.max(1000, cuando - Date.now()));
  continuacion.unref?.();
}
const horaCorta = (ms) => { const p = partesAR(ms); return `${p.hh}:${p.min}`; };

let intervalo = null;
function iniciarClima(logger, notificarAlerta) {
  if (intervalo || process.env.SMN_DESACTIVADO === "1") return;
  ultimoLogger = logger; ultimoNotificar = notificarAlerta;
  cargarPersistencia();
  actualizar(logger, notificarAlerta);
  intervalo = setInterval(() => actualizar(logger, notificarAlerta), INTERVALO_MS);
  intervalo.unref?.();
}

// ── Alertas cargadas a mano y alertas del SMN ocultas (desde el panel, sección Clima) ──
// Sirven para cuando el SMN muestra una alerta en su web y todavía no la publica en el feed, o para
// sacar una alerta del feed que no corresponde. Se guardan en disco: sobreviven a los reinicios.
const MAX_DURACION_MANUAL = 7 * 24 * 3600 * 1000;
let manual = null; // { alertas: [...], ocultas: { clave: { cuando, texto } } }
function leerManual() {
  if (manual) return manual;
  manual = { alertas: [], ocultas: {} };
  try {
    const d = JSON.parse(fs.readFileSync(MANUAL_FILE, "utf8"));
    if (Array.isArray(d.alertas)) manual.alertas = d.alertas.filter((a) => a && a.id && COLORES[a.color]);
    if (d.ocultas && typeof d.ocultas === "object") manual.ocultas = { ...d.ocultas };
  } catch { /* primera vez o archivo dañado: sin alertas manuales */ }
  return manual;
}
function guardarManual() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = MANUAL_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(manual));
  fs.renameSync(tmp, MANUAL_FILE);
}
// Limpia lo vencido: alertas manuales terminadas y ocultas de alertas que ya no están en el feed hace 2 días
function limpiarManual(ahora = Date.now()) {
  const m = leerManual();
  const antes = JSON.stringify(m);
  m.alertas = m.alertas.filter((a) => a.fin > ahora);
  const enFeed = new Set(estado.alertas.map((a) => a.clave));
  for (const [k, v] of Object.entries(m.ocultas)) if (!enFeed.has(k) && ahora - (v.cuando || 0) > 2 * 86400000) delete m.ocultas[k];
  if (JSON.stringify(m) !== antes) { try { guardarManual(); } catch { /* se reintenta la próxima vez */ } }
  return m;
}

class DatoInvalido extends Error {}
function crearAlertaManual(datos, ahora = Date.now()) {
  const d = datos || {};
  const color = String(d.color || "");
  if (!COLORES[color]) throw new DatoInvalido("Elegí el nivel de la alerta (amarilla, naranja o roja).");
  const evento = String(d.evento || "").replace(/\s+/g, " ").trim();
  if (evento.length < 3 || evento.length > 60) throw new DatoInvalido("Escribí el fenómeno (por ejemplo «Tormentas»), de 3 a 60 letras.");
  const descripcion = String(d.descripcion || "").trim().slice(0, 600);
  const fuente = FUENTES[d.fuente] ? d.fuente : "smn";
  const inicio = Number(d.inicio), fin = Number(d.fin);
  if (!Number.isFinite(inicio) || !Number.isFinite(fin)) throw new DatoInvalido("Completá desde cuándo y hasta cuándo rige.");
  if (fin <= inicio) throw new DatoInvalido("El fin tiene que ser después del inicio.");
  if (fin <= ahora) throw new DatoInvalido("La alerta ya terminó: revisá la fecha y hora de fin.");
  if (fin - inicio > MAX_DURACION_MANUAL) throw new DatoInvalido("Una alerta no puede durar más de 7 días.");
  const validos = DEPARTAMENTOS.map((x) => x.nombre);
  const departamentos = validos.filter((n) => Array.isArray(d.departamentos) && d.departamentos.includes(n));
  if (!departamentos.length) throw new DatoInvalido("Marcá al menos un departamento.");
  const m = leerManual();
  const a = {
    id: `m${ahora.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    manual: true, fuente, color, evento, titular: "", descripcion, inicio, fin, emitida: ahora,
    departamentos, incluyeLocal: departamentos.includes(NOMBRE_ZONA), url: "",
  };
  m.alertas.push(a);
  guardarManual();
  return a;
}
function borrarAlertaManual(id) {
  const m = leerManual();
  const n = m.alertas.length;
  m.alertas = m.alertas.filter((a) => a.id !== id);
  if (m.alertas.length === n) return false;
  guardarManual();
  return true;
}
function ocultarAlerta(clave, ocultar = true) {
  const m = leerManual();
  if (ocultar) {
    const a = estado.alertas.find((x) => x.clave === clave);
    if (!a) return false;
    m.ocultas[clave] = { cuando: Date.now(), texto: `${COLORES[a.color].nombre} · ${nombreEvento(a)}` };
  } else {
    if (!m.ocultas[clave]) return false;
    delete m.ocultas[clave];
  }
  guardarManual();
  return true;
}

// Alertas vigentes o próximas: las del SMN que no se ocultaron más las cargadas a mano
// (recalcula vencimientos con la hora actual, sin esperar al próximo ciclo)
function alertasActuales(ahora = Date.now(), { incluirOcultas = false } = {}) {
  const m = limpiarManual(ahora);
  const smn = estado.alertas.filter((a) => a.fin > ahora && (incluirOcultas || !m.ocultas[a.clave]));
  const manuales = m.alertas.map((a) => ({ ...a, clave: `manual|${a.id}` }));
  return [...manuales, ...smn].map((a) => ({ ...a, vigenteAhora: a.inicio <= ahora }))
    .sort((x, y) => (y.incluyeLocal - x.incluyeLocal) || (y.vigenteAhora - x.vigenteAhora)
      || (COLORES[y.color].orden - COLORES[x.color].orden) || (x.inicio - y.inicio));
}

// Texto para mandarle al vecino al iniciar la conversación, una sola vez cada 30 min por alerta avisada
function mensajeParaVecino(jid, ahora = Date.now()) {
  const actuales = alertasActuales(ahora);
  const texto = textoParaVecino(actuales, ahora);
  if (!texto) return null;
  const claves = alertaParaVecino(actuales).clave;
  const previo = avisadosVecinos.get(jid);
  if (previo && previo.claves === claves && ahora - previo.cuando < 30 * 60 * 1000) return null;
  avisadosVecinos.set(jid, { claves, cuando: ahora });
  if (avisadosVecinos.size > 5000) avisadosVecinos.delete(avisadosVecinos.keys().next().value);
  return texto;
}

// Datos para el panel administrativo
function resumenPanel(ahora = Date.now()) {
  const m = leerManual();
  const paraPanel = (a) => ({
      clave: a.clave,
      id: a.manual ? a.id : null,
      manual: Boolean(a.manual),
      oculta: Boolean(!a.manual && m.ocultas[a.clave]),
      fuente: fuenteDe(a).corto,
      color: a.color,
      colorNombre: COLORES[a.color].nombre,
      evento: nombreEvento(a),
      zonas: capitalizar(textoZonas(a)),
      departamentos: a.departamentos || [],
      incluyeLocal: Boolean(a.incluyeLocal),
      titular: a.titular,
      descripcion: a.descripcion,
      vigenteAhora: a.vigenteAhora,
      vigencia: capitalizar(fmtVigencia(a, ahora)),
      emitida: fmtEmision(a.emitida),
      url: a.url,
  });
  const todas = alertasActuales(ahora, { incluirOcultas: true });
  return {
    zona: NOMBRE_ZONA,
    provincia: NOMBRE_PROVINCIA,
    desactivado: process.env.SMN_DESACTIVADO === "1",
    ultimaConsulta: estado.ultimaConsulta,
    error: estado.ultimoError,
    pendientes: estado.pendientes,
    feeds: estado.feeds || null,
    departamentos: DEPARTAMENTOS.map((d) => d.nombre),
    // Las que ve el vecino (oficiales no ocultas + manuales) y, aparte, las oficiales que se ocultaron
    alertas: todas.filter((a) => a.manual || !m.ocultas[a.clave]).map(paraPanel),
    ocultas: todas.filter((a) => !a.manual && m.ocultas[a.clave]).map(paraPanel),
  };
}

// Consulta manual desde el panel ("Actualizar ahora"), respetando el tope de pedidos del SMN
let ultimoLogger = null, ultimoNotificar = null;
async function actualizarAhora() {
  if (process.env.SMN_DESACTIVADO === "1") return;
  await actualizar(ultimoLogger, ultimoNotificar);
}

module.exports = {
  iniciarClima, mensajeParaVecino, resumenPanel, textoParaVecino: (ahora = Date.now()) => textoParaVecino(alertasActuales(ahora), ahora),
  crearAlertaManual, borrarAlertaManual, ocultarAlerta, actualizarAhora, DatoInvalido, COLORES, FUENTES,
  // para pruebas
  _test: { parsearFeed, parsearCap, seleccionarAlertas, textoParaVecino, lineaResumen, fmtVigencia, puntoEnPoligono, afectaZona, actualizar, estado, PUNTOS, cupoDisponible, cargarPersistencia, _pedidos: () => pedidos,
    regionDe, cercaDeLaZona, prioridad, obtenerCaps, cacheCap, _regiones: () => regiones, departamentosDe, departamentosDelTexto, DEPARTAMENTOS },
};
