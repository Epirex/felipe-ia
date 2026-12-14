// ============================================================
// SERVIDOR WEB — PANEL ADMINISTRATIVO
// Express sirve el dashboard y expone rutas /api/*
// Protegido con login (usuario y contraseña) y sesión por cookie
// ============================================================

const express = require("express");
const path    = require("path");
const fs      = require("fs");
const crypto  = require("crypto");
const {
  getResumenTotal,
  getTopFaqs,
  getNoRespondidos,
  descartarNoRespondida,
  descartarTodasNoRespondidas,
  getUltimosMensajes,
  getMensajesParaCsv,
  getDistribucionTipos,
  getMensajesPorPeriodo,
  getAlertasSaludMental,
  atenderAlertaSaludMental,
  reabrirAlertaSaludMental,
  getAlertasViolenciaGenero,
  atenderAlertaViolenciaGenero,
  reabrirAlertaViolenciaGenero,
  ESTADOS_PUBLICACION,
  getPublicacionesEstado,
  getArchivoEstado,
  cambiarEstadoPublicacion,
  reintentarDescargaEstado,
} = require("./db");
const estados = require("./estados");
const { crearRouterReclamos } = require("./reclamosPanel");
const { crearRouterRecoleccion } = require("./recoleccionPanel");
const botState = require("./state");
const clima    = require("./clima");
const pronostico = require("./pronostico");

// ── Configuración ─────────────────────────────────────────────
// Definí ADMIN_USER y ADMIN_PASS en las variables de entorno de Railway.
let ADMIN_USER = process.env.ADMIN_USER;
let ADMIN_PASS = process.env.ADMIN_PASS;
const PORT       = process.env.PORT || 3000;

const app = express();

// ── Seguridad (Prevención XSS y Clickjacking) ─────────────────
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' 'unsafe-inline' cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' fonts.googleapis.com; font-src fonts.gstatic.com; img-src 'self' data: blob:;"
  );
  next();
});

app.set("trust proxy", 1); // Necesario para obtener IP real detrás de Railway

// ── Salud del servicio (Healthcheck para Railway) ─────────────
app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    whatsapp: botState.online ? "online" : "offline",
    uptime: botState.connectedAt ? Math.floor((Date.now() - botState.connectedAt) / 1000) : null
  });
});

app.get("/health/whatsapp", (req, res) => {
  if (botState.online) return res.status(200).send("OK");
  res.status(503).send("Service Unavailable");
});

// ── Rate Limiting en memoria para Auth ────────────────────────
const fallosAuth = new Map(); // IP -> { intentos, timestamp }
const MAX_FALLOS = 10;
const TIEMPO_BLOQUEO = 15 * 60 * 1000; // 15 minutos

// ── Autenticación por sesión (login propio con cookie) ────────
const SESION_COOKIE = "fsid";
const SESION_DURACION = 8 * 60 * 60 * 1000; // 8 horas
const sesiones = new Map(); // token -> expira (ms)

function leerCookieSesion(req) {
  const h = req.headers.cookie || "";
  for (const parte of h.split(";")) {
    const i = parte.indexOf("=");
    if (i > -1 && parte.slice(0, i).trim() === SESION_COOKIE) return parte.slice(i + 1).trim();
  }
  return null;
}

function sesionValida(req) {
  const token = leerCookieSesion(req);
  if (!token) return false;
  const expira = sesiones.get(token);
  if (!expira) return false;
  if (Date.now() > expira) { sesiones.delete(token); return false; }
  return true;
}

setInterval(() => {
  const ahora = Date.now();
  for (const [t, exp] of sesiones) if (ahora > exp) sesiones.delete(t);
}, 10 * 60 * 1000).unref();

