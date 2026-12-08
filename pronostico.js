// ============================================================
// PRONÓSTICO DEL TIEMPO (Open-Meteo)
// ------------------------------------------------------------
// Fuente: https://open-meteo.com — gratis, sin clave, datos bajo licencia CC BY 4.0 (hay que citar la fuente).
// Es un pronóstico de modelos numéricos para un punto (la cabecera de Valle Viejo), NO una alerta oficial:
// las alertas son del SMN (clima.js). Felipe lo usa para contestar "¿cómo va a estar el clima?" y el panel
// lo muestra en el Resumen y en la sección Clima.
//
// Se consulta una vez por hora y se guarda en disco, así que un reinicio no deja a Felipe sin pronóstico.
// Si Open-Meteo no responde, se sigue usando el último pronóstico hasta que tenga más de 6 horas.
// ============================================================

const fs   = require("fs");
const path = require("path");

const TZ = "America/Argentina/Buenos_Aires";
const NOMBRE_ZONA = process.env.SMN_NOMBRE_ZONA || "Valle Viejo";
const [LAT, LON] = (process.env.PRONOSTICO_PUNTO || "-28.468,-65.722").split(",").map(Number);
const INTERVALO_MS = 60 * 60 * 1000;
const VIEJO_MS     = 6 * 60 * 60 * 1000;   // pasado este tiempo, el pronóstico guardado ya no se muestra
const TIMEOUT_MS   = 20000;
const USER_AGENT   = "FelipeBot/1.0 (asistente municipal de Valle Viejo, Catamarca; pronostico)";

const URL_API = "https://api.open-meteo.com/v1/forecast?" + new URLSearchParams({
  latitude: String(LAT),
  longitude: String(LON),
  current: "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day",
  daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_gusts_10m_max,uv_index_max",
  forecast_days: "3",
  timezone: TZ,
}).toString();

const DATA_DIR = process.env.DB_PATH ? path.dirname(process.env.DB_PATH) : path.join(__dirname, "data");
const ARCHIVO  = path.join(DATA_DIR, "clima-pronostico.json");

const estado = { datos: null, consultado: null, error: null, consultando: false };

// ── Códigos de tiempo de la OMM (los que usa Open-Meteo) ─────
function descripcion(codigo, esDeDia = true) {
  const c = Number(codigo);
  if (c === 0) return esDeDia ? ["☀️", "Despejado"] : ["🌙", "Despejado"];
  if (c === 1) return esDeDia ? ["🌤️", "Mayormente despejado"] : ["🌙", "Mayormente despejado"];
  if (c === 2) return ["⛅", "Parcialmente nublado"];
  if (c === 3) return ["☁️", "Nublado"];
  if (c === 45 || c === 48) return ["🌫️", "Niebla"];
  if (c >= 51 && c <= 55) return ["🌦️", "Lloviznas"];
  if (c === 56 || c === 57) return ["🌧️", "Llovizna helada"];
  if (c === 61) return ["🌧️", "Lluvias débiles"];
  if (c === 63) return ["🌧️", "Lluvias"];
  if (c === 65) return ["🌧️", "Lluvias fuertes"];
  if (c === 66 || c === 67) return ["🌧️", "Lluvia helada"];
  if (c >= 71 && c <= 77) return ["❄️", "Nevadas"];
  if (c >= 80 && c <= 82) return ["🌦️", "Chaparrones"];
  if (c === 85 || c === 86) return ["❄️", "Chaparrones de nieve"];
  if (c === 95) return ["⛈️", "Tormentas"];
  if (c === 96 || c === 99) return ["⛈️", "Tormentas con granizo"];
  return ["🌡️", "Sin dato"];
}
const esTormenta = (c) => Number(c) >= 95;

