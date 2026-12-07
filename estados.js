// ============================================================
// ESTADOS — material del Instagram del municipio listo para los estados de WhatsApp
//
// Felipe NO publica nada en WhatsApp (cuidamos el número): solo baja las publicaciones
// del Instagram del municipio y las deja en el panel para compartirlas a mano desde el celular.
//
// 1. API oficial de Meta (Business Discovery): lista las publicaciones con sus imágenes,
//    carruseles, textos y los videos que Meta entrega.
// 2. yt-dlp: baja los reels que la API entrega sin video (los que tienen música con derechos).
// 3. ffmpeg: deja todos los videos en H.264 + AAC, el formato que WhatsApp acepta siempre.
//
// El token de Meta se carga desde el panel (sección Estados) y se guarda en la base.
// También se puede definir con la variable IG_ACCESS_TOKEN.
// ============================================================

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const os = require("os");
const { spawn, spawnSync } = require("child_process");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");
const {
  DB_DIR, getConfig, setConfig,
  guardarPublicacionEstado, publicacionesEstadoPendientes, marcarDescargaEstado,
  guardarArchivosEstado, borrarPublicacionesEstadoAntesDe,
} = require("./db");

const GRAPH = "https://graph.facebook.com/v27.0";
const CUENTA_DEFECTO = "valleviejociudad";
const DIAS = Math.max(1, Number(process.env.ESTADOS_DIAS) || 3);                  // cuántos días de publicaciones se guardan
const INTERVALO_MS = Math.max(15, Number(process.env.ESTADOS_INTERVALO_MIN) || 60) * 60 * 1000;
const MAX_INTENTOS = 3;
const MAX_BYTES = 400 * 1024 * 1024;                                                // tope por archivo descargado
const CARPETA = path.join(DB_DIR, "estados");
const CARPETA_BIN = path.join(DB_DIR, "bin");

let log = console;
const estado = {
  ultimaRevision: null,   // ms de la última consulta a Instagram que salió bien
  ultimoError: null,      // texto del último error (para mostrar en el panel)
  revisando: false,
  procesando: false,
  actual: null,           // publicación que se está descargando
};

// ── Configuración (token, cuenta propia, cuenta a seguir) ─────
function token() { return getConfig("ig_token") || process.env.IG_ACCESS_TOKEN || null; }
function idCuentaPropia() { return getConfig("ig_user_id") || process.env.IG_USER_ID || null; }
function cuentaObjetivo() { return (getConfig("ig_cuenta") || process.env.IG_CUENTA || CUENTA_DEFECTO).replace(/^@/, ""); }

class ErrorMeta extends Error {
  constructor(msg, codigo) { super(msg); this.codigo = codigo; }
}

