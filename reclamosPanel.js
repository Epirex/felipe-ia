// ============================================================
// PANEL DE RECLAMOS — login propio por usuario (direcciones) + admin
//
// - Admin: usa ADMIN_USER / ADMIN_PASS. Ve todo, edita, elimina y administra usuarios.
// - Áreas (secretarías/direcciones): usuarios guardados en la base con contraseña
//   encriptada (scrypt). Solo ven los reclamos de sus categorías y SOLO pueden
//   cambiar el estado (+ comentario). Nunca editar ni eliminar.
// Los permisos se validan siempre en el servidor, no en la pantalla.
// ============================================================

const express = require("express");
const path    = require("path");
const crypto  = require("crypto");
const {
  ESTADOS,
  getReclamos,
  getReclamoPorId,
  guardarReclamo,
  actualizarReclamo,
  cambiarEstadoReclamo,
  eliminarReclamo,
  getEstadisticasReclamos,
  crearUsuarioReclamos,
  listarUsuariosReclamos,
  getUsuarioReclamos,
  actualizarUsuarioReclamos,
  eliminarUsuarioReclamos,
  verificarUsuarioReclamos,
  PERMISOS_AREA_DEFECTO,
  guardarSuscripcionAvisos,
  borrarSuscripcionAvisos,
} = require("./db");

// El administrador puede todo
const PERMISOS_ADMIN = Object.fromEntries(Object.keys(PERMISOS_AREA_DEFECTO).map((k) => [k, true]));
const TEXTO_PERMISO = {
  cargar: "cargar reclamos", estado: "cambiar el estado de los reclamos", editar: "editar reclamos",
  eliminar: "eliminar reclamos", excel: "descargar el Excel",
};
const { CATEGORIAS } = require("./reclamos");
const { clavePublica, avisarReclamoNuevo } = require("./avisosReclamos");

const SESION_MS = 30 * 24 * 60 * 60 * 1000; // 30 días (pensado para la app instalada en el celular)
const COOKIE = "rsid";
const MAX_FALLOS = 10;
const BLOQUEO_MS = 15 * 60 * 1000;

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

const jsonParser = express.json({ limit: "50kb" });