function comparar(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// Cabecera común de las páginas generadas desde el servidor (login y QR):
// mismo sistema visual (Material Design 3) que el panel y los reclamos.
function cabeceraComun(titulo, extra = "") {
  return `<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${titulo}</title>
<link rel="icon" type="image/png" sizes="32x32" href="/assets/favicon-32.png">
<link rel="icon" type="image/png" sizes="192x192" href="/assets/favicon-192.png">
<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
${extra}<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700&display=swap" rel="stylesheet">
<link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined" rel="stylesheet">
<link rel="stylesheet" href="/assets/felipe-m3.css">
<script>try{var t=localStorage.getItem("felipe_theme");if(t==="dark"||t==="light")document.documentElement.setAttribute("data-theme",t)}catch(e){}</script>`;
}

function paginaLogin(error) {
  return `<!DOCTYPE html>
<html lang="es">
<head>
${cabeceraComun("Felipe — Iniciar sesión", '<meta name="color-scheme" content="light dark">\n<link rel="manifest" href="/panel.webmanifest">\n<meta name="theme-color" content="#f9f9ff">\n')}
<style>
  /* Mismo ingreso que Reclamos y Recolección: pantalla completa, sin tarjeta, con el logo de Valle Viejo */
  body.auth {
    min-height: 100vh; min-height: 100dvh; place-items: center; background: var(--md-sys-color-surface);
    padding: calc(40px + env(safe-area-inset-top, 0px)) calc(24px + env(safe-area-inset-right, 0px)) calc(24px + env(safe-area-inset-bottom, 0px)) calc(24px + env(safe-area-inset-left, 0px));
  }
  body.auth main { width: min(440px, 100%); }
  .auth-card { box-shadow: none; background: transparent; padding: 0; gap: 20px; width: 100%; }
  @media (max-width: 480px) { .auth-card { padding: 0; } }
  @media (max-width: 760px) { body.auth { place-items: start center; } }
  .login-logo { display: block; align-self: center; margin: 8px 0 12px; }
  .login-logo img { width: min(260px, 70vw); }
  .auth-card h2 { font-size: 26px; line-height: 34px; }
  .auth-card .btn-block { min-height: 56px; }
  .logo-claro, .logo-oscuro { display: block; height: auto; }
  .logo-oscuro { display: none; }
  [data-theme="dark"] .logo-claro { display: none; }
  [data-theme="dark"] .logo-oscuro { display: block; }
  @media (prefers-color-scheme: dark) {
    :root:not([data-theme]) .logo-claro { display: none; }
    :root:not([data-theme]) .logo-oscuro { display: block; }
  }
</style>
</head>
<body class="auth">
  <main>
  <form class="auth-card" method="POST" action="/login">
    <div class="login-logo">
      <img class="logo-claro" src="/assets/logo-valle-viejo.png" width="1200" height="301" alt="Valle Viejo Ciudad">
      <img class="logo-oscuro" src="/assets/logo-valle-viejo-oscuro.png" width="1200" height="301" alt="Valle Viejo Ciudad">
    </div>
    <h2>Panel de Felipe</h2>
    <p class="lead">Municipalidad de Valle Viejo</p>
    <label class="campo" for="usuario">Usuario
      <input class="f" id="usuario" name="usuario" type="text" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" required autofocus>
    </label>
    <label class="campo" for="clave">Contraseña
      <span class="pass-wrap">
        <input class="f" id="clave" name="clave" type="password" autocomplete="current-password" enterkeyhint="go" required>
        <button type="button" class="ojo" data-ver-pass="clave" title="Mostrar contraseña" aria-label="Mostrar contraseña"><span class="material-symbols-outlined" aria-hidden="true">visibility</span></button>
      </span>
    </label>
    <div class="err" role="alert">${error || ""}</div>
    <button class="btn btn-filled btn-block" type="submit">Ingresar</button>
    <p class="ayuda">Si olvidaste tu contraseña, pedísela al administrador.</p>
  </form>
  </main>
  <script src="/assets/felipe-ui.js"></script>
</body>
</html>`;
}

// ── Rutas de login / logout ───────────────────────────────────
app.get("/login", (req, res) => {
  if (sesionValida(req)) return res.redirect("/");
  res.send(paginaLogin(""));
});

app.post("/login", express.urlencoded({ extended: false, limit: "10kb" }), (req, res) => {
  const ip = req.ip;
  const ahora = Date.now();
  const estadoIP = fallosAuth.get(ip) || { intentos: 0, timestamp: ahora };

  if (ahora - estadoIP.timestamp > TIEMPO_BLOQUEO) {
    estadoIP.intentos = 0;
    estadoIP.timestamp = ahora;
  }
  if (estadoIP.intentos >= MAX_FALLOS) {
    fallosAuth.set(ip, estadoIP);
    return res.status(429).send(paginaLogin("Demasiados intentos fallidos. Intente más tarde."));
  }

  const user = req.body?.usuario ?? "";
  const pass = req.body?.clave ?? "";
  const userOk = comparar(user, ADMIN_USER);
  const passOk = comparar(pass, ADMIN_PASS);

  if (!(userOk && passOk)) {
    estadoIP.intentos++;
    estadoIP.timestamp = ahora;
    fallosAuth.set(ip, estadoIP);
    return res.status(401).send(paginaLogin("Usuario o contraseña incorrectos"));
  }

  fallosAuth.delete(ip);
  const token = crypto.randomBytes(32).toString("hex");
  sesiones.set(token, ahora + SESION_DURACION);
  const seguro = req.secure || req.headers["x-forwarded-proto"] === "https";
  res.setHeader(
    "Set-Cookie",
    `${SESION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESION_DURACION / 1000}${seguro ? "; Secure" : ""}`
  );
  res.redirect("/");
});

app.post("/logout", (req, res) => {
  const token = leerCookieSesion(req);
  if (token) sesiones.delete(token);
  res.setHeader("Set-Cookie", `${SESION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
  res.redirect("/login");
});

function requerirSesion(req, res, next) {
  if (sesionValida(req)) return next();
  if (req.path.startsWith("/api/")) return res.status(401).json({ error: "No autenticado" });
  return res.redirect("/login");
}

// ── Archivos estáticos (audio, imágenes, etc.) públicos ───────
app.use("/audio", express.static(path.join(__dirname, "public", "audio")));
// Estilos y scripts compartidos del panel (los usa también la pantalla de login, por eso son públicos)
app.use("/assets", express.static(path.join(__dirname, "public", "assets")));
// ── App instalable del panel principal (PWA) ──
// Público a propósito: el navegador pide el manifiesto sin la cookie de sesión.
// Alcance "./" = /felipe/dashboard/ en producción: no se pisa con Reclamos (/felipe/reclamos)
// ni con Recolección (/felipe/recoleccion), así Android deja instalar las tres por separado.
// Sin service worker propio: el de Reclamos ya ocupa esta carpeta y reemplazarlo cortaría sus avisos.
// Direcciones siempre relativas (ver la nota en reclamosPanel.js).
app.get("/panel.webmanifest", (req, res) => {
  res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.json({
    id: "panel",
    name: "Felipe · Panel de la Municipalidad de Valle Viejo",
    short_name: "Felipe",
    description: "Panel principal de Felipe, el asistente de la Municipalidad de Valle Viejo.",
    lang: "es-AR",
    start_url: "./",
    scope: "./",
    display: "standalone",
    background_color: "#f9f9ff",
    theme_color: "#ededf4",
    icons: [
      { src: "assets/panel-icono-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "assets/panel-icono-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "assets/panel-icono-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  });
});
// Los navegadores piden /favicon.ico por su cuenta: se manda el ícono de Felipe
app.get("/favicon.ico", (req, res) => res.redirect(301, "/assets/favicon-32.png"));

// ── Reclamos: login propio por usuario/dirección (NO usa la sesión del admin) ──
// Va antes de requerirSesion a propósito; internamente exige sesión y filtra por categoría.
app.use(crearRouterReclamos(() => ({ user: ADMIN_USER, pass: ADMIN_PASS })));
// ── Recolección: misma arquitectura que Reclamos (login y usuarios propios, para Servicios Públicos) ──
app.use(crearRouterRecoleccion(() => ({ user: ADMIN_USER, pass: ADMIN_PASS })));

app.use(requerirSesion);
app.use(express.json());

// ── Dashboard HTML ────────────────────────────────────────────
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "dashboard.html"));
});

// ── Página del QR para escanear ───────────────────────────────
app.get("/qr", (req, res) => {
  if (botState.online) {
    return res.send(`<!DOCTYPE html><html lang="es"><head>
${cabeceraComun("Felipe — WhatsApp conectado")}
</head><body class="auth"><main>
  <div class="auth-card">
    <div class="auth-logo" style="background:var(--md-sys-color-success-container);color:var(--md-sys-color-on-success-container)"><span class="material-symbols-outlined" aria-hidden="true">check_circle</span></div>
    <h1>WhatsApp ya está conectado</h1>
    <p class="lead">No hace falta escanear ningún código.</p>
    <a class="btn btn-filled btn-block" href="/"><span class="material-symbols-outlined" aria-hidden="true">arrow_back</span> Volver al panel</a>
  </div>
</main></body></html>`);
  }
  if (!botState.qrCode) {
    return res.send(`<!DOCTYPE html><html lang="es"><head>
${cabeceraComun("Felipe — Preparando el código", '<meta http-equiv="refresh" content="3">\n')}
</head><body class="auth"><main>
  <div class="auth-card">
    <div class="auth-logo"><span class="material-symbols-outlined" aria-hidden="true">hourglass_top</span></div>
    <h1>Preparando el código QR</h1>
    <p class="lead" role="status">Esta página se actualiza sola. Si tarda más de 30 segundos, reiniciá el servicio.</p>
    <a class="btn btn-outlined btn-block" href="/"><span class="material-symbols-outlined" aria-hidden="true">arrow_back</span> Volver al panel</a>
  </div>
</main></body></html>`);
  }
  res.send(`<!DOCTYPE html>
<html lang="es">
<head>
${cabeceraComun("Felipe — Vincular WhatsApp", '<meta http-equiv="refresh" content="30">\n')}
</head>
<body class="auth"><main>
  <div class="auth-card">
    <h1>Vinculá WhatsApp</h1>
    <p class="lead">Escaneá este código con el celular del municipio.</p>
    <img class="qr-img" src="${botState.qrCode}" alt="Código QR para vincular WhatsApp" />
    <ol class="pasos">
      <li><span>Abrí <strong>WhatsApp</strong> en el celular.</span></li>
      <li><span>Tocá los <strong>tres puntos</strong> y elegí <strong>Dispositivos vinculados</strong>.</span></li>
      <li><span>Tocá <strong>Vincular dispositivo</strong>.</span></li>
      <li><span>Apuntá la cámara a este código.</span></li>
    </ol>
    <p class="ayuda">El código vence en 60 segundos. La página se actualiza sola.</p>
    <a class="btn btn-outlined btn-block" href="/"><span class="material-symbols-outlined" aria-hidden="true">arrow_back</span> Volver al panel</a>
  </div>
</main></body>
</html>`);
});

// ── API: estado del bot ───────────────────────────────────────
app.get("/api/status", (req, res) => {
  const uptime = botState.connectedAt
    ? Math.floor((Date.now() - botState.connectedAt) / 1000)
    : null;
  res.json({
    online: botState.online,
    connectedAt: botState.connectedAt,
    uptime,
    ultimaDesconexion: botState.ultimaDesconexion,
    motivoDesconexion: botState.motivoDesconexion,
    sesionCerrada: botState.sesionCerrada,
    detenido: botState.detenido
  });
});

// ── API: alertas meteorológicas del SMN para la zona ─────────
app.get("/api/clima", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({
    ...clima.resumenPanel(),
    pronostico: pronostico.resumenPanel(),
    // Lo que respondería Felipe ahora si un vecino pregunta por el clima (vista previa en la sección Clima)
    mensajeVecino: { alerta: clima.textoParaVecino(), pronostico: pronostico.textoParaVecino() },
  });
});

// ── Clima: sección del panel para cargar alertas a mano, ocultar alertas del SMN y ver el pronóstico ──
app.get("/clima", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(path.join(__dirname, "public", "clima.html"));
});

app.post("/api/clima/alertas", (req, res) => {
  try {
    const a = clima.crearAlertaManual(req.body);
    res.json({ ok: true, id: a.id });
  } catch (err) {
    res.status(err instanceof clima.DatoInvalido ? 400 : 500).json({ error: err.message });
  }
});

app.delete("/api/clima/alertas/:id", (req, res) => {
  const id = String(req.params.id);
  if (!/^m[a-z0-9]{4,20}$/.test(id)) return res.status(400).json({ error: "Datos inválidos." });
  try {
    if (!clima.borrarAlertaManual(id)) return res.status(404).json({ error: "Esa alerta ya no está." });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Ocultar (o volver a mostrar) una alerta del SMN: Felipe deja de avisarla a los vecinos
app.post("/api/clima/ocultas", (req, res) => {
  const clave = typeof req.body?.clave === "string" ? req.body.clave : "";
  const ocultar = req.body?.ocultar !== false;
  if (!clave || clave.length > 300) return res.status(400).json({ error: "Datos inválidos." });
  try {
    if (!clima.ocultarAlerta(clave, ocultar)) return res.status(404).json({ error: "Esa alerta ya no está en el SMN." });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

let ultimaConsultaClima = 0;
app.post("/api/clima/actualizar", async (req, res) => {
  if (Date.now() - ultimaConsultaClima < 60 * 1000) {
    return res.status(429).json({ error: "Recién se consultó. Esperá un minuto y probá de nuevo." });
  }
  ultimaConsultaClima = Date.now();
  await Promise.allSettled([clima.actualizarAhora(), pronostico.actualizar()]);
  res.json({ ok: true });
});

// ── API: estadísticas completas ───────────────────────────────
app.get("/api/stats", (req, res) => {
  try {
    res.json({
      resumen:       getResumenTotal(),
      topFaqs:       getTopFaqs(12),
      noRespondidos: getNoRespondidos(20),
      periodos:      getMensajesPorPeriodo(),
      distribucion:  getDistribucionTipos(),
      ultimos:       getUltimosMensajes(20),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: alertas de salud mental ──────────────────────────────
app.get("/api/alertas-salud", (req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(getAlertasSaludMental());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/alertas-salud/atender", (req, res) => {
  try {
    const id = Number(req.body?.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Parámetros inválidos" });
    atenderAlertaSaludMental(id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/alertas-salud/reabrir", (req, res) => {
  try {
    const id = Number(req.body?.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Parámetros inválidos" });
    reabrirAlertaSaludMental(id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: alertas de violencia de género ───────────────────────
app.get("/api/alertas-violencia", (req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(getAlertasViolenciaGenero());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

for (const [ruta, fn] of [["atender", atenderAlertaViolenciaGenero], ["reabrir", reabrirAlertaViolenciaGenero]]) {
  app.post(`/api/alertas-violencia/${ruta}`, (req, res) => {
    try {
      const id = Number(req.body?.id);
      if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Parámetros inválidos" });
      fn(id);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
}
// ── API: descartar preguntas sin respuesta ────────────────────
app.post("/api/no-respondidos/descartar", (req, res) => {
  try {
    const { pregunta, todas } = req.body || {};
    if (todas) {
      descartarTodasNoRespondidas();
      return res.json({ ok: true });
    }
    if (typeof pregunta === "string" && pregunta.trim()) {
      descartarNoRespondida(pregunta);
      return res.json({ ok: true });
    }
    res.status(400).json({ error: "Parámetros inválidos" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── API: exportar historial a CSV (compatible con Excel ES) ───
function escaparCsv(val) {
  if (val == null) return "";
  let s = String(val).replace(/\r?\n/g, " ");
  // Evitar inyección de fórmulas en Excel
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  if (/[;"']/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

app.get("/api/export/csv", (req, res) => {
  try {
    const filas = getMensajesParaCsv(5000);
    const encabezado = "ID;Fecha y Hora;Usuario (Hash);Mensaje;Tema Detectado;Estado\r\n";
    const cuerpo = filas.map(f => {
      const estado = f.respondido === 1 ? "Respondido" : f.respondido === 2 ? "Descartado" : "Sin respuesta";
      return [
        f.id,
        escaparCsv(f.fecha),
        escaparCsv(f.usuario_hash),
        escaparCsv(f.pregunta),
        escaparCsv(f.faq_disparada || "Sin coincidencia"),
        estado,
      ].join(";");
    }).join("\r\n");

    const fechaHoy = new Date().toISOString().slice(0, 10);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="felipe-reporte-${fechaHoy}.csv"`);
    // \uFEFF = BOM UTF-8 para que Excel en español reconozca tildes y emojis automáticamente
    res.send("\uFEFF" + encabezado + cuerpo);
  } catch (err) {
    res.status(500).send("Error al generar CSV: " + err.message);
  }
});