async function graph(ruta, params, tk = token()) {
  const url = new URL(`${GRAPH}/${ruta}`);
  for (const [k, v] of Object.entries(params || {})) url.searchParams.set(k, v);
  // El token va en la cabecera, no en la dirección (así no queda en ningún registro)
  const r = await fetch(url, { headers: { Authorization: `Bearer ${tk}` }, signal: AbortSignal.timeout(30000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) {
    const e = d.error || {};
    if (e.code === 190) throw new ErrorMeta("El token de Meta venció o no es válido. Cargá uno nuevo en «Conexión con Instagram».", 190);
    if (e.code === 4 || e.code === 17 || e.code === 32 || e.code === 613) throw new ErrorMeta("Meta limitó las consultas por un rato. Se reintenta solo más tarde.", e.code);
    throw new ErrorMeta(e.message ? `Meta respondió: ${e.message}` : `Meta respondió con error ${r.status}`, e.code);
  }
  return d;
}

// Guarda un token nuevo: averigua a qué cuenta de Instagram pertenece y cuándo vence.
// Acepta token de página (no vence si se sacó de un token de usuario de larga duración) o de usuario.
async function configurarToken(tk, cuenta) {
  tk = String(tk || "").trim();
  if (!/^[A-Za-z0-9_-]{40,600}$/.test(tk)) throw new ErrorMeta("Eso no parece un token de Meta. Copialo de nuevo, completo.");

  let ig = null;
  const yo = await graph("me", { fields: "id,name,instagram_business_account{id,username}" }, tk).catch((e) => {
    if (e.codigo === 190) throw e;
    return null;
  });
  if (yo?.instagram_business_account) ig = yo.instagram_business_account;
  if (!ig) {
    // Token de usuario: se busca la página que tiene una cuenta de Instagram vinculada
    const paginas = await graph("me/accounts", { fields: "name,instagram_business_account{id,username}" }, tk);
    ig = (paginas.data || []).map((p) => p.instagram_business_account).find(Boolean) || null;
  }
  if (!ig) throw new ErrorMeta("Ese token no tiene acceso a ninguna cuenta de Instagram profesional vinculada a una página.");

  // Prueba real: que pueda leer la cuenta del municipio
  const objetivo = String(cuenta || cuentaObjetivo()).trim().replace(/^@/, "");
  if (!/^[A-Za-z0-9._]{1,30}$/.test(objetivo)) throw new ErrorMeta("El usuario de Instagram a seguir no es válido.");
  const prueba = await graph(ig.id, { fields: `business_discovery.username(${objetivo}){username,name}` }, tk);

  // Vencimiento (0 = nunca). Si Meta no deja consultarlo, queda sin dato.
  let vence = null;
  try {
    const dbg = await graph("debug_token", { input_token: tk }, tk);
    if (dbg?.data) vence = dbg.data.expires_at === 0 ? 0 : dbg.data.expires_at * 1000;
  } catch { /* opcional */ }

  setConfig("ig_token", tk);
  setConfig("ig_user_id", ig.id);
  setConfig("ig_usuario_propio", ig.username || "");
  setConfig("ig_cuenta", objetivo);
  setConfig("ig_token_vence", vence == null ? "" : String(vence));
  estado.ultimoError = null;
  log.info(`📸 Estados: conectado como @${ig.username} siguiendo a @${objetivo}.`);
  setTimeout(() => revisar().catch(() => {}), 500);
  return { usuarioPropio: ig.username, cuenta: prueba.business_discovery?.username || objetivo, nombre: prueba.business_discovery?.name || "", vence };
}

function resumen() {
  const vence = getConfig("ig_token_vence");
  return {
    configurado: Boolean(token() && idCuentaPropia()),
    cuenta: cuentaObjetivo(),
    usuarioPropio: getConfig("ig_usuario_propio") || null,
    tokenVence: vence === "" || vence == null ? null : Number(vence),
    ultimaRevision: estado.ultimaRevision,
    ultimoError: estado.ultimoError,
    revisando: estado.revisando,
    procesando: estado.procesando,
    actual: estado.actual,
    dias: DIAS,
  };
}

// ── Revisar Instagram y guardar las publicaciones nuevas ──────
function fuentesDe(m) {
  if (m.media_type === "CAROUSEL_ALBUM") {
    return (m.children?.data || []).map((c, i) => ({
      tipo: c.media_type === "VIDEO" ? "video" : "imagen", url: c.media_url || null, indice: i + 1,
    }));
  }
  return [{ tipo: m.media_type === "VIDEO" ? "video" : "imagen", url: m.media_url || null, indice: 1 }];
}

async function revisar() {
  if (estado.revisando) return { nuevas: 0, enCurso: true };
  if (!token() || !idCuentaPropia()) return { nuevas: 0, sinConfigurar: true };
  estado.revisando = true;
  try {
    const campos = "id,media_type,media_product_type,timestamp,permalink,media_url,caption,children{id,media_type,media_url}";
    const d = await graph(idCuentaPropia(), {
      fields: `business_discovery.username(${cuentaObjetivo()}){media.limit(30){${campos}}}`,
    });
    const desde = Date.now() - DIAS * 24 * 60 * 60 * 1000;
    let nuevas = 0;
    for (const m of d.business_discovery?.media?.data || []) {
      const fecha = new Date(m.timestamp);
      if (!(fecha.getTime() >= desde)) continue;
      const fuentes = fuentesDe(m);
      if (!fuentes.length) continue;
      if (guardarPublicacionEstado({
        id: String(m.id), tipo: m.media_type, producto: m.media_product_type, fecha: fecha.toISOString(),
        enlace: m.permalink, texto: m.caption || "", fuentes,
      })) nuevas++;
    }
    estado.ultimaRevision = Date.now();
    estado.ultimoError = null;
    if (nuevas) log.info(`📸 Estados: ${nuevas} publicación(es) nueva(s) en @${cuentaObjetivo()}.`);
    procesarPendientes();
    return { nuevas };
  } catch (err) {
    estado.ultimoError = err.message;
    log.warn(`📸 Estados: no se pudo revisar Instagram: ${err.message}`);
    throw err;
  } finally {
    estado.revisando = false;
  }
}

// ── Herramientas externas: ffmpeg (incluido) y yt-dlp ─────────
function rutaFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  return require("ffmpeg-static");
}

function correr(cmd, args, { timeoutMs = 10 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true });
    let salida = "";
    const guardar = (b) => { salida = (salida + b.toString()).slice(-20000); };
    p.stdout.on("data", guardar);
    p.stderr.on("data", guardar);
    const t = setTimeout(() => { p.kill("SIGKILL"); reject(new Error(`${path.basename(cmd)} tardó demasiado`)); }, timeoutMs);
    p.on("error", (e) => { clearTimeout(t); reject(e); });
    p.on("close", (code) => { clearTimeout(t); resolve({ code, salida }); });
  });
}