// ── Lectura y validación de la respuesta ─────────────────────
function parsear(json) {
  const d = json && json.daily, a = json && json.current;
  if (!d || !Array.isArray(d.time) || !d.time.length) throw new Error("respuesta sin pronóstico diario");
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const dias = d.time.map((fecha, i) => ({
    fecha,                                            // "2026-12-07" (hora argentina)
    codigo: num(d.weather_code?.[i]),
    max: num(d.temperature_2m_max?.[i]),
    min: num(d.temperature_2m_min?.[i]),
    probLluvia: num(d.precipitation_probability_max?.[i]),
    lluviaMm: num(d.precipitation_sum?.[i]),
    rafagas: num(d.wind_gusts_10m_max?.[i]),
    uv: num(d.uv_index_max?.[i]),
  }));
  const actual = a ? {
    hora: a.time || null,
    temp: num(a.temperature_2m),
    sensacion: num(a.apparent_temperature),
    humedad: num(a.relative_humidity_2m),
    viento: num(a.wind_speed_10m),
    codigo: num(a.weather_code),
    deDia: a.is_day !== 0,
  } : null;
  return { dias, actual };
}

async function actualizar(logger) {
  if (estado.consultando) return;
  estado.consultando = true;
  try {
    const res = await fetch(URL_API, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const datos = parsear(await res.json());
    estado.datos = datos;
    estado.consultado = Date.now();
    estado.error = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(ARCHIVO, JSON.stringify({ datos, consultado: estado.consultado }));
    } catch { /* si no se puede guardar, solo se pierde tras un reinicio */ }
  } catch (e) {
    estado.error = e.message;
    if (logger) logger.warn(`[Pronóstico] No se pudo consultar Open-Meteo: ${e.message}`);
  } finally {
    estado.consultando = false;
  }
}

function cargarGuardado() {
  try {
    const d = JSON.parse(fs.readFileSync(ARCHIVO, "utf8"));
    if (d && d.datos && Array.isArray(d.datos.dias) && Number.isFinite(d.consultado)) {
      estado.datos = d.datos;
      estado.consultado = d.consultado;
    }
  } catch { /* primera vez */ }
}

let intervalo = null;
function iniciarPronostico(logger) {
  if (intervalo || process.env.PRONOSTICO_DESACTIVADO === "1") return;
  cargarGuardado();
  actualizar(logger);
  intervalo = setInterval(() => actualizar(logger), INTERVALO_MS);
  intervalo.unref?.();
}

// ── Fechas ────────────────────────────────────────────────────
const diaAR = (ms = Date.now()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const horaAR = (ms) => new Date(ms).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: TZ });
function nombreDia(fecha, hoy) {
  // fecha "2026-12-07" → "Hoy lunes 7", "Mañana martes 8", "Miércoles 9"
  const f = new Date(fecha + "T12:00:00-03:00");
  const semana = f.toLocaleDateString("es-AR", { weekday: "long", timeZone: TZ });
  const num = Number(fecha.slice(8, 10));
  const dif = Math.round((Date.parse(fecha + "T00:00:00Z") - Date.parse(hoy + "T00:00:00Z")) / 86400000);
  if (dif === 0) return `Hoy ${semana} ${num}`;
  if (dif === 1) return `Mañana ${semana} ${num}`;
  return `${semana.charAt(0).toUpperCase()}${semana.slice(1)} ${num}`;
}
const grados = (v) => (v === null ? "–" : `${Math.round(v)}°`);

// Días desde hoy (descarta los que ya pasaron si el pronóstico guardado es de ayer)
function diasVigentes(ahora = Date.now()) {
  if (!estado.datos || !estado.consultado || ahora - estado.consultado > VIEJO_MS) return [];
  const hoy = diaAR(ahora);
  return estado.datos.dias.filter((d) => d.fecha >= hoy);
}