function crearRouterReclamos(getAdmin) {
  const router = express.Router();

  // ── Sesión: devuelve { usuario, nombre, rol, categorias, todas, permisos } o null ──
  // Para las áreas se relee el usuario de la base en cada pedido, así un cambio de
  // categorías, de permisos o un borrado del usuario tiene efecto inmediato.
  function sesionDe(req) {
    const token = leerCookie(req, COOKIE);
    const s = token && sesiones.get(token);
    if (!s) return null;
    if (Date.now() > s.exp) { sesiones.delete(token); return null; }
    if (s.rol === "admin") {
      return { usuario: s.usuario, nombre: "Administrador", rol: "admin", categorias: CATEGORIAS, todas: true, permisos: PERMISOS_ADMIN };
    }
    const u = getUsuarioReclamos(s.usuario);
    if (!u) { sesiones.delete(token); return null; }
    // "Todas las categorías": incluye las que se agreguen después de crear el usuario
    const categorias = u.todas ? CATEGORIAS : u.categorias;
    return { usuario: u.usuario, nombre: u.nombre, rol: "area", categorias, todas: u.todas, permisos: u.permisos };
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
  const veCategoria = (s, cat) => s.rol === "admin" || s.categorias.includes(cat);
  // null = todas las categorías (admin); array = solo las del área
  const categoriasVisibles = (s) => (s.rol === "admin" ? null : s.categorias);

  // ── Página (el HTML no trae datos; los datos exigen sesión) ──
  router.get("/reclamos", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(path.join(__dirname, "public", "reclamos.html"));
  });

  // ── App instalable (PWA): manifiesto y service worker ──
  // En producción el panel se publica detrás de Cloudflare en valleviejociudad.com.ar/felipe/dashboard/…
  // (y /felipe/reclamos), mientras que la raíz del dominio es otro sitio. Por eso TODAS las direcciones
  // del manifiesto son relativas: se resuelven contra la dirección del propio manifiesto y funcionan
  // igual en el dominio, en Railway directo y en local. Nunca usar rutas que empiecen con "/".
  router.get("/reclamos.webmanifest", (req, res) => {
    res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.json({
      id: "reclamos",
      name: "Reclamos · Municipalidad de Valle Viejo",
      short_name: "Reclamos",
      description: "Panel de reclamos de vecinos de la Municipalidad de Valle Viejo.",
      lang: "es-AR",
      // La app vive en /felipe/reclamos (producción) o /reclamos (local): "../reclamos" resuelve a eso.
      // El alcance es SOLO esa dirección, para no pisarse con Recolección ni con el panel principal:
      // en Android, si dos apps comparten alcance, la segunda no se deja instalar.
      start_url: "../reclamos",
      scope: "../reclamos",
      display: "standalone",
      background_color: "#f9f9ff",
      theme_color: "#ededf4",
      icons: [
        { src: "assets/reclamos-icono-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
        { src: "assets/reclamos-icono-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
        { src: "assets/reclamos-icono-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
    });
  });

  router.get("/reclamos-sw.js", (req, res) => {
    res.setHeader("Content-Type", "text/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(__dirname, "public", "reclamos-sw.js"));
  });

  // ── Login / logout / sesión ──
  router.post("/api/reclamos/login", jsonParser, (req, res) => {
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
      const u = verificarUsuarioReclamos(usuario.toLowerCase(), password);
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

  router.post("/api/reclamos/logout", (req, res) => {
    const token = leerCookie(req, COOKIE);
    if (token) sesiones.delete(token);
    poner(req, res, "", 0);
    res.json({ ok: true });
  });

  // ── Avisos de reclamos nuevos (notificaciones push) ──
  // La clave pública con la que el navegador se suscribe
  router.get("/api/reclamos/avisos/clave", requerirSesion, (req, res) => {
    const clave = clavePublica();
    if (!clave) return res.status(503).json({ error: "Los avisos no están disponibles en este servidor." });
    res.json({ clave });
  });
  // Activar (o renovar) los avisos en este dispositivo, a nombre del usuario de la sesión
  router.post("/api/reclamos/avisos", requerirSesion, jsonParser, (req, res) => {
    const b = req.body || {};
    const endpoint = String(b.endpoint || ""), p256dh = String(b.keys?.p256dh || ""), auth = String(b.keys?.auth || "");
    const b64 = /^[A-Za-z0-9_-]{8,200}=*$/;
    if (!/^https:\/\/\S{10,1000}$/.test(endpoint) || !b64.test(p256dh) || !b64.test(auth)) {
      return res.status(400).json({ error: "Datos de aviso inválidos." });
    }
    guardarSuscripcionAvisos({ endpoint, p256dh, auth, usuario: req.sesion.usuario, rol: req.sesion.rol });
    res.json({ ok: true });
  });
  // Desactivar los avisos de este dispositivo (también al salir de la sesión). Sin sesión a propósito:
  // al cerrar sesión la cookie ya puede no estar, y la dirección del dispositivo solo la conoce él.
  router.delete("/api/reclamos/avisos", jsonParser, (req, res) => {
    const endpoint = String(req.body?.endpoint || "");
    if (endpoint) borrarSuscripcionAvisos(endpoint);
    res.json({ ok: true });
  });

  router.get("/api/reclamos/sesion", requerirSesion, (req, res) => {
    const { usuario, nombre, rol, categorias, todas, permisos } = req.sesion;
    res.json({ usuario, nombre, rol, categorias, todas, permisos });
  });

  // ── Reclamos ──
  router.get("/api/reclamos", requerirSesion, (req, res) => {
    try {
      const cats = categoriasVisibles(req.sesion);
      res.json({
        reclamos: getReclamos(5000, cats),
        stats: getEstadisticasReclamos(cats),
        categorias: CATEGORIAS,
        estados: ESTADOS,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Cargar un reclamo a mano (el ciudadano prefiere hablar con una persona): admin y áreas.
  // Las áreas solo pueden cargarlo en sus propias categorías.
  router.post("/api/reclamos", requerirSesion, requerirPermiso("cargar"), jsonParser, (req, res) => {
    try {
      const b = req.body || {};
      const limpiar = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
      const datos = {
        nombre:    limpiar(b.nombre, 100),
        dni:       limpiar(b.dni, 20).replace(/[.\s-]/g, ""),
        domicilio: limpiar(b.domicilio, 200),
        categoria: limpiar(b.categoria, 50),
        detalle:   limpiar(b.detalle, 2000),
        telefono:  limpiar(b.telefono, 30),
      };
      if (datos.nombre.length < 3 || !datos.domicilio || datos.detalle.length < 10) {
        return res.status(400).json({ error: "Nombre, domicilio y detalle (mín. 10 caracteres) son obligatorios." });
      }
      if (!/^\d{7,8}$/.test(datos.dni)) return res.status(400).json({ error: "El DNI debe tener 7 u 8 números." });
      if (!CATEGORIAS.includes(datos.categoria)) return res.status(400).json({ error: "Categoría inválida." });
      if (req.sesion.rol !== "admin" && !req.sesion.categorias.includes(datos.categoria)) {
        return res.status(403).json({ error: "No podés cargar reclamos de esa categoría." });
      }
      const numero = guardarReclamo({ ...datos, viaAudio: false, cargadoPor: req.sesion.nombre });
      avisarReclamoNuevo({ numero, categoria: datos.categoria, cargadoPor: req.sesion.nombre }, req.sesion.usuario);
      res.json({ ok: true, numero });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Cambiar estado + comentario: admin y áreas con permiso (solo sobre sus categorías)
  router.patch("/api/reclamos/:id/estado", requerirSesion, requerirPermiso("estado"), jsonParser, (req, res) => {
    try {
      const id = Number(req.params.id);
      const estado = req.body?.estado;
      const respuesta = typeof req.body?.respuesta === "string" ? req.body.respuesta.trim().slice(0, 500) : "";
      // Categoría opcional: cualquier área puede derivar el reclamo a otra categoría (aunque no sea suya)
      const categoria = typeof req.body?.categoria === "string" && req.body.categoria ? req.body.categoria : null;
      if (!Number.isInteger(id) || !ESTADOS.includes(estado) || (categoria && !CATEGORIAS.includes(categoria))) {
        return res.status(400).json({ error: "Datos inválidos." });
      }
      const r = getReclamoPorId(id);
      // 404 (y no 403) si no le corresponde, para no revelar reclamos de otras áreas
      if (!r || (req.sesion.rol !== "admin" && !req.sesion.categorias.includes(r.categoria))) {
        return res.status(404).json({ error: "Reclamo no encontrado." });
      }
      const derivado = categoria && categoria !== r.categoria;
      cambiarEstadoReclamo(id, { estado, respuesta, por: req.sesion.nombre, categoria: derivado ? categoria : null });
      res.json({ ok: true, derivado: Boolean(derivado) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Editar datos del reclamo: admin y áreas con permiso (solo dentro de sus categorías)
  router.put("/api/reclamos/:id", requerirSesion, requerirPermiso("editar"), jsonParser, (req, res) => {
    try {
      const id = Number(req.params.id);
      const b = req.body || {};
      const limpiar = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
      const datos = {
        nombre:    limpiar(b.nombre, 100),
        dni:       limpiar(b.dni, 20),
        domicilio: limpiar(b.domicilio, 200),
        categoria: limpiar(b.categoria, 50),
        detalle:   limpiar(b.detalle, 2000),
        telefono:  limpiar(b.telefono, 30),
      };
      if (!Number.isInteger(id) || !datos.nombre || !datos.dni || !datos.domicilio || !datos.detalle) {
        return res.status(400).json({ error: "Nombre, DNI, domicilio y detalle son obligatorios." });
      }
      if (!CATEGORIAS.includes(datos.categoria)) return res.status(400).json({ error: "Categoría inválida." });
      const r = getReclamoPorId(id);
      if (!r || !veCategoria(req.sesion, r.categoria)) return res.status(404).json({ error: "Reclamo no encontrado." });
      if (!veCategoria(req.sesion, datos.categoria)) return res.status(403).json({ error: "No podés pasar el reclamo a una categoría que no es de tu área." });
      if (!actualizarReclamo(id, datos)) return res.status(404).json({ error: "Reclamo no encontrado." });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Eliminar: admin y áreas con permiso (solo dentro de sus categorías)
  router.delete("/api/reclamos/:id", requerirSesion, requerirPermiso("eliminar"), (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ error: "ID inválido." });
      const r = getReclamoPorId(id);
      if (!r || !veCategoria(req.sesion, r.categoria)) return res.status(404).json({ error: "Reclamo no encontrado." });
      if (!eliminarReclamo(id)) return res.status(404).json({ error: "Reclamo no encontrado." });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Excel (cada usuario baja solo lo suyo) ──
  router.get("/api/export/reclamos.xlsx", requerirSesion, requerirPermiso("excel"), async (req, res) => {
    try {
      const ExcelJS = require("exceljs");
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("Reclamos");
      ws.columns = [
        { header: "N° de reclamo",        key: "numero",    width: 14 },
        { header: "Fecha y hora",        key: "fecha",     width: 20 },
        { header: "Estado",              key: "estado",    width: 13 },
        { header: "Categoría",           key: "categoria", width: 20 },
        { header: "Categoría anterior",  key: "categoria_anterior", width: 20 },
        { header: "Nombre completo",     key: "nombre",    width: 30 },
        { header: "DNI",                 key: "dni",       width: 14 },
        { header: "Domicilio / lugar",   key: "domicilio", width: 35 },
        { header: "Detalle del reclamo", key: "detalle",   width: 70 },
        { header: "Respuesta del área",  key: "respuesta", width: 45 },
        { header: "Teléfono",            key: "telefono",  width: 18 },
        { header: "Vía",                 key: "via",       width: 10 },
      ];
      ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
      ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF00658E" } };
      ws.views = [{ state: "frozen", ySplit: 1 }];

      for (const r of getReclamos(5000, categoriasVisibles(req.sesion))) {
        // Todo se guarda como texto: ExcelJS no interpreta fórmulas en strings (sin riesgo de inyección)
        ws.addRow({
          numero: r.numero, fecha: r.fecha, estado: r.estado, categoria: r.categoria, categoria_anterior: r.categoria_anterior || "", nombre: r.nombre,
          dni: String(r.dni), domicilio: r.domicilio, detalle: r.detalle, respuesta: r.respuesta || "",
          telefono: r.telefono ? String(r.telefono) : "", via: r.cargado_por ? "Funcionario" : (r.via_audio ? "Audio" : "Texto"),
        });
      }
      ws.eachRow((row) => { row.alignment = { vertical: "top", wrapText: true }; });

      const fechaHoy = new Date().toISOString().slice(0, 10);
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", `attachment; filename="reclamos-${fechaHoy}.xlsx"`);
      const buffer = await wb.xlsx.writeBuffer();
      res.send(Buffer.from(buffer));
    } catch (err) {
      res.status(500).send("Error al generar Excel: " + err.message);
    }
  });

  // ── Administración de usuarios (SOLO admin) ──
  function validarUsuario(b, { creando }) {
    const nombre = typeof b?.nombre === "string" ? b.nombre.trim() : "";
    const password = typeof b?.password === "string" ? b.password : "";
    const todas = b?.todas === true;
    // Categorías que ya no existen (renombradas o quitadas) se descartan sin dar error
    const categorias = Array.isArray(b?.categorias) ? [...new Set(b.categorias)].filter((c) => CATEGORIAS.includes(c)) : [];
    const p = b?.permisos && typeof b.permisos === "object" ? b.permisos : {};
    const permisos = Object.fromEntries(Object.keys(PERMISOS_AREA_DEFECTO).map((k) => [k, p[k] === true]));
    if (nombre.length < 2 || nombre.length > 80) return { error: "El nombre del área debe tener entre 2 y 80 caracteres." };
    if (!todas && !categorias.length) return { error: "Elegí al menos una categoría o marcá «Todas las categorías»." };
    if ((creando || password) && (password.length < 8 || password.length > 100)) return { error: "La contraseña debe tener entre 8 y 100 caracteres." };
    return { nombre, password, categorias: todas ? [] : categorias, todas, permisos };
  }

  router.get("/api/reclamos-usuarios", requerirSesion, requerirAdmin, (req, res) => {
    res.json({ usuarios: listarUsuariosReclamos() });
  });

  router.post("/api/reclamos-usuarios", requerirSesion, requerirAdmin, jsonParser, (req, res) => {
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
      crearUsuarioReclamos({ usuario, nombre: v.nombre, password: v.password, categorias: v.categorias, todas: v.todas, permisos: v.permisos });
      res.json({ ok: true });
    } catch (err) {
      if (/UNIQUE/i.test(err.message)) return res.status(409).json({ error: "Ya existe un usuario con ese nombre." });
      res.status(500).json({ error: err.message });
    }
  });

  router.put("/api/reclamos-usuarios/:id", requerirSesion, requerirAdmin, jsonParser, (req, res) => {
    try {
      const id = Number(req.params.id);
      const v = validarUsuario(req.body, { creando: false });
      if (!Number.isInteger(id)) return res.status(400).json({ error: "ID inválido." });
      if (v.error) return res.status(400).json({ error: v.error });
      if (!actualizarUsuarioReclamos(id, { nombre: v.nombre, categorias: v.categorias, todas: v.todas, permisos: v.permisos, password: v.password })) {
        return res.status(404).json({ error: "Usuario no encontrado." });
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Las contraseñas se guardan encriptadas (scrypt) y NO se pueden leer, ni siquiera el admin:
  // para cambiarla, el admin escribe una nueva al editar el usuario.

  router.delete("/api/reclamos-usuarios/:id", requerirSesion, requerirAdmin, (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ error: "ID inválido." });
      if (!eliminarUsuarioReclamos(id)) return res.status(404).json({ error: "Usuario no encontrado." });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = { crearRouterReclamos };