// yt-dlp: 1) YTDLP_PATH  2) el que esté instalado en el sistema  3) se baja la versión oficial
// de GitHub a data/bin (en Railway queda en el volumen) y se actualiza sola una vez por día.
let ytdlp = null;
let ytdlpActualizado = 0;
const NOMBRE_YTDLP = {
  win32: "yt-dlp.exe",
  darwin: "yt-dlp_macos",
  linux: process.arch === "arm64" ? "yt-dlp_linux_aarch64" : "yt-dlp_linux",
}[process.platform];

async function rutaYtdlp() {
  if (ytdlp && fs.existsSync(ytdlp)) return actualizarYtdlp(ytdlp);
  if (process.env.YTDLP_PATH) return (ytdlp = process.env.YTDLP_PATH);
  const sistema = spawnSync("yt-dlp", ["--version"], { windowsHide: true, timeout: 20000 });
  if (sistema.status === 0) return (ytdlp = "yt-dlp");
  if (!NOMBRE_YTDLP) throw new Error("yt-dlp no está disponible para este sistema");

  const destino = path.join(CARPETA_BIN, process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
  if (!fs.existsSync(destino)) {
    log.info("📸 Estados: descargando yt-dlp (versión oficial de GitHub)…");
    await fsp.mkdir(CARPETA_BIN, { recursive: true });
    await descargar(`https://github.com/yt-dlp/yt-dlp/releases/latest/download/${NOMBRE_YTDLP}`, destino + ".tmp", 5 * 60 * 1000);
    await fsp.chmod(destino + ".tmp", 0o755);
    await fsp.rename(destino + ".tmp", destino);
    ytdlpActualizado = Date.now();
  }
  ytdlp = destino;
  return actualizarYtdlp(destino);
}

async function actualizarYtdlp(ruta) {
  // Solo se actualiza el que bajó Felipe (el del sistema lo actualiza quien lo instaló)
  if (!ruta.startsWith(CARPETA_BIN) || Date.now() - ytdlpActualizado < 24 * 60 * 60 * 1000) return ruta;
  ytdlpActualizado = Date.now();
  const r = await correr(ruta, ["-U"], { timeoutMs: 3 * 60 * 1000 }).catch(() => null);
  if (r && /Updated yt-dlp/i.test(r.salida)) log.info("📸 Estados: yt-dlp actualizado.");
  return ruta;
}

async function descargar(url, destino, timeoutMs = 3 * 60 * 1000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
  if (!r.ok || !r.body) throw new Error(`descarga falló (${r.status})`);
  const largo = Number(r.headers.get("content-length") || 0);
  if (largo > MAX_BYTES) throw new Error("el archivo es demasiado grande");
  await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(destino));
}

