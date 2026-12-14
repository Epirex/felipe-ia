// ============================================================
// PANEL DE RECOLECCIÓN — login propio por usuario + admin (misma arquitectura que Reclamos)
//
// - Admin: usa ADMIN_USER / ADMIN_PASS. Puede todo y administra los usuarios.
// - Usuarios de Servicios Públicos: guardados en la base (usuarios_recoleccion) con contraseña
//   encriptada (scrypt). Son distintos de los usuarios de Reclamos.
//   Permisos: "avisos" (avisos del día) y "cronograma" (zonas, barrios, días, horarios, recorridos y mapas).
// - Sesión propia (cookie "csid"), separada de la del dashboard y de la de Reclamos.
// Los permisos se validan siempre en el servidor, no en la pantalla.
// ============================================================

const express = require("express");
const path    = require("path");
const crypto  = require("crypto");
const {
  PERMISOS_RECOLECCION_DEFECTO,
  crearUsuarioRecoleccion,
  listarUsuariosRecoleccion,
  getUsuarioRecoleccion,
  actualizarUsuarioRecoleccion,
  eliminarUsuarioRecoleccion,
  verificarUsuarioRecoleccion,
  getCronogramaRecoleccion,
  getVersionRecoleccion,
  listarVersionesRecoleccion,
  guardarCronogramaRecoleccion,
  guardarMapaRecoleccion,
  getMapaRecoleccion,
  listarAvisosRecoleccion,
  avisosRecoleccionDeHoy,
  crearAvisoRecoleccion,
  eliminarAvisoRecoleccion,
  ESTADOS,
  getReclamos,
  getReclamoPorId,
  cambiarEstadoReclamo,
} = require("./db");
const { validarCronograma, mensajeZona, sembrarCronogramaInicial } = require("./recoleccion");
const { CATEGORIAS } = require("./reclamos");
const prensa = require("./prensa");

const NOMBRE_DIA = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
// "2026-12-14" → "lunes 14/12"
function diaCorto(iso) {
  const d = new Date(iso + "T12:00:00");
  return `${NOMBRE_DIA[d.getDay()]} ${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}
// Mensaje para el grupo de Prensa cuando se publica un aviso de Recolección
function mensajePrensa({ texto, zona, desde, hasta, por }) {
  const cuando = desde === hasta ? diaCorto(desde) : `del ${diaCorto(desde)} al ${diaCorto(hasta)}`;
  return [
    "🚛 *Aviso de Recolección*",
    "",
    texto,
    "",
    `📍 ${zona || "Todas las zonas"}`,
    `🗓️ ${cuando.charAt(0).toUpperCase() + cuando.slice(1)}`,
    `✍️ Lo cargó ${por}`,
    "",
    "_Mensaje automático de Felipe. Los vecinos lo ven cuando consultan el cronograma._",
  ].join("\n");
}

// Reclamos que ve Recolección: solo esta categoría. Todos los usuarios de Recolección pueden verlos,
// cambiarles el estado y compartirlos (no editarlos, borrarlos ni pasarlos a otra categoría).
const CATEGORIA_RECLAMOS = "Servicios públicos (Recolección)";
if (!CATEGORIAS.includes(CATEGORIA_RECLAMOS)) throw new Error(`Falta la categoría "${CATEGORIA_RECLAMOS}" en reclamos.js`);

const PERMISOS_ADMIN = Object.fromEntries(Object.keys(PERMISOS_RECOLECCION_DEFECTO).map((k) => [k, true]));
const TEXTO_PERMISO = { avisos: "cargar avisos", cronograma: "cambiar el cronograma" };

const SESION_MS = 30 * 24 * 60 * 60 * 1000; // 30 días (pensado para la app instalada en el celular)
const COOKIE = "csid";
const MAX_FALLOS = 10;
const BLOQUEO_MS = 15 * 60 * 1000;
const MAX_MAPA_BYTES = 3 * 1024 * 1024;

const sesiones = new Map();   // token → { usuario, rol, exp }
const fallosLogin = new Map(); // IP → { intentos, desde }

function hashSha(s) {
  return crypto.createHash("sha256").update(String(s ?? "")).digest();
}
function iguales(a, b) {
  return crypto.timingSafeEqual(hashSha(a), hashSha(b));
}

function leerCookie(req, nombre) {
  const h = req.headers.cookie || "";
  for (const parte of h.split(";")) {
    const i = parte.indexOf("=");
    if (i > 0 && parte.slice(0, i).trim() === nombre) return decodeURIComponent(parte.slice(i + 1).trim());
  }
  return null;
}

function poner(req, res, token, maxAgeSeg) {
  const seguro = req.secure || req.headers["x-forwarded-proto"] === "https";
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeg}${seguro ? "; Secure" : ""}`
  );
}