// Un consejo corto según lo que viene (el más importante, solo uno)
function consejoDelDia(dias) {
  if (dias.some((d) => esTormenta(d.codigo) && (d.probLluvia ?? 0) >= 50)) return "⚠️ Se esperan tormentas: si podés, no saques la basura ese día y evitá cruzar badenes con agua.";
  if (dias.some((d) => (d.rafagas ?? 0) >= 60)) return "💨 Se esperan ráfagas fuertes: asegurá objetos sueltos y no hagas fuego.";
  if (dias.some((d) => (d.max ?? 0) >= 36)) return "🥵 Mucho calor: hidratate seguido y evitá el sol entre las 10 y las 17.";
  if (dias.some((d) => (d.min ?? 99) <= 2)) return "🥶 Mañanas muy frías: abrigate y ventilá los ambientes calefaccionados.";
  return "";
}

// ── Texto para el vecino ──────────────────────────────────────
function textoParaVecino(ahora = Date.now()) {
  const dias = diasVigentes(ahora).slice(0, 3);
  if (!dias.length) return null;
  const hoy = diaAR(ahora);
  const lineas = [`🌤️ *El tiempo en ${NOMBRE_ZONA}*`];
  const a = estado.datos.actual;
  // "Ahora" solo si el dato es de las últimas 2 horas
  if (a && a.temp !== null && ahora - estado.consultado < 2 * 3600 * 1000) {
    const [em, txt] = descripcion(a.codigo, a.deDia);
    const sens = a.sensacion !== null && Math.abs(a.sensacion - a.temp) >= 2 ? ` (sensación de ${grados(a.sensacion)})` : "";
    lineas.push(`\n*Ahora:* ${em} ${grados(a.temp)}${sens}, ${txt.toLowerCase()}.`);
  }
  for (const d of dias) {
    const [em, txt] = descripcion(d.codigo);
    const partes = [`🌡️ ${grados(d.min)} a ${grados(d.max)}`];
    if (d.probLluvia !== null) partes.push(`💧 ${d.probLluvia} % de lluvia${(d.lluviaMm ?? 0) >= 1 ? ` (${Math.round(d.lluviaMm)} mm)` : ""}`);
    if ((d.rafagas ?? 0) >= 40) partes.push(`💨 ráfagas de ${Math.round(d.rafagas)} km/h`);
    lineas.push(`\n*${nombreDia(d.fecha, hoy)}:* ${em} ${txt}\n${partes.join(" · ")}`);
  }
  const consejo = consejoDelDia(dias);
  if (consejo) lineas.push(`\n${consejo}`);
  lineas.push(`\n_Pronóstico de Open-Meteo, actualizado a las ${horaAR(estado.consultado)}. Las alertas oficiales son del SMN: smn.gob.ar_`);
  return lineas.join("\n");
}

// ── Datos para el panel ───────────────────────────────────────
function resumenPanel(ahora = Date.now()) {
  const hoy = diaAR(ahora);
  const dias = diasVigentes(ahora).slice(0, 3);
  const a = estado.datos?.actual;
  return {
    consultado: estado.consultado,
    error: estado.error,
    viejo: Boolean(estado.consultado && ahora - estado.consultado > VIEJO_MS),
    actual: a && dias.length && ahora - estado.consultado < 2 * 3600 * 1000 ? {
      temp: a.temp, sensacion: a.sensacion, humedad: a.humedad, viento: a.viento,
      emoji: descripcion(a.codigo, a.deDia)[0], texto: descripcion(a.codigo, a.deDia)[1],
    } : null,
    dias: dias.map((d) => ({
      fecha: d.fecha, nombre: nombreDia(d.fecha, hoy),
      emoji: descripcion(d.codigo)[0], texto: descripcion(d.codigo)[1],
      max: d.max, min: d.min, probLluvia: d.probLluvia, lluviaMm: d.lluviaMm, rafagas: d.rafagas, uv: d.uv,
    })),
  };
}

module.exports = { iniciarPronostico, textoParaVecino, resumenPanel, actualizar, _test: { parsear, descripcion, nombreDia, estado } };