// Baja con yt-dlp el video de una publicación (indice = posición dentro del carrusel)
async function bajarConYtdlp(enlace, indice, carpetaTmp, esCarrusel) {
  const exe = await rutaYtdlp();
  const args = [
    "--no-warnings", "--no-progress", "--no-part",
    "-f", "bv*+ba/b", "--merge-output-format", "mp4",
    "--ffmpeg-location", rutaFfmpeg(),
    "--max-filesize", String(MAX_BYTES),
    "-o", path.join(carpetaTmp, `yt-${indice}.%(ext)s`),
  ];
  if (esCarrusel) args.push("--playlist-items", String(indice)); else args.push("--no-playlist");
  args.push(enlace);
  const r = await correr(exe, args);
  const archivo = (await fsp.readdir(carpetaTmp)).find((f) => f.startsWith(`yt-${indice}.`));
  if (r.code !== 0 || !archivo) {
    const motivo = (r.salida.match(/ERROR: (.+)/) || [])[1] || "yt-dlp no pudo bajar el video";
    throw new Error(motivo.slice(0, 300));
  }
  return path.join(carpetaTmp, archivo);
}

// Lee códec y duración de un video con ffmpeg (sin ffprobe)
async function infoVideo(archivo) {
  const { salida } = await correr(rutaFfmpeg(), ["-hide_banner", "-i", archivo], { timeoutMs: 60000 });
  const dur = salida.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
  const vid = salida.match(/Stream #[^\n]*Video: (\w+)[^\n]*?, (\d{2,5})x(\d{2,5})/);
  const aud = salida.match(/Stream #[^\n]*Audio: (\w+)/);
  return {
    duracion: dur ? Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]) : null,
    codec: vid ? vid[1] : null, ancho: vid ? Number(vid[2]) : null,
    audio: aud ? aud[1] : null,
  };
}

// Deja el video en H.264 + AAC (lo que WhatsApp acepta siempre). Si ya viene así, solo lo reordena.
async function prepararVideo(origen, destino) {
  const info = await infoVideo(origen);
  const ff = rutaFfmpeg();
  const yaSirve = info.codec === "h264" && (!info.ancho || info.ancho <= 1080) && (!info.audio || info.audio === "aac");
  const args = yaSirve
    ? ["-y", "-v", "error", "-i", origen, "-c", "copy", "-movflags", "+faststart", destino]
    : ["-y", "-v", "error", "-i", origen,
       "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-vf", "scale='min(720,iw)':-2", "-pix_fmt", "yuv420p",
       "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", destino];
  const r = await correr(ff, args, { timeoutMs: 20 * 60 * 1000 });
  if (r.code !== 0 || !fs.existsSync(destino)) throw new Error("no se pudo convertir el video");
  return info.duracion;
}

async function miniatura(origen, destino, esVideo, duracion) {
  const args = ["-y", "-v", "error"];
  if (esVideo) args.push("-ss", duracion && duracion < 2 ? "0" : "1");
  args.push("-i", origen, "-frames:v", "1", "-vf", "scale='min(480,iw)':-2", "-q:v", "5", destino);
  const r = await correr(rutaFfmpeg(), args, { timeoutMs: 60000 });
  return r.code === 0 && fs.existsSync(destino);
}