const jsonParser = express.json({ limit: "200kb" });
const jsonMapa = express.json({ limit: "6mb" }); // la imagen viene como data URL (base64)

// "YYYY-MM-DD" válida
function fechaValida(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T12:00:00");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// Mensajes de WhatsApp de todas las zonas, con los avisos de hoy
function mensajesDe(datos, actualizado) {
  const avisos = avisosRecoleccionDeHoy();
  return Object.fromEntries(datos.zonas.map((z) => [z.id, mensajeZona(datos, z.id, { avisos, actualizado })]));
}

function crearRouterRecoleccion(getAdmin, logger = console) {
  const router = express.Router();

  // Primera vez: se carga el cronograma del folleto impreso
  try { sembrarCronogramaInicial(logger); }
  catch (err) { logger.error?.(`[Recolección] No se pudo hacer la carga inicial: ${err.message}`); }

  // ── Sesión: devuelve { usuario, nombre, rol, permisos } o null ──
  // Los usuarios se releen de la base en cada pedido: un cambio de permisos o un borrado tiene efecto inmediato.
  function sesionDe(req) {
    const token = leerCookie(req, COOKIE);
    const s = token && sesiones.get(token);
    if (!s) return null;
    if (Date.now() > s.exp) { sesiones.delete(token); return null; }
    if (s.rol === "admin") return { usuario: s.usuario, nombre: "Administrador", rol: "admin", permisos: PERMISOS_ADMIN };
    const u = getUsuarioRecoleccion(s.usuario);
    if (!u) { sesiones.delete(token); return null; }
    return { usuario: u.usuario, nombre: u.nombre, rol: "area", permisos: u.permisos };
  }

  function requerirSesion(req, res, next) {
    res.setHeader("Cache-Control", "no-store");
    const s = sesionDe(req);
    if (!s) return res.status(401).json({ error: "Sesión no iniciada" });
    req.sesion = s;
    next();
  }
  function requerirAdmin(req, res, next) {
    if (req.sesion.rol !== "admin") return res.status(403).json({ error: "Solo el administrador puede hacer esto." });
    next();
  }
  function requerirPermiso(permiso) {
    return (req, res, next) => {
      if (!req.sesion.permisos?.[permiso]) {
        return res.status(403).json({ error: `Tu usuario no tiene permiso para ${TEXTO_PERMISO[permiso]}. Pedíselo al administrador.` });
      }
      next();
    };
  }

  // ── Página (el HTML no trae datos; los datos exigen sesión) ──
  router.get("/recoleccion", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(path.join(__dirname, "public", "recoleccion.html"));
  });

  // ── App instalable (PWA): manifiesto y service worker ──
  // Igual que Reclamos: en producción vive detrás de Cloudflare en valleviejociudad.com.ar/felipe/dashboard/…
  // (y /felipe/recoleccion). Todas las direcciones del manifiesto son relativas. Nunca usar rutas que empiecen con "/".
  router.get("/recoleccion.webmanifest", (req, res) => {
    res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.json({
      id: "recoleccion",
      name: "Recolección · Municipalidad de Valle Viejo",
      short_name: "Recolección",
      description: "Cronograma de recolección de residuos de la Municipalidad de Valle Viejo.",
      lang: "es-AR",
      // La app vive en /felipe/recoleccion (producción) o /recoleccion (local). Alcance propio,
      // separado de Reclamos y del panel principal (si se comparte, Android no deja instalar la segunda).
      start_url: "../recoleccion",
      scope: "../recoleccion",
      display: "standalone",
      background_color: "#f9f9ff",
      theme_color: "#ededf4",
      icons: [
        { src: "assets/recoleccion-icono-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
        { src: "assets/recoleccion-icono-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
        { src: "assets/recoleccion-icono-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
    });
  });

  router.get("/recoleccion-sw.js", (req, res) => {
    res.setHeader("Content-Type", "text/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(__dirname, "public", "recoleccion-sw.js"));
  });

  // ── Login / logout / sesión ──
  router.post("/api/recoleccion/login", jsonParser, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const ip = req.ip;
    const ahora = Date.now();
    const est = fallosLogin.get(ip) || { intentos: 0, desde: ahora };
    if (ahora - est.desde > BLOQUEO_MS) { est.intentos = 0; est.desde = ahora; }
    if (est.intentos >= MAX_FALLOS) {
      fallosLogin.set(ip, est);
      return res.status(429).json({ error: "Demasiados intentos fallidos. Probá más tarde." });
    }

    const usuario = typeof req.body?.usuario === "string" ? req.body.usuario.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    let rol = null;
    let clave = null;

    const admin = getAdmin();
    if (admin?.user && admin?.pass && iguales(usuario, admin.user) && iguales(password, admin.pass)) {
      rol = "admin"; clave = admin.user;
    } else if (usuario && password && password.length <= 200) {
      const u = verificarUsuarioRecoleccion(usuario.toLowerCase(), password);
      if (u) { rol = "area"; clave = u.usuario; }
    }

    if (!rol) {
      est.intentos++; est.desde = ahora;
      fallosLogin.set(ip, est);
      return res.status(401).json({ error: "Usuario o contraseña incorrectos" });
    }

    fallosLogin.delete(ip);
    const token = crypto.randomBytes(32).toString("hex");
    sesiones.set(token, { usuario: clave, rol, exp: ahora + SESION_MS });
    poner(req, res, token, SESION_MS / 1000);
    res.json({ ok: true });
  });

  router.post("/api/recoleccion/logout", (req, res) => {
    const token = leerCookie(req, COOKIE);
    if (token) sesiones.delete(token);
    poner(req, res, "", 0);
    res.json({ ok: true });
  });

  router.get("/api/recoleccion/sesion", requerirSesion, (req, res) => {
    const { usuario, nombre, rol, permisos } = req.sesion;
    res.json({ usuario, nombre, rol, permisos });
  });

  // ── Cronograma vigente + avisos + el mensaje que manda Felipe por zona ──
  router.get("/api/recoleccion", requerirSesion, (req, res) => {
    try {
      const c = getCronogramaRecoleccion();
      res.json({
        cronograma: c,
        avisos: listarAvisosRecoleccion(),
        mensajes: c ? mensajesDe(c.datos, c.fecha) : {},
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Vista previa de un cronograma que todavía no se guardó (mientras el funcionario edita)
  router.post("/api/recoleccion/vista-previa", requerirSesion, jsonParser, (req, res) => {
    const v = validarCronograma(req.body?.datos);
    if (v.error) return res.status(400).json({ error: v.error });
    const hoy = new Date().toLocaleDateString("sv-SE"); // YYYY-MM-DD en la hora del servidor (como "localtime" de la base)
    res.json({ mensajes: mensajesDe(v.datos, hoy) });
  });

  // Guardar el cronograma completo. "base" es la versión que tenía abierta el funcionario:
  // si alguien guardó otra cosa en el medio, no se pisa (409) y se le pide que recargue.
  router.put("/api/recoleccion/cronograma", requerirSesion, requerirPermiso("cronograma"), jsonParser, (req, res) => {
    try {
      const actual = getCronogramaRecoleccion();
      const base = req.body?.base ?? null;
      if ((actual?.id ?? null) !== base) {
        return res.status(409).json({ error: `Mientras editabas, ${actual?.por || "otra persona"} guardó cambios. Recargá para ver la última versión y volvé a hacer tu cambio.` });
      }
      const v = validarCronograma(req.body?.datos);
      if (v.error) return res.status(400).json({ error: v.error });
      const nota = typeof req.body?.nota === "string" ? req.body.nota.replace(/\s+/g, " ").trim().slice(0, 120) : "";
      const id = guardarCronogramaRecoleccion(v.datos, req.sesion.nombre, nota || null);
      res.json({ ok: true, id });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Historial de versiones ──
  router.get("/api/recoleccion/versiones", requerirSesion, (req, res) => {
    res.json({ versiones: listarVersionesRecoleccion(60) });
  });

  router.get("/api/recoleccion/versiones/:id", requerirSesion, (req, res) => {
    const id = Number(req.params.id);
    const v = Number.isInteger(id) ? getVersionRecoleccion(id) : null;
    if (!v) return res.status(404).json({ error: "Versión no encontrada." });
    res.json({ version: v, mensajes: mensajesDe(v.datos, v.fecha) });
  });

  // Volver a una versión anterior: se guarda como una versión nueva (no se borra nada)
  router.post("/api/recoleccion/versiones/:id/restaurar", requerirSesion, requerirPermiso("cronograma"), (req, res) => {
    try {
      const id = Number(req.params.id);
      const v = Number.isInteger(id) ? getVersionRecoleccion(id) : null;
      if (!v) return res.status(404).json({ error: "Versión no encontrada." });
      const limpio = validarCronograma(v.datos);
      if (limpio.error) return res.status(400).json({ error: limpio.error });
      const nueva = guardarCronogramaRecoleccion(limpio.datos, req.sesion.nombre, `Volvió a la versión del ${v.fecha.slice(0, 16)}`);
      res.json({ ok: true, id: nueva });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Mapas de los recorridos ──
  // La pantalla achica la foto antes de mandarla; acá se controla que sea realmente una imagen.
  router.post("/api/recoleccion/mapas", requerirSesion, requerirPermiso("cronograma"), jsonMapa, (req, res) => {
    try {
      const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.imagen || ""));
      if (!m) return res.status(400).json({ error: "La imagen tiene que ser JPG, PNG o WebP." });
      const datos = Buffer.from(m[2], "base64");
      if (!datos.length || datos.length > MAX_MAPA_BYTES) return res.status(400).json({ error: "La imagen es demasiado grande (máximo 3 MB)." });
      const firmas = {
        "image/jpeg": datos[0] === 0xff && datos[1] === 0xd8 && datos[2] === 0xff,
        "image/png": datos.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
        "image/webp": datos.subarray(0, 4).toString("latin1") === "RIFF" && datos.subarray(8, 12).toString("latin1") === "WEBP",
      };
      if (!firmas[m[1]]) return res.status(400).json({ error: "El archivo no es una imagen válida." });
      res.json({ ok: true, id: guardarMapaRecoleccion(m[1], datos) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get("/api/recoleccion/mapas/:id", (req, res) => {
    const s = sesionDe(req);
    if (!s) return res.status(401).end();
    const id = Number(req.params.id);
    const m = Number.isInteger(id) ? getMapaRecoleccion(id) : null;
    if (!m) return res.status(404).end();
    // Un mapa nunca cambia (uno nuevo tiene otro número): se puede guardar en el navegador
    res.setHeader("Cache-Control", "private, max-age=604800, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.type(m.mime).send(Buffer.from(m.datos));
  });

  // ── Avisos del día ──
  router.post("/api/recoleccion/avisos", requerirSesion, requerirPermiso("avisos"), jsonParser, async (req, res) => {
    try {
      const b = req.body || {};
      const texto = typeof b.texto === "string" ? b.texto.replace(/\s+/g, " ").trim().slice(0, 300) : "";
      const zona = typeof b.zona === "string" && b.zona ? b.zona : null;
      if (texto.length < 5) return res.status(400).json({ error: "Escribí el aviso (mínimo 5 caracteres)." });
      if (!fechaValida(b.desde) || !fechaValida(b.hasta)) return res.status(400).json({ error: "Revisá las fechas del aviso." });
      if (b.hasta < b.desde) return res.status(400).json({ error: "La fecha de fin no puede ser anterior a la de inicio." });
      let nombreZona = null;
      if (zona) {
        const c = getCronogramaRecoleccion();
        const z = c && c.datos.zonas.find((x) => x.id === zona);
        if (!z) return res.status(400).json({ error: "Esa zona no existe." });
        nombreZona = z.nombre;
      }
      const id = crearAvisoRecoleccion({ texto, zona, desde: b.desde, hasta: b.hasta, por: req.sesion.nombre });
      // El aviso ya quedó publicado para los vecinos. Además se avisa al grupo de Prensa (si hay uno elegido):
      // nunca tira error, devuelve si se mandó y, si no, por qué.
      const aPrensa = prensa.estado().grupo
        ? await prensa.avisar(mensajePrensa({ texto, zona: nombreZona, desde: b.desde, hasta: b.hasta, por: req.sesion.nombre }), logger)
        : null;
      res.json({ ok: true, id, prensa: aPrensa });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete("/api/recoleccion/avisos/:id", requerirSesion, requerirPermiso("avisos"), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: "ID inválido." });
    if (!eliminarAvisoRecoleccion(id)) return res.status(404).json({ error: "Aviso no encontrado." });
    res.json({ ok: true });
  });

  // ── Reclamos de recolección (los mismos del panel de Reclamos, solo esta categoría) ──
  router.get("/api/recoleccion/reclamos", requerirSesion, (req, res) => {
    try {
      res.json({ reclamos: getReclamos(1000, [CATEGORIA_RECLAMOS]), estados: ESTADOS, categoria: CATEGORIA_RECLAMOS });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.patch("/api/recoleccion/reclamos/:id/estado", requerirSesion, jsonParser, (req, res) => {
    try {
      const id = Number(req.params.id);
      const estado = req.body?.estado;
      const respuesta = typeof req.body?.respuesta === "string" ? req.body.respuesta.trim().slice(0, 500) : "";
      if (!Number.isInteger(id) || !ESTADOS.includes(estado)) return res.status(400).json({ error: "Datos inválidos." });
      const r = getReclamoPorId(id);
      // 404 (y no 403) si es de otra categoría, para no revelar reclamos de otras áreas
      if (!r || r.categoria !== CATEGORIA_RECLAMOS) return res.status(404).json({ error: "Reclamo no encontrado." });
      cambiarEstadoReclamo(id, { estado, respuesta, por: req.sesion.nombre });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Grupo de Prensa (SOLO admin): a qué grupo de WhatsApp avisa Felipe cuando se publica un aviso ──
  router.get("/api/recoleccion/prensa", requerirSesion, requerirAdmin, (req, res) => {
    res.json(prensa.estado());
  });
  router.get("/api/recoleccion/prensa/grupos", requerirSesion, requerirAdmin, async (req, res) => {
    try { res.json({ grupos: await prensa.listarGrupos() }); }
    catch (err) { res.status(503).json({ error: err.message }); }
  });
  router.put("/api/recoleccion/prensa", requerirSesion, requerirAdmin, jsonParser, async (req, res) => {
    try {
      const id = typeof req.body?.id === "string" ? req.body.id : null;
      if (!id) { prensa.elegirGrupo(null); return res.json(prensa.estado()); }
      if (!/^[\d-]+@g\.us$/.test(id)) return res.status(400).json({ error: "Grupo inválido." });
      // Solo se puede elegir un grupo donde Felipe está de verdad
      const g = (await prensa.listarGrupos()).find((x) => x.id === id);
      if (!g) return res.status(404).json({ error: "Felipe no está en ese grupo." });
      prensa.elegirGrupo(g);
      res.json(prensa.estado());
    } catch (err) { res.status(503).json({ error: err.message }); }
  });
  router.post("/api/recoleccion/prensa/prueba", requerirSesion, requerirAdmin, async (req, res) => {
    const r = await prensa.avisar("👋 Hola, soy Felipe. Desde ahora, cuando Recolección publique un aviso (camión roto, lluvia, feriado…), lo voy a compartir en este grupo.", logger);
    res.json({ ...r, estado: prensa.estado() });
  });

  // ── Administración de usuarios (SOLO admin) ──
  function validarUsuario(b, { creando }) {
    const nombre = typeof b?.nombre === "string" ? b.nombre.trim() : "";
    const password = typeof b?.password === "string" ? b.password : "";
    const p = b?.permisos && typeof b.permisos === "object" ? b.permisos : {};
    const permisos = Object.fromEntries(Object.keys(PERMISOS_RECOLECCION_DEFECTO).map((k) => [k, p[k] === true]));
    if (nombre.length < 2 || nombre.length > 80) return { error: "El nombre debe tener entre 2 y 80 caracteres." };
    if ((creando || password) && (password.length < 8 || password.length > 100)) return { error: "La contraseña debe tener entre 8 y 100 caracteres." };
    return { nombre, password, permisos };
  }

  router.get("/api/recoleccion-usuarios", requerirSesion, requerirAdmin, (req, res) => {
    res.json({ usuarios: listarUsuariosRecoleccion() });
  });

  router.post("/api/recoleccion-usuarios", requerirSesion, requerirAdmin, jsonParser, (req, res) => {
    try {
      const usuario = typeof req.body?.usuario === "string" ? req.body.usuario.trim().toLowerCase() : "";
      if (!/^[a-z0-9._-]{3,30}$/.test(usuario)) {
        return res.status(400).json({ error: "El usuario debe tener 3 a 30 caracteres: letras, números, punto, guion o guion bajo." });
      }
      const admin = getAdmin();
      if (admin?.user && usuario === String(admin.user).toLowerCase()) {
        return res.status(400).json({ error: "Ese nombre de usuario está reservado." });
      }
      const v = validarUsuario(req.body, { creando: true });
      if (v.error) return res.status(400).json({ error: v.error });
      crearUsuarioRecoleccion({ usuario, nombre: v.nombre, password: v.password, permisos: v.permisos });
      res.json({ ok: true });
    } catch (err) {
      if (/UNIQUE/i.test(err.message)) return res.status(409).json({ error: "Ya existe un usuario con ese nombre." });
      res.status(500).json({ error: err.message });
    }
  });

  router.put("/api/recoleccion-usuarios/:id", requerirSesion, requerirAdmin, jsonParser, (req, res) => {
    try {
      const id = Number(req.params.id);
      const v = validarUsuario(req.body, { creando: false });
      if (!Number.isInteger(id)) return res.status(400).json({ error: "ID inválido." });
      if (v.error) return res.status(400).json({ error: v.error });
      if (!actualizarUsuarioRecoleccion(id, { nombre: v.nombre, permisos: v.permisos, password: v.password })) {
        return res.status(404).json({ error: "Usuario no encontrado." });
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete("/api/recoleccion-usuarios/:id", requerirSesion, requerirAdmin, (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ error: "ID inválido." });
      if (!eliminarUsuarioRecoleccion(id)) return res.status(404).json({ error: "Usuario no encontrado." });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = { crearRouterRecoleccion };