// ── API: descargar un backup fresco de la base (solo admin, tras iniciar sesión) ──
app.get("/api/backup/descargar", async (req, res) => {
  const { crearBackup, BACKUP_DIR } = require("./backup");
  const nombre = `manual-${Date.now()}.db.gz`;
  try {
    const ruta = await crearBackup(nombre);
    const fechaHoy = new Date().toISOString().slice(0, 10);
    res.setHeader("Cache-Control", "no-store");
    res.download(ruta, `felipe-backup-${fechaHoy}.db.gz`, () => fs.rmSync(path.join(BACKUP_DIR, nombre), { force: true }));
  } catch (err) {
    fs.rmSync(path.join(BACKUP_DIR, nombre), { force: true });
    res.status(500).send("No se pudo generar el backup: " + err.message);
  }
});

// ── Estados: material del Instagram del municipio para los estados de WhatsApp ──
app.get("/estados", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(path.join(__dirname, "public", "estados.html"));
});

app.get("/api/estados", (req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json({ resumen: estados.resumen(), publicaciones: getPublicacionesEstado(200) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

let ultimaRevisionManual = 0;
app.post("/api/estados/revisar", async (req, res) => {
  if (Date.now() - ultimaRevisionManual < 30 * 1000) {
    return res.status(429).json({ error: "Recién se revisó. Esperá unos segundos y probá de nuevo." });
  }
  ultimaRevisionManual = Date.now();
  try {
    const r = await estados.revisar();
    if (r.sinConfigurar) return res.status(400).json({ error: "Primero cargá el token en «Conexión con Instagram»." });
    res.json({ ok: true, nuevas: r.nuevas || 0 });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.post("/api/estados/config", async (req, res) => {
  try {
    const tk = typeof req.body?.token === "string" ? req.body.token : "";
    const cuenta = typeof req.body?.cuenta === "string" ? req.body.cuenta : "";
    const r = await estados.configurarToken(tk, cuenta || undefined);
    res.json({ ok: true, ...r });
  } catch (err) {
    res.status(err instanceof estados.ErrorMeta ? 400 : 500).json({ error: err.message });
  }
});

app.patch("/api/estados/:id", (req, res) => {
  const id = String(req.params.id);
  const estado = req.body?.estado;
  if (!/^\d{5,30}$/.test(id) || !ESTADOS_PUBLICACION.includes(estado)) return res.status(400).json({ error: "Datos inválidos." });
  if (!cambiarEstadoPublicacion(id, estado)) return res.status(404).json({ error: "Publicación no encontrada." });
  res.json({ ok: true });
});

app.post("/api/estados/:id/reintentar", (req, res) => {
  const id = String(req.params.id);
  if (!/^\d{5,30}$/.test(id)) return res.status(400).json({ error: "Datos inválidos." });
  if (!reintentarDescargaEstado(id)) return res.status(404).json({ error: "Publicación no encontrada." });
  estados.procesarPendientes().catch(() => {});
  res.json({ ok: true });
});

// Archivo listo (imagen o video). ?mini=1 → vista previa. ?descargar=1 → se baja con nombre prolijo.
app.get("/api/estados/archivo/:id", (req, res) => {
  const a = getArchivoEstado(Number(req.params.id));
  if (!a) return res.status(404).end();
  const nombre = req.query.mini ? a.miniatura : a.archivo;
  const ruta = estados.rutaArchivo(nombre);
  if (!ruta) return res.status(404).end();
  res.setHeader("Cache-Control", "private, max-age=86400");
  if (req.query.descargar) {
    const ext = path.extname(a.archivo);
    return res.download(ruta, `valle-viejo-${a.publicacion_id}-${a.orden + 1}${ext}`);
  }
  res.sendFile(ruta);
});

// ── Arrancar servidor ─────────────────────────────────────────
function iniciarPanel(logger) {
  if (!ADMIN_USER || !ADMIN_PASS) {
    if (process.env.RAILWAY_ENVIRONMENT || process.env.NODE_ENV === "production") {
      logger.error("🚨 ATENCIÓN: ADMIN_USER y ADMIN_PASS no están definidos en las variables de entorno.");
      logger.error("🚨 El panel web NO SE INICIARÁ por motivos de seguridad.");
      return; // No iniciamos la app, pero el bot de WA sigue vivo
    } else {
      logger.warn("⚠️  Corriendo en desarrollo sin credenciales definidas.");
      logger.warn("⚠️  Se usarán 'devadmin' y 'devpass' por defecto.");
      ADMIN_USER = "devadmin";
      ADMIN_PASS = "devpass";
    }
  }

  app.listen(PORT, () => {
    logger.info(`🌐 Panel disponible en http://localhost:${PORT}`);
  });
  estados.iniciarEstados(logger);
}

module.exports = { iniciarPanel };