// ── Descargar y preparar una publicación ──────────────────────
async function procesarPublicacion(p) {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "felipe-estado-"));
  const hechos = [];
  try {
    await fsp.mkdir(CARPETA, { recursive: true });
    const esCarrusel = p.tipo === "CAROUSEL_ALBUM";
    for (const f of p.fuentes) {
      const base = `${p.id}-${f.indice}`;
      if (f.tipo === "imagen") {
        if (!f.url) throw new Error("Instagram no entregó una de las imágenes");
        const final = path.join(CARPETA, `${base}.jpg`);
        await descargar(f.url, final);
        hechos.push(final);
        const mini = path.join(CARPETA, `${base}-mini.jpg`);
        const conMini = await miniatura(final, mini, false);
        if (conMini) hechos.push(mini);
        p._archivos = (p._archivos || []).concat({ tipo: "imagen", archivo: `${base}.jpg`, miniatura: conMini ? `${base}-mini.jpg` : null, tamano: (await fsp.stat(final)).size });
      } else {
        let origen;
        if (f.url) {
          origen = path.join(tmp, `${base}-orig.mp4`);
          await descargar(f.url, origen, 10 * 60 * 1000);
        } else {
          // La API no entrega el video (música con derechos): se baja por el enlace de la publicación
          if (!p.enlace) throw new Error("falta el enlace de la publicación");
          origen = await bajarConYtdlp(p.enlace, f.indice, tmp, esCarrusel);
        }
        const final = path.join(CARPETA, `${base}.mp4`);
        const duracion = await prepararVideo(origen, final);
        hechos.push(final);
        const mini = path.join(CARPETA, `${base}-mini.jpg`);
        const conMini = await miniatura(final, mini, true, duracion);
        if (conMini) hechos.push(mini);
        p._archivos = (p._archivos || []).concat({ tipo: "video", archivo: `${base}.mp4`, miniatura: conMini ? `${base}-mini.jpg` : null, tamano: (await fsp.stat(final)).size, duracion });
      }
    }
    guardarArchivosEstado(p.id, p._archivos || []);
    marcarDescargaEstado(p.id, { descarga: "lista" });
  } catch (err) {
    for (const h of hechos) await fsp.rm(h, { force: true }).catch(() => {});
    throw err;
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

// Procesa de a una por vez (los videos usan mucho procesador)
async function procesarPendientes() {
  if (estado.procesando) return;
  estado.procesando = true;
  try {
    for (;;) {
      const p = publicacionesEstadoPendientes(MAX_INTENTOS)[0];
      if (!p) break;
      estado.actual = p.id;
      try {
        await procesarPublicacion(p);
        log.info(`📸 Estados: lista la publicación ${p.id} (${p.fuentes.length} archivo/s).`);
      } catch (err) {
        marcarDescargaEstado(p.id, { descarga: "error", error: String(err.message || err).slice(0, 300) });
        log.warn(`📸 Estados: no se pudo bajar ${p.id}: ${err.message}`);
      }
    }
  } finally {
    estado.procesando = false;
    estado.actual = null;
  }
}

// ── Limpieza: se borran las publicaciones (y sus archivos) de más de DIAS días ──
async function limpiar() {
  const limite = new Date(Date.now() - DIAS * 24 * 60 * 60 * 1000).toISOString();
  const archivos = borrarPublicacionesEstadoAntesDe(limite);
  for (const a of archivos) await fsp.rm(path.join(CARPETA, a), { force: true }).catch(() => {});
  if (archivos.length) log.info(`📸 Estados: se liberaron ${archivos.length} archivo(s) viejos.`);
}

// Ruta segura de un archivo guardado (solo nombres generados por Felipe, nada de "../")
function rutaArchivo(nombre) {
  if (!/^[A-Za-z0-9_-]+\.(jpg|mp4)$/.test(String(nombre || ""))) return null;
  const r = path.join(CARPETA, nombre);
  return fs.existsSync(r) ? r : null;
}

let iniciado = false;
function iniciarEstados(logger) {
  if (iniciado || process.env.ESTADOS_DESACTIVADO === "1") return;
  iniciado = true;
  log = logger || console;
  const ciclo = () => {
    limpiar().catch((e) => log.warn(`📸 Estados: error al limpiar: ${e.message}`));
    revisar().catch(() => {});
    procesarPendientes().catch(() => {});
  };
  setTimeout(ciclo, 20 * 1000).unref();
  setInterval(ciclo, INTERVALO_MS).unref();
}

module.exports = {
  iniciarEstados, revisar, procesarPendientes, configurarToken, resumen, rutaArchivo, ErrorMeta,
};
