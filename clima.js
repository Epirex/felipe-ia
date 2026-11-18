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
// Color: el SMN usa la severidad CAP → Moderate = amarilla, Severe = naranja, Extreme = roja.
// Para decidir si afecta al municipio se prueba si alguno de los puntos de Valle Viejo
// cae dentro del polígono (o si el texto de la zona nombra a Valle Viejo).
//
// Todas las fechas se muestran y comparan en hora argentina (America/Argentina/Buenos_Aires).
// ============================================================

const fs   = require("fs");
const path = require("path");

const FEED_URL    = "https://ssl.smn.gob.ar/CAP/AR.php";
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
const NOMBRE_ZONA = process.env.SMN_NOMBRE_ZONA || "Valle Viejo";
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

const DATA_DIR = process.env.DB_PATH ? path.dirname(process.env.DB_PATH) : path.join(__dirname, "data");
const AVISADAS_FILE = path.join(DATA_DIR, "clima-avisadas.json");
const CACHE_FILE    = path.join(DATA_DIR, "clima-cache.json"); // archivos ya leídos + registro de pedidos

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
  consultando: false,
};
const cacheCap = new Map();          // url → alerta parseada (los archivos del SMN no cambian: cada emisión es un archivo nuevo)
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

function parsearCap(xml, url) {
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

  return {
    url,
    identificador: etiqueta(xml, "identifier"),
    tipoMensaje: etiqueta(xml, "msgType"),     // Alert | Update | Cancel
    estadoCap: etiqueta(xml, "status"),        // Actual | Exercise | Test ...
    referencias,
    esAvisoCortoPlazo: /avisocortoplazo/i.test(url),
    evento: etiqueta(info, "event"),
    titular: headline,
    descripcion: etiqueta(info, "description"),
    instruccion: etiqueta(info, "instruction"),
    severidad,
    color,
    emitida: Date.parse(sent) || null,
    inicio: Date.parse(etiqueta(info, "onset")) || Date.parse(etiqueta(info, "effective")) || Date.parse(sent) || null,
    fin: Date.parse(etiqueta(info, "expires")) || null,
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
      if (!esperado.test(txt)) throw new Error("respuesta inesperada (no es CAP/RSS)");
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
// de a uno con una pausa y respetando el tope de pedidos. Lo que no entra se baja en la próxima consulta.
async function obtenerCaps(urls, logger) {
  const nuevas = urls.filter((u) => !cacheCap.has(u));
  for (const u of nuevas) {
    if (!cupoDisponible()) break;
    try {
      const cap = parsearCap(await descargar(u, 2), u);
      if (cap) cacheCap.set(u, cap);
    } catch (e) {
      if (logger) logger.warn(`[Clima] No se pudo leer ${u}: ${e.message}`);
      if (e instanceof LimiteSMN || e instanceof SinCupo) break; // cortar el ciclo; se sigue en la próxima consulta
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  // Olvidar los archivos que ya no están en el feed
  const vigentesFeed = new Set(urls);
  for (const u of cacheCap.keys()) if (!vigentesFeed.has(u)) cacheCap.delete(u);
}

// Clave estable de una alerta para no repetir avisos (misma alerta reemitida = misma clave)
const claveAlerta = (a) => `${normalizar(a.evento)}|${a.color}|${a.inicio}|${a.fin}`;

// Filtra, deduplica y ordena. Exportada para poder probarla con datos de ejemplo.
function seleccionarAlertas(caps, ahora = Date.now()) {
  const validas = caps.filter((a) => a && a.estadoCap === "Actual" && a.tipoMensaje !== "Cancel");
  // Una actualización reemplaza a las alertas que referencia; una cancelación anula las suyas
  const reemplazadas = new Set(caps.filter(Boolean).flatMap((a) => a.referencias));
  const resultado = new Map();
  for (const a of validas) {
    if (reemplazadas.has(a.identificador)) continue;
    if (!a.color || !a.fin || !a.inicio) continue;
    if (a.fin <= ahora) continue;                          // vencida
    if (!afectaZona(a)) continue;
    const clave = claveAlerta(a);
    const previa = resultado.get(clave);
    if (!previa || (a.emitida || 0) > (previa.emitida || 0)) resultado.set(clave, a);
  }
  return [...resultado.values()]
    .map((a) => ({ ...a, clave: claveAlerta(a), vigenteAhora: a.inicio <= ahora }))
    .sort((x, y) => (y.vigenteAhora - x.vigenteAhora) || (COLORES[y.color].orden - COLORES[x.color].orden) || (x.inicio - y.inicio));
}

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
  return `Alerta ${c.nombre} por ${nombreEvento(a).toLowerCase()}, ${fmtVigencia(a, ahora)}. Fuente: SMN, emitida el ${fmtEmision(a.emitida)}`;
}

// Mensaje corto para el vecino. Devuelve null si no hay nada que avisar.
function textoParaVecino(alertas, ahora = Date.now()) {
  // Solo las vigentes y las que arrancan dentro de las próximas 24 h
  const relevantes = alertas.filter((a) => a.vigenteAhora || a.inicio - ahora < 24 * 3600 * 1000).slice(0, 3);
  if (!relevantes.length) return null;
  const peor = relevantes.reduce((m, a) => (COLORES[a.color].orden > COLORES[m.color].orden ? a : m));
  const lineas = relevantes.map((a) => {
    const c = COLORES[a.color];
    return `${c.emoji} *Alerta ${c.nombre.toLowerCase()} por ${nombreEvento(a).toLowerCase()}*\n${capitalizar(fmtVigencia(a, ahora))}.`;
  });
  return `⚠️ *Aviso del Servicio Meteorológico Nacional para ${NOMBRE_ZONA}*\n\n${lineas.join("\n\n")}\n\n🛡️ ${consejo(peor)}\n\n_Fuente: SMN, emitida el ${fmtEmision(peor.emitida)}._ Emergencias: *103* (Defensa Civil) · *911*.`;
}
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
  const asunto = `${COLORES[peor.color].emoji} Alerta ${COLORES[peor.color].nombre} del SMN para ${NOMBRE_ZONA} — ${nombreEvento(peor)}`;
  const texto = nuevas.map((a) => `${lineaResumen(a, ahora)}.\n${a.descripcion}\nMás info: ${a.url}`).join("\n\n");
  const html = `<h2 style="margin:0 0 12px">Felipe detectó una alerta meteorológica para ${escHtml(NOMBRE_ZONA)}</h2>` +
    nuevas.map((a) => {
      const c = COLORES[a.color];
      const fg = a.color === "amarilla" ? "#000" : "#fff";
      return `<div style="border-left:8px solid ${c.hex};padding:12px 16px;margin:12px 0;background:#fafafa">
        <div style="display:inline-block;background:${c.hex};color:${fg};font-weight:700;padding:4px 10px;border-radius:4px">ALERTA ${c.nombre}</div>
        <h3 style="margin:8px 0 4px">${escHtml(nombreEvento(a))}</h3>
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
  } catch { /* primera vez o archivo dañado: se arranca de cero */ }
}
function guardarPersistencia() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify({ pedidos, pausaHasta, caps: [...cacheCap.entries()] }));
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
    const items = parsearFeed(await descargar(FEED_URL, 3, /<rss[\s>]/));
    // Avisos a corto plazo: solo los de la provincia (la lista ya lo dice) y primero, porque duran 1-3 h.
    // Alertas comunes: todas (no dicen la zona hasta abrir el archivo).
    const prov = normalizar(PROVINCIA);
    const esAviso = (i) => /avisocortoplazo/i.test(i.url);
    const avisos  = items.filter((i) => esAviso(i) && (!i.descripcion || normalizar(i.descripcion).includes(prov)));
    const alertas = items.filter((i) => !esAviso(i));
    const urls = [...new Set([...avisos, ...alertas].map((i) => i.url))];
    await obtenerCaps(urls, logger);
    const pendientes = urls.filter((u) => !cacheCap.has(u)).length;
    if (pendientes) estado.ultimoError = `Faltan leer ${pendientes} avisos del SMN; se completan en la próxima consulta.`;
    const ahora = Date.now();
    estado.alertas = seleccionarAlertas([...cacheCap.values()], ahora);
    estado.ultimaConsulta = ahora;
    if (!pendientes) estado.ultimoError = null;

    if (notificarAlerta) {
      const avisadas = leerAvisadas();
      const nuevas = estado.alertas.filter((a) => !avisadas.has(a.clave));
      if (nuevas.length) {
        const enviado = await avisarPorCorreo(nuevas, notificarAlerta, logger);
        if (enviado !== false) { nuevas.forEach((a) => avisadas.add(a.clave)); guardarAvisadas(avisadas); }
      }
    }
    if (logger) {
      const resumen = estado.alertas.map((a) => `${COLORES[a.color].nombre} ${a.evento}${a.vigenteAhora ? "" : " (próxima)"}`).join(", ");
      logger.info(`[Clima] Feed SMN leído (${items.length} avisos en el país). ${NOMBRE_ZONA}: ${resumen || "sin alertas"}.`);
    }
  } catch (e) {
    estado.ultimoError = e.message;
    if (logger) logger.warn(`[Clima] No se pudo consultar el SMN: ${e.message}`);
  } finally {
    guardarPersistencia();
    estado.consultando = false;
  }
}

let intervalo = null;
function iniciarClima(logger, notificarAlerta) {
  if (intervalo || process.env.SMN_DESACTIVADO === "1") return;
  cargarPersistencia();
  actualizar(logger, notificarAlerta);
  intervalo = setInterval(() => actualizar(logger, notificarAlerta), INTERVALO_MS);
  intervalo.unref?.();
}

// Alertas vigentes o próximas (recalcula vencimientos con la hora actual, sin esperar al próximo ciclo)
function alertasActuales(ahora = Date.now()) {
  return estado.alertas.filter((a) => a.fin > ahora).map((a) => ({ ...a, vigenteAhora: a.inicio <= ahora }));
}

// Texto para mandarle al vecino al iniciar la conversación, una sola vez cada 6 h por conjunto de alertas
function mensajeParaVecino(jid, ahora = Date.now()) {
  const texto = textoParaVecino(alertasActuales(ahora), ahora);
  if (!texto) return null;
  const claves = alertasActuales(ahora).map((a) => a.clave).join("+");
  const previo = avisadosVecinos.get(jid);
  if (previo && previo.claves === claves && ahora - previo.cuando < 6 * 3600 * 1000) return null;
  avisadosVecinos.set(jid, { claves, cuando: ahora });
  if (avisadosVecinos.size > 5000) avisadosVecinos.delete(avisadosVecinos.keys().next().value);
  return texto;
}

// Datos para el panel administrativo
function resumenPanel(ahora = Date.now()) {
  return {
    zona: NOMBRE_ZONA,
    ultimaConsulta: estado.ultimaConsulta,
    error: estado.ultimoError,
    alertas: alertasActuales(ahora).map((a) => ({
      color: a.color,
      colorNombre: COLORES[a.color].nombre,
      evento: nombreEvento(a),
      titular: a.titular,
      descripcion: a.descripcion,
      vigenteAhora: a.vigenteAhora,
      vigencia: capitalizar(fmtVigencia(a, ahora)),
      emitida: fmtEmision(a.emitida),
      url: a.url,
    })),
  };
}

module.exports = {
  iniciarClima, mensajeParaVecino, resumenPanel,
  // para pruebas
  _test: { parsearFeed, parsearCap, seleccionarAlertas, textoParaVecino, lineaResumen, fmtVigencia, puntoEnPoligono, afectaZona, actualizar, estado, PUNTOS, cupoDisponible, cargarPersistencia, _pedidos: () => pedidos },
};
