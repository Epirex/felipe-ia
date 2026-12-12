// ============================================================
// CAPA DE BASE DE DATOS — SQLite (node:sqlite, incluido en Node.js v22+)
// Guarda cada mensaje que llega al bot para estadísticas.
// No requiere dependencias externas ni compilación nativa.
// ============================================================

const { DatabaseSync } = require("node:sqlite");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// La carpeta "data/" almacena el archivo .db
// En Railway debe estar en un volumen persistente montado en /app/data
const DB_DIR = process.env.DB_PATH
  ? path.dirname(process.env.DB_PATH)
  : path.join(__dirname, "data");
const DB_FILE = process.env.DB_PATH || path.join(__dirname, "data", "bot.db");

// Crear carpeta si no existe
fs.mkdirSync(DB_DIR, { recursive: true });

const db = new DatabaseSync(DB_FILE);

// ── Crear tablas e índices ────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS mensajes (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    fecha         TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    usuario_hash  TEXT    NOT NULL,
    pregunta      TEXT    NOT NULL,
    faq_disparada TEXT,
    respondido    INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX IF NOT EXISTS idx_fecha   ON mensajes(fecha);
  CREATE INDEX IF NOT EXISTS idx_faq     ON mensajes(faq_disparada);
  CREATE INDEX IF NOT EXISTS idx_usuario ON mensajes(usuario_hash);

  -- Felipe ya no publica estados automáticos: se borra la tabla de números que se usaba para eso.
  DROP TABLE IF EXISTS contactos;

  CREATE TABLE IF NOT EXISTS reclamos (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    fecha      TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    nombre     TEXT    NOT NULL,
    dni        TEXT    NOT NULL,
    domicilio  TEXT    NOT NULL,
    detalle    TEXT    NOT NULL,
    telefono   TEXT,
    via_audio  INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_reclamos_fecha ON reclamos(fecha);
`);

// Migración: agregar la columna "categoria" a bases que ya tenían la tabla reclamos
if (!db.prepare("PRAGMA table_info(reclamos)").all().some((c) => c.name === "categoria")) {
  db.exec("ALTER TABLE reclamos ADD COLUMN categoria TEXT NOT NULL DEFAULT 'Otro'");
}

// Migración: estado de seguimiento del reclamo (los ya cargados quedan "Pendiente")
{
  const cols = db.prepare("PRAGMA table_info(reclamos)").all().map((c) => c.name);
  if (!cols.includes("estado"))       db.exec("ALTER TABLE reclamos ADD COLUMN estado TEXT NOT NULL DEFAULT 'Pendiente'");
  if (!cols.includes("respuesta"))    db.exec("ALTER TABLE reclamos ADD COLUMN respuesta TEXT");
  if (!cols.includes("estado_fecha")) db.exec("ALTER TABLE reclamos ADD COLUMN estado_fecha TEXT");
  if (!cols.includes("estado_por"))   db.exec("ALTER TABLE reclamos ADD COLUMN estado_por TEXT");
  if (!cols.includes("cargado_por"))  db.exec("ALTER TABLE reclamos ADD COLUMN cargado_por TEXT"); // NULL = cargado por Felipe (chat)
  // Cuántas veces el vecino consultó el estado por WhatsApp (número + DNI correctos) y cuándo fue la última
  if (!cols.includes("consultas"))       db.exec("ALTER TABLE reclamos ADD COLUMN consultas INTEGER NOT NULL DEFAULT 0");
  if (!cols.includes("ultima_consulta")) db.exec("ALTER TABLE reclamos ADD COLUMN ultima_consulta TEXT");
}

// Migración: número de reclamo público (aleatorio de 4 dígitos, único) para que el ciudadano consulte.
// El "id" interno sigue siendo correlativo y no se muestra.
function generarNumeroReclamo() {
  const existe = db.prepare("SELECT 1 FROM reclamos WHERE numero = ?");
  for (let i = 0; i < 200; i++) {
    const n = crypto.randomInt(1000, 10000);
    if (!existe.get(n)) return n;
  }
  // Si los 4 dígitos se agotaron (casi 9000 reclamos), pasar a 5 dígitos
  for (;;) {
    const n = crypto.randomInt(10000, 100000);
    if (!existe.get(n)) return n;
  }
}
{
  if (!db.prepare("PRAGMA table_info(reclamos)").all().some((c) => c.name === "numero")) {
    db.exec("ALTER TABLE reclamos ADD COLUMN numero INTEGER");
  }
  const sinNumero = db.prepare("SELECT id FROM reclamos WHERE numero IS NULL").all();
  const asignar = db.prepare("UPDATE reclamos SET numero = ? WHERE id = ?");
  for (const r of sinNumero) asignar.run(generarNumeroReclamo(), r.id);
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_reclamos_numero ON reclamos(numero)");
}

// Usuarios del panel de reclamos (direcciones/secretarías). El admin NO está acá: usa ADMIN_USER/ADMIN_PASS.
db.exec(`
  CREATE TABLE IF NOT EXISTS usuarios_reclamos (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario     TEXT    NOT NULL UNIQUE,
    nombre      TEXT    NOT NULL,
    pass_hash   TEXT    NOT NULL,
    pass_salt   TEXT    NOT NULL,
    categorias  TEXT    NOT NULL DEFAULT '[]',
    creado      TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
  );
`);

// Migración (diciembre 2026): permisos por usuario.
// - todas = 1: ve todas las categorías, incluidas las que se agreguen en el futuro.
// - permisos: JSON con las acciones permitidas. NULL = los permisos de siempre (PERMISOS_AREA_DEFECTO),
//   así los usuarios ya creados siguen pudiendo hacer exactamente lo mismo que antes.
{
  const cols = db.prepare("PRAGMA table_info(usuarios_reclamos)").all().map((c) => c.name);
  if (!cols.includes("todas")) db.exec("ALTER TABLE usuarios_reclamos ADD COLUMN todas INTEGER NOT NULL DEFAULT 0");
  if (!cols.includes("permisos")) db.exec("ALTER TABLE usuarios_reclamos ADD COLUMN permisos TEXT");
}

// Avisos de reclamos nuevos (notificaciones push de la app de reclamos).
// Cada fila es un dispositivo (celular o compu) de un usuario del panel. Las categorías NO se guardan acá:
// se leen del usuario al momento de avisar, así un cambio de permisos se respeta al instante.
// "config" guarda valores internos, como las claves VAPID con las que el servidor firma los avisos.
db.exec(`
  CREATE TABLE IF NOT EXISTS avisos_suscripciones (
    endpoint  TEXT PRIMARY KEY,
    p256dh    TEXT NOT NULL,
    auth      TEXT NOT NULL,
    usuario   TEXT NOT NULL,
    rol       TEXT NOT NULL,
    creado    TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );
  CREATE TABLE IF NOT EXISTS config (
    clave  TEXT PRIMARY KEY,
    valor  TEXT NOT NULL
  );
`);

// Migración: categorías renombradas o unificadas (diciembre 2026). Cambia el nombre en los reclamos ya
// cargados y en los permisos de cada usuario de área, para que cada área siga viendo lo mismo.
// El nombre viejo de cada reclamo queda guardado en "categoria_anterior" (no se pierde, p. ej., qué era
// alumbrado y qué era bacheo dentro de "Obras públicas"). Es idempotente: si ya se aplicó, no cambia nada.
// Una categoría dividida en varias se escribe como lista: los reclamos ya cargados pasan a la PRIMERA y los
// usuarios que la tenían reciben TODAS (p. ej. Servicios públicos sigue viendo luminaria y recolección).
const RENOMBRES_CATEGORIAS = {
  "Salud":             "Secretaría de Salud",
  "Recolección":       "Servicios públicos (Recolección)",
  // Diciembre 2026: Servicios públicos se divide en dos. Lo cargado hasta ahora era recolección.
  "Servicios públicos": ["Servicios públicos (Recolección)", "Servicios públicos (Luminaria)"],
  "Alumbrado público": "Obras públicas",
  "Cloacas":           "Obras públicas",
  "Bacheo":            "Obras públicas",
  "Obra pública":      "Obras públicas",
};
{
  if (!db.prepare("PRAGMA table_info(reclamos)").all().some((c) => c.name === "categoria_anterior")) {
    db.exec("ALTER TABLE reclamos ADD COLUMN categoria_anterior TEXT");
  }
  const renombrarReclamos = db.prepare(
    "UPDATE reclamos SET categoria_anterior = COALESCE(categoria_anterior, categoria), categoria = ? WHERE categoria = ?"
  );
  const actualizarPermisos = db.prepare("UPDATE usuarios_reclamos SET categorias = ? WHERE id = ?");
  db.exec("BEGIN");
  try {
    let reclamosMovidos = 0, usuariosMovidos = 0;
    for (const [vieja, nueva] of Object.entries(RENOMBRES_CATEGORIAS)) {
      reclamosMovidos += renombrarReclamos.run([].concat(nueva)[0], vieja).changes;
    }
    for (const u of db.prepare("SELECT id, categorias FROM usuarios_reclamos").all()) {
      let cats;
      try { cats = JSON.parse(u.categorias || "[]"); } catch { continue; }
      if (!Array.isArray(cats) || !cats.some((c) => c in RENOMBRES_CATEGORIAS)) continue;
      const nuevas = [...new Set(cats.flatMap((c) => RENOMBRES_CATEGORIAS[c] || c))];
      actualizarPermisos.run(JSON.stringify(nuevas), u.id);
      usuariosMovidos++;
    }
    db.exec("COMMIT");
    if (reclamosMovidos || usuariosMovidos) {
      console.log(`[DB] Categorías actualizadas: ${reclamosMovidos} reclamos y ${usuariosMovidos} usuarios de área pasaron a los nombres nuevos.`);
    }
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

const ESTADOS = ["Pendiente", "En curso", "Resuelto", "Rechazado"];

// ── Alertas de salud mental ───────────────────────────────────
// Cuando un vecino dispara la respuesta de salud mental se guarda acá su teléfono
// para que el municipio pueda contactarlo. NO se guarda el texto del mensaje.
db.exec(`
  CREATE TABLE IF NOT EXISTS alertas_salud_mental (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    fecha     TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    telefono  TEXT    NOT NULL,
    es_lid    INTEGER NOT NULL DEFAULT 0,
    veces     INTEGER NOT NULL DEFAULT 1,
    atendida  INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_alertas_sm ON alertas_salud_mental(atendida, fecha);
`);

// Si ya hay una alerta pendiente de ese teléfono, la actualiza (fecha + contador) en vez de duplicarla.
function registrarAlertaSaludMental(telefono, esLid = false) {
  const pendiente = db.prepare(
    "SELECT id FROM alertas_salud_mental WHERE telefono = ? AND atendida = 0"
  ).get(telefono);
  if (pendiente) {
    db.prepare(
      "UPDATE alertas_salud_mental SET veces = veces + 1, fecha = datetime('now', 'localtime') WHERE id = ?"
    ).run(pendiente.id);
    return pendiente.id;
  }
  const r = db.prepare(
    "INSERT INTO alertas_salud_mental (telefono, es_lid) VALUES (?, ?)"
  ).run(telefono, esLid ? 1 : 0);
  return Number(r.lastInsertRowid);
}

// Migración: fecha en que se marcó como atendida (el historial se conserva)
if (!db.prepare("PRAGMA table_info(alertas_salud_mental)").all().some((c) => c.name === "fecha_atencion")) {
  db.exec("ALTER TABLE alertas_salud_mental ADD COLUMN fecha_atencion TEXT");
}

// Devuelve pendientes primero y luego las atendidas más recientes (historial, nunca se borran).
function getAlertasSaludMental(limiteAtendidas = 30) {
  const pendientes = db.prepare(
    "SELECT id, fecha, telefono, es_lid, veces, atendida, fecha_atencion FROM alertas_salud_mental WHERE atendida = 0 ORDER BY fecha DESC"
  ).all();
  const atendidas = db.prepare(
    "SELECT id, fecha, telefono, es_lid, veces, atendida, fecha_atencion FROM alertas_salud_mental WHERE atendida = 1 ORDER BY COALESCE(fecha_atencion, fecha) DESC LIMIT ?"
  ).all(limiteAtendidas);
  return [...pendientes, ...atendidas];
}

function atenderAlertaSaludMental(id) {
  db.prepare("UPDATE alertas_salud_mental SET atendida = 1, fecha_atencion = datetime('now', 'localtime') WHERE id = ?").run(id);
}

function reabrirAlertaSaludMental(id) {
  db.prepare("UPDATE alertas_salud_mental SET atendida = 0, fecha_atencion = NULL WHERE id = ?").run(id);
}
// ── Alertas de violencia de género ────────────────────────────
// Misma mecánica que salud mental: se guarda solo el teléfono (NO el texto del mensaje).
db.exec(`
  CREATE TABLE IF NOT EXISTS alertas_violencia_genero (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    fecha          TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
    telefono       TEXT    NOT NULL,
    es_lid         INTEGER NOT NULL DEFAULT 0,
    veces          INTEGER NOT NULL DEFAULT 1,
    atendida       INTEGER NOT NULL DEFAULT 0,
    fecha_atencion TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_alertas_vg ON alertas_violencia_genero(atendida, fecha);
`);

function registrarAlertaViolenciaGenero(telefono, esLid = false) {
  const pendiente = db.prepare(
    "SELECT id FROM alertas_violencia_genero WHERE telefono = ? AND atendida = 0"
  ).get(telefono);
  if (pendiente) {
    db.prepare(
      "UPDATE alertas_violencia_genero SET veces = veces + 1, fecha = datetime('now', 'localtime') WHERE id = ?"
    ).run(pendiente.id);
    return pendiente.id;
  }
  const r = db.prepare(
    "INSERT INTO alertas_violencia_genero (telefono, es_lid) VALUES (?, ?)"
  ).run(telefono, esLid ? 1 : 0);
  return Number(r.lastInsertRowid);
}

function getAlertasViolenciaGenero(limiteAtendidas = 30) {
  const cols = "id, fecha, telefono, es_lid, veces, atendida, fecha_atencion";
  const pendientes = db.prepare(
    `SELECT ${cols} FROM alertas_violencia_genero WHERE atendida = 0 ORDER BY fecha DESC`
  ).all();
  const atendidas = db.prepare(
    `SELECT ${cols} FROM alertas_violencia_genero WHERE atendida = 1 ORDER BY COALESCE(fecha_atencion, fecha) DESC LIMIT ?`
  ).all(limiteAtendidas);
  return [...pendientes, ...atendidas];
}

function atenderAlertaViolenciaGenero(id) {
  db.prepare("UPDATE alertas_violencia_genero SET atendida = 1, fecha_atencion = datetime('now', 'localtime') WHERE id = ?").run(id);
}

function reabrirAlertaViolenciaGenero(id) {
  db.prepare("UPDATE alertas_violencia_genero SET atendida = 0, fecha_atencion = NULL WHERE id = ?").run(id);
}
// ── Privacidad: hashear el JID del usuario ────────────────────
// Se guarda solo los primeros 16 caracteres del hash SHA-256.
// Permite contar usuarios únicos sin guardar números de teléfono.
function hashUsuario(jid) {
  return crypto.createHash("sha256").update(jid).digest("hex").slice(0, 16);
}



function registrarMensaje({ jid, pregunta, faqDisparada, respondido }) {
  db.prepare(`
    INSERT INTO mensajes (usuario_hash, pregunta, faq_disparada, respondido)
    VALUES (?, ?, ?, ?)
  `).run(
    hashUsuario(jid),
    pregunta.slice(0, 500),   // limitar largo por seguridad
    faqDisparada || null,
    respondido ? 1 : 0
  );
}

// ── Consultas de estadísticas ─────────────────────────────────

function getResumenTotal() {
  const total     = db.prepare("SELECT COUNT(*) as n FROM mensajes").get().n;
  const sinResp   = db.prepare("SELECT COUNT(*) as n FROM mensajes WHERE respondido = 0").get().n;
  const usuarios  = db.prepare("SELECT COUNT(DISTINCT usuario_hash) as n FROM mensajes").get().n;
  const audios    = db.prepare("SELECT COUNT(*) as n FROM mensajes WHERE pregunta LIKE '🎙️%'").get().n;
  const hoy       = db.prepare("SELECT COUNT(*) as n FROM mensajes WHERE date(fecha) = date('now','localtime')").get().n;
  const semana    = db.prepare("SELECT COUNT(*) as n FROM mensajes WHERE date(fecha) >= date('now','localtime','-7 days')").get().n;
  const mes       = db.prepare("SELECT COUNT(*) as n FROM mensajes WHERE strftime('%Y-%m',fecha) = strftime('%Y-%m','now','localtime')").get().n;
  const anio      = db.prepare("SELECT COUNT(*) as n FROM mensajes WHERE strftime('%Y',fecha) = strftime('%Y','now','localtime')").get().n;

  return { totalMensajes: total, sinRespuesta: sinResp, usuariosUnicos: usuarios, audios, hoy, estaSemana: semana, esteMes: mes, esteAnio: anio };
}

function getMensajesPorDia(dias = 30) {
  return db.prepare(`
    SELECT date(fecha) as dia, COUNT(*) as total
    FROM mensajes
    WHERE date(fecha) >= date('now','localtime',?)
    GROUP BY dia ORDER BY dia ASC
  `).all(`-${dias} days`);
}

function getMensajesPorSemana(semanas = 12) {
  return db.prepare(`
    SELECT strftime('%Y-W%W', fecha) as semana, COUNT(*) as total
    FROM mensajes
    WHERE date(fecha) >= date('now','localtime',?)
    GROUP BY semana ORDER BY semana ASC
  `).all(`-${semanas * 7} days`);
}

function getMensajesPorMes(meses = 12) {
  return db.prepare(`
    SELECT strftime('%Y-%m', fecha) as mes, COUNT(*) as total
    FROM mensajes
    WHERE date(fecha) >= date('now','localtime',?)
    GROUP BY mes ORDER BY mes ASC
  `).all(`-${meses} months`);
}

function getMensajesPorHora() {
  const filas = db.prepare(`
    SELECT CAST(strftime('%H', fecha) AS INTEGER) as hora, COUNT(*) as total
    FROM mensajes
    GROUP BY hora ORDER BY hora ASC
  `).all();
  const mapa = new Map(filas.map(f => [f.hora, f.total]));
  return Array.from({ length: 24 }, (_, h) => ({
    hora: `${String(h).padStart(2, "0")}:00`,
    total: mapa.get(h) || 0,
  }));
}

function getDistribucionTipos() {
  const municipales = db.prepare(`
    SELECT COUNT(*) as n FROM mensajes
    WHERE respondido != 0
      AND faq_disparada IS NOT NULL
      AND faq_disparada NOT IN ('bienvenida', 'volver', 'nombre', 'media_sin_texto')
      AND faq_disparada NOT LIKE 'charla:%'
  `).get().n;

  const menu = db.prepare(`
    SELECT COUNT(*) as n FROM mensajes
    WHERE faq_disparada IN ('bienvenida', 'volver')
  `).get().n;

  const charla = db.prepare(`
    SELECT COUNT(*) as n FROM mensajes
    WHERE faq_disparada LIKE 'charla:%' OR faq_disparada = 'nombre'
  `).get().n;

  const sinRespuesta = db.prepare(`
    SELECT COUNT(*) as n FROM mensajes
    WHERE respondido = 0
  `).get().n;

  return { municipales, menu, charla, sinRespuesta };
}

function getTopFaqs(limit = 12) {
  return db.prepare(`
    SELECT faq_disparada, COUNT(*) as total
    FROM mensajes
    WHERE faq_disparada IS NOT NULL
      AND faq_disparada NOT IN ('bienvenida', 'volver', 'nombre', 'media_sin_texto')
      AND faq_disparada NOT LIKE 'charla:%'
    GROUP BY faq_disparada
    ORDER BY total DESC
    LIMIT ?
  `).all(limit);
}

function getNoRespondidos(limit = 20) {
  return db.prepare(`
    SELECT MIN(pregunta) as pregunta, COUNT(*) as total, MAX(fecha) as ultima_fecha
    FROM mensajes
    WHERE respondido = 0
    GROUP BY lower(trim(pregunta))
    ORDER BY total DESC, ultima_fecha DESC
    LIMIT ?
  `).all(limit);
}

function descartarNoRespondida(pregunta) {
  return db.prepare(`
    UPDATE mensajes
    SET respondido = 2
    WHERE respondido = 0 AND lower(trim(pregunta)) = lower(trim(?))
  `).run(pregunta);
}

function descartarTodasNoRespondidas() {
  return db.prepare(`
    UPDATE mensajes
    SET respondido = 2
    WHERE respondido = 0
  `).run();
}

function getUltimosMensajes(limit = 20) {
  return db.prepare(`
    SELECT id, fecha, usuario_hash, pregunta, faq_disparada, respondido
    FROM mensajes
    ORDER BY id DESC
    LIMIT ?
  `).all(limit);
}

function getMensajesParaCsv(limit = 5000) {
  return db.prepare(`
    SELECT id, fecha, usuario_hash, pregunta, faq_disparada, respondido
    FROM mensajes
    ORDER BY id DESC
    LIMIT ?
  `).all(limit);
}

function getMensajesPorPeriodo() {
  return {
    porDia:    getMensajesPorDia(30),
    porSemana: getMensajesPorSemana(12),
    porMes:    getMensajesPorMes(12),
    porHora:   getMensajesPorHora(),
  };
}

// ── Reclamos ──────────────────────────────────────────────────
// Se guardan con los datos reales que el ciudadano brinda (nombre, DNI, teléfono).
// Devuelve el número de reclamo (aleatorio de 4 dígitos) asignado.
function guardarReclamo({ nombre, dni, domicilio, categoria, detalle, telefono, viaAudio, cargadoPor }) {
  const numero = generarNumeroReclamo();
  db.prepare(`
    INSERT INTO reclamos (numero, nombre, dni, domicilio, categoria, detalle, telefono, via_audio, cargado_por)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(numero, nombre, dni, domicilio, categoria || "Otro", detalle, telefono || null, viaAudio ? 1 : 0, cargadoPor || null);
  return numero;
}

// `categorias`: null = todas; array = solo esas (array vacío = ninguna).
function filtroCategorias(categorias, prefijo = "WHERE") {
  if (!Array.isArray(categorias)) return { sql: "", params: [] };
  if (!categorias.length) return { sql: `${prefijo} 0`, params: [] };
  return { sql: `${prefijo} categoria IN (${categorias.map(() => "?").join(",")})`, params: categorias };
}

function getReclamos(limit = 5000, categorias = null) {
  const f = filtroCategorias(categorias);
  return db.prepare(`
    SELECT id, numero, fecha, nombre, dni, domicilio, categoria, detalle, telefono, via_audio,
           estado, respuesta, estado_fecha, estado_por, cargado_por, categoria_anterior, consultas, ultima_consulta
    FROM reclamos
    ${f.sql}
    ORDER BY id DESC
    LIMIT ?
  `).all(...f.params, limit);
}

// Búsqueda por el número público que conoce el ciudadano
function getReclamoPorNumero(numero) {
  return db.prepare(`
    SELECT id, numero, fecha, nombre, dni, domicilio, categoria, detalle, telefono, via_audio,
           estado, respuesta, estado_fecha, estado_por, cargado_por, categoria_anterior, consultas, ultima_consulta
    FROM reclamos WHERE numero = ?
  `).get(numero) || null;
}

function getReclamoPorId(id) {
  return db.prepare(`
    SELECT id, numero, fecha, nombre, dni, domicilio, categoria, detalle, telefono, via_audio,
           estado, respuesta, estado_fecha, estado_por, cargado_por, categoria_anterior, consultas, ultima_consulta
    FROM reclamos WHERE id = ?
  `).get(id) || null;
}

// El vecino consultó el estado de su reclamo por WhatsApp (solo se llama si el número y el DNI coinciden)
function registrarConsultaReclamo(id) {
  db.prepare(`
    UPDATE reclamos SET consultas = consultas + 1, ultima_consulta = datetime('now', 'localtime') WHERE id = ?
  `).run(id);
}

// Devuelve true si se modificó algún reclamo
function actualizarReclamo(id, { nombre, dni, domicilio, categoria, detalle, telefono }) {
  const r = db.prepare(`
    UPDATE reclamos
    SET nombre = ?, dni = ?, domicilio = ?, detalle = ?, telefono = ?,
        -- Si se le cambia la categoría a mano, el nombre que tenía antes de la migración ya no aplica
        categoria_anterior = CASE WHEN categoria = ? THEN categoria_anterior ELSE NULL END,
        categoria = ?
    WHERE id = ?
  `).run(nombre, dni, domicilio, detalle, telefono || null, categoria, categoria, id);
  return r.changes > 0;
}

// Cambia estado y comentario (lo que ve el ciudadano). `por` = quién lo hizo.
// `categoria` (opcional): si viene, también recategoriza el reclamo (p. ej. para derivarlo a otra área).
function cambiarEstadoReclamo(id, { estado, respuesta, por, categoria = null }) {
  const r = db.prepare(`
    UPDATE reclamos
    SET estado = @estado, respuesta = @respuesta, estado_fecha = datetime('now', 'localtime'), estado_por = @por,
        -- Igual que en actualizarReclamo: si cambia la categoría, el nombre previo a la migración ya no aplica
        categoria_anterior = CASE WHEN @cat IS NULL OR categoria = @cat THEN categoria_anterior ELSE NULL END,
        categoria = COALESCE(@cat, categoria)
    WHERE id = @id
  `).run({ estado, respuesta: respuesta || null, por: por || null, cat: categoria || null, id });
  return r.changes > 0;
}

function eliminarReclamo(id) {
  return db.prepare("DELETE FROM reclamos WHERE id = ?").run(id).changes > 0;
}

function getEstadisticasReclamos(categorias = null) {
  const fw = filtroCategorias(categorias, "WHERE");
  const fa = filtroCategorias(categorias, "AND");
  const cuenta = (extra) => {
    // Une la condición de categorías con la condición propia de cada métrica
    const where = extra
      ? `WHERE ${extra} ${fa.sql}`
      : fw.sql;
    return db.prepare(`SELECT COUNT(*) AS n FROM reclamos ${where}`).get(...fw.params).n;
  };
  const total  = cuenta("");
  const hoy    = cuenta("date(fecha) = date('now', 'localtime')");
  const semana = cuenta("fecha >= datetime('now', 'localtime', '-7 days')");
  const mes    = cuenta("fecha >= datetime('now', 'localtime', '-30 days')");
  const porCategoria = db.prepare(`
    SELECT categoria, COUNT(*) AS total FROM reclamos ${fw.sql} GROUP BY categoria ORDER BY total DESC
  `).all(...fw.params);
  const porEstado = db.prepare(`
    SELECT estado, COUNT(*) AS total FROM reclamos ${fw.sql} GROUP BY estado
  `).all(...fw.params);
  const porDia = db.prepare(`
    SELECT date(fecha) AS dia, COUNT(*) AS total FROM reclamos
    WHERE fecha >= datetime('now', 'localtime', '-13 days') ${fa.sql}
    GROUP BY dia ORDER BY dia
  `).all(...fa.params);
  return { total, hoy, semana, mes, porCategoria, porEstado, porDia };
}

// ── Usuarios del panel de reclamos ────────────────────────────
function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}

// Acciones que se le pueden permitir a un usuario de área (el administrador las tiene todas)
const PERMISOS_AREA_DEFECTO = { cargar: true, estado: true, editar: false, eliminar: false, excel: true };

// Deja solo las acciones conocidas y como true/false
function normalizarPermisos(p) {
  const out = {};
  for (const k of Object.keys(PERMISOS_AREA_DEFECTO)) {
    out[k] = p && typeof p[k] === "boolean" ? p[k] : PERMISOS_AREA_DEFECTO[k];
  }
  return out;
}

function limpiarUsuario(u) {
  if (!u) return null;
  let permisos = null;
  try { permisos = JSON.parse(u.permisos || "null"); } catch { permisos = null; }
  return {
    id: u.id, usuario: u.usuario, nombre: u.nombre, categorias: JSON.parse(u.categorias || "[]"),
    todas: Boolean(u.todas), permisos: normalizarPermisos(permisos), creado: u.creado,
  };
}

function crearUsuarioReclamos({ usuario, nombre, password, categorias, todas, permisos }) {
  const salt = crypto.randomBytes(16).toString("hex");
  db.prepare(`
    INSERT INTO usuarios_reclamos (usuario, nombre, pass_hash, pass_salt, categorias, todas, permisos)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(usuario, nombre, hashPassword(password, salt), salt, JSON.stringify(categorias || []),
    todas ? 1 : 0, JSON.stringify(normalizarPermisos(permisos)));
}

function listarUsuariosReclamos() {
  return db.prepare("SELECT * FROM usuarios_reclamos ORDER BY nombre COLLATE NOCASE").all().map(limpiarUsuario);
}

function getUsuarioReclamos(usuario) {
  return limpiarUsuario(db.prepare("SELECT * FROM usuarios_reclamos WHERE usuario = ?").get(usuario));
}

// `password` es opcional: si viene, se resetea la contraseña.
function actualizarUsuarioReclamos(id, { nombre, categorias, todas, permisos, password }) {
  let ok = db.prepare("UPDATE usuarios_reclamos SET nombre = ?, categorias = ?, todas = ?, permisos = ? WHERE id = ?")
    .run(nombre, JSON.stringify(categorias || []), todas ? 1 : 0, JSON.stringify(normalizarPermisos(permisos)), id).changes > 0;
  if (ok && password) {
    const salt = crypto.randomBytes(16).toString("hex");
    db.prepare("UPDATE usuarios_reclamos SET pass_hash = ?, pass_salt = ? WHERE id = ?")
      .run(hashPassword(password, salt), salt, id);
  }
  return ok;
}

function eliminarUsuarioReclamos(id) {
  return db.prepare("DELETE FROM usuarios_reclamos WHERE id = ?").run(id).changes > 0;
}

// Devuelve el usuario si las credenciales son correctas, o null.
function verificarUsuarioReclamos(usuario, password) {
  const u = db.prepare("SELECT * FROM usuarios_reclamos WHERE usuario = ?").get(usuario);
  // Hash también cuando el usuario no existe, para no revelar su existencia por tiempo de respuesta
  const salt = u ? u.pass_salt : "0".repeat(32);
  const calculado = Buffer.from(hashPassword(password, salt), "hex");
  const real = Buffer.from(u ? u.pass_hash : "0".repeat(128), "hex");
  const ok = crypto.timingSafeEqual(calculado, real) && Boolean(u);
  return ok ? limpiarUsuario(u) : null;
}

// ── Avisos (push) y configuración interna ─────────────────────
function getConfig(clave) {
  const f = db.prepare("SELECT valor FROM config WHERE clave = ?").get(clave);
  return f ? f.valor : null;
}
function setConfig(clave, valor) {
  db.prepare("INSERT INTO config (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor").run(clave, String(valor));
}
// Un mismo dispositivo (endpoint) pertenece a un solo usuario: si otro inicia sesión ahí, pasa a ser suyo
function guardarSuscripcionAvisos({ endpoint, p256dh, auth, usuario, rol }) {
  db.prepare(`
    INSERT INTO avisos_suscripciones (endpoint, p256dh, auth, usuario, rol) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, usuario = excluded.usuario, rol = excluded.rol
  `).run(endpoint, p256dh, auth, usuario, rol);
}
function borrarSuscripcionAvisos(endpoint) {
  db.prepare("DELETE FROM avisos_suscripciones WHERE endpoint = ?").run(endpoint);
}
function listarSuscripcionesAvisos() {
  return db.prepare("SELECT endpoint, p256dh, auth, usuario, rol FROM avisos_suscripciones").all();
}

// ── Estados: publicaciones del Instagram del municipio para subir a los estados de WhatsApp ──
// Felipe NO publica nada: solo baja el material y lo deja listo en el panel para compartirlo a mano.
db.exec(`
  CREATE TABLE IF NOT EXISTS estados_publicaciones (
    id           TEXT PRIMARY KEY,              -- id de la publicación en Instagram
    tipo         TEXT NOT NULL,                 -- IMAGE | VIDEO | CAROUSEL_ALBUM
    producto     TEXT,                          -- FEED | REELS
    fecha        TEXT NOT NULL,                 -- fecha de publicación en Instagram (ISO)
    enlace       TEXT,                          -- enlace a la publicación
    texto        TEXT,                          -- descripción (caption)
    fuentes      TEXT,                          -- JSON con los enlaces de descarga (vencen a los días)
    estado       TEXT NOT NULL DEFAULT 'nueva', -- nueva | publicada | descartada
    estado_fecha TEXT,
    descarga     TEXT NOT NULL DEFAULT 'pendiente', -- pendiente | lista | error
    error        TEXT,
    intentos     INTEGER NOT NULL DEFAULT 0,
    creado       TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_estados_fecha ON estados_publicaciones(fecha);
  CREATE TABLE IF NOT EXISTS estados_archivos (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    publicacion_id TEXT NOT NULL,
    orden          INTEGER NOT NULL,
    tipo           TEXT NOT NULL,   -- imagen | video
    archivo        TEXT NOT NULL,   -- nombre dentro de la carpeta de estados
    miniatura      TEXT,            -- imagen de vista previa (para los videos)
    tamano         INTEGER,
    duracion       REAL
  );
  CREATE INDEX IF NOT EXISTS idx_estados_archivos_pub ON estados_archivos(publicacion_id);
`);

const ESTADOS_PUBLICACION = ["nueva", "publicada", "descartada"];

// Devuelve true si la publicación es nueva (no estaba guardada)
function guardarPublicacionEstado({ id, tipo, producto, fecha, enlace, texto, fuentes }) {
  const r = db.prepare(`
    INSERT INTO estados_publicaciones (id, tipo, producto, fecha, enlace, texto, fuentes)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING
  `).run(id, tipo, producto || null, fecha, enlace || null, texto || null, JSON.stringify(fuentes || []));
  if (r.changes) return true;
  // Ya existía: si todavía no se pudo descargar, se renuevan los enlaces (los de Instagram vencen)
  db.prepare("UPDATE estados_publicaciones SET fuentes = ? WHERE id = ? AND descarga != 'lista'").run(JSON.stringify(fuentes || []), id);
  return false;
}
function publicacionesEstadoPendientes(maxIntentos = 3) {
  return db.prepare(`
    SELECT * FROM estados_publicaciones
    WHERE descarga = 'pendiente' OR (descarga = 'error' AND intentos < ?)
    ORDER BY fecha DESC
  `).all(maxIntentos).map((p) => ({ ...p, fuentes: JSON.parse(p.fuentes || "[]") }));
}
function marcarDescargaEstado(id, { descarga, error = null }) {
  db.prepare(`
    UPDATE estados_publicaciones
    SET descarga = ?, error = ?, intentos = intentos + CASE WHEN ? = 'error' THEN 1 ELSE 0 END
    WHERE id = ?
  `).run(descarga, error, descarga, id);
}
function guardarArchivosEstado(publicacionId, archivos) {
  db.prepare("DELETE FROM estados_archivos WHERE publicacion_id = ?").run(publicacionId);
  const ins = db.prepare(`
    INSERT INTO estados_archivos (publicacion_id, orden, tipo, archivo, miniatura, tamano, duracion)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  archivos.forEach((a, i) => ins.run(publicacionId, i, a.tipo, a.archivo, a.miniatura || null, a.tamano || null, a.duracion || null));
}
function getPublicacionesEstado(limite = 200) {
  const pubs = db.prepare(`
    SELECT id, tipo, producto, fecha, enlace, texto, estado, estado_fecha, descarga, error, intentos
    FROM estados_publicaciones ORDER BY fecha DESC LIMIT ?
  `).all(limite);
  const archivos = db.prepare("SELECT id, publicacion_id, orden, tipo, miniatura, tamano, duracion FROM estados_archivos ORDER BY orden").all();
  const porPub = new Map();
  for (const a of archivos) {
    if (!porPub.has(a.publicacion_id)) porPub.set(a.publicacion_id, []);
    porPub.get(a.publicacion_id).push({ id: a.id, orden: a.orden, tipo: a.tipo, conMiniatura: Boolean(a.miniatura), tamano: a.tamano, duracion: a.duracion });
  }
  return pubs.map((p) => ({ ...p, archivos: porPub.get(p.id) || [] }));
}
function getArchivoEstado(id) {
  return db.prepare("SELECT * FROM estados_archivos WHERE id = ?").get(id) || null;
}
function cambiarEstadoPublicacion(id, estado) {
  return db.prepare("UPDATE estados_publicaciones SET estado = ?, estado_fecha = datetime('now', 'localtime') WHERE id = ?").run(estado, id).changes > 0;
}
function reintentarDescargaEstado(id) {
  return db.prepare("UPDATE estados_publicaciones SET descarga = 'pendiente', error = NULL, intentos = 0 WHERE id = ?").run(id).changes > 0;
}
// Publicaciones más viejas que la fecha dada (para liberar espacio): devuelve sus archivos y las borra
function borrarPublicacionesEstadoAntesDe(fechaIso) {
  const viejas = db.prepare("SELECT id FROM estados_publicaciones WHERE fecha < ?").all(fechaIso).map((p) => p.id);
  if (!viejas.length) return [];
  const archivos = [];
  for (const id of viejas) {
    for (const a of db.prepare("SELECT archivo, miniatura FROM estados_archivos WHERE publicacion_id = ?").all(id)) {
      archivos.push(a.archivo);
      if (a.miniatura) archivos.push(a.miniatura);
    }
    db.prepare("DELETE FROM estados_archivos WHERE publicacion_id = ?").run(id);
    db.prepare("DELETE FROM estados_publicaciones WHERE id = ?").run(id);
  }
  return archivos;
}

// ── Recolección: cronograma de recolección de residuos (lo carga Servicios Públicos) ──
// App aparte con sus propios usuarios (no comparte usuarios con Reclamos).
// - recoleccion_versiones: cada vez que alguien guarda el cronograma queda una versión nueva (JSON completo).
//   La vigente es la última. Así hay historial y se puede volver a una versión anterior.
// - recoleccion_avisos: avisos del día ("hoy no hay recolección en…"), con fecha de inicio y de fin.
// - recoleccion_mapas: imágenes de los recorridos (se guardan en la base, así la copia de seguridad las incluye).
db.exec(`
  CREATE TABLE IF NOT EXISTS usuarios_recoleccion (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario     TEXT    NOT NULL UNIQUE,
    nombre      TEXT    NOT NULL,
    pass_hash   TEXT    NOT NULL,
    pass_salt   TEXT    NOT NULL,
    permisos    TEXT,
    creado      TEXT    NOT NULL DEFAULT (datetime('now', 'localtime'))
  );
  CREATE TABLE IF NOT EXISTS recoleccion_versiones (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    datos  TEXT NOT NULL,
    por    TEXT NOT NULL,
    nota   TEXT,
    fecha  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );
  CREATE TABLE IF NOT EXISTS recoleccion_avisos (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    texto   TEXT NOT NULL,
    zona    TEXT,                 -- id de la zona, o NULL = todas las zonas
    desde   TEXT NOT NULL,        -- YYYY-MM-DD
    hasta   TEXT NOT NULL,        -- YYYY-MM-DD (incluido)
    por     TEXT NOT NULL,
    creado  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );
  CREATE TABLE IF NOT EXISTS recoleccion_mapas (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    mime    TEXT NOT NULL,
    datos   BLOB NOT NULL,
    creado  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );
`);

// Acciones que se le pueden permitir a un usuario de recolección (el administrador las tiene todas)
const PERMISOS_RECOLECCION_DEFECTO = { avisos: true, cronograma: true };

function normalizarPermisosRecoleccion(p) {
  const out = {};
  for (const k of Object.keys(PERMISOS_RECOLECCION_DEFECTO)) {
    out[k] = p && typeof p[k] === "boolean" ? p[k] : PERMISOS_RECOLECCION_DEFECTO[k];
  }
  return out;
}
function limpiarUsuarioRecoleccion(u) {
  if (!u) return null;
  let permisos = null;
  try { permisos = JSON.parse(u.permisos || "null"); } catch { permisos = null; }
  return { id: u.id, usuario: u.usuario, nombre: u.nombre, permisos: normalizarPermisosRecoleccion(permisos), creado: u.creado };
}
function crearUsuarioRecoleccion({ usuario, nombre, password, permisos }) {
  const salt = crypto.randomBytes(16).toString("hex");
  db.prepare("INSERT INTO usuarios_recoleccion (usuario, nombre, pass_hash, pass_salt, permisos) VALUES (?, ?, ?, ?, ?)")
    .run(usuario, nombre, hashPassword(password, salt), salt, JSON.stringify(normalizarPermisosRecoleccion(permisos)));
}
function listarUsuariosRecoleccion() {
  return db.prepare("SELECT * FROM usuarios_recoleccion ORDER BY nombre COLLATE NOCASE").all().map(limpiarUsuarioRecoleccion);
}
function getUsuarioRecoleccion(usuario) {
  return limpiarUsuarioRecoleccion(db.prepare("SELECT * FROM usuarios_recoleccion WHERE usuario = ?").get(usuario));
}
function getUsuarioRecoleccionPorId(id) {
  return limpiarUsuarioRecoleccion(db.prepare("SELECT * FROM usuarios_recoleccion WHERE id = ?").get(id));
}
// `password` es opcional: si viene, se resetea la contraseña.
function actualizarUsuarioRecoleccion(id, { nombre, permisos, password }) {
  const ok = db.prepare("UPDATE usuarios_recoleccion SET nombre = ?, permisos = ? WHERE id = ?")
    .run(nombre, JSON.stringify(normalizarPermisosRecoleccion(permisos)), id).changes > 0;
  if (ok && password) {
    const salt = crypto.randomBytes(16).toString("hex");
    db.prepare("UPDATE usuarios_recoleccion SET pass_hash = ?, pass_salt = ? WHERE id = ?").run(hashPassword(password, salt), salt, id);
  }
  return ok;
}
function eliminarUsuarioRecoleccion(id) {
  return db.prepare("DELETE FROM usuarios_recoleccion WHERE id = ?").run(id).changes > 0;
}
function verificarUsuarioRecoleccion(usuario, password) {
  const u = db.prepare("SELECT * FROM usuarios_recoleccion WHERE usuario = ?").get(usuario);
  // Hash también cuando el usuario no existe, para no revelar su existencia por tiempo de respuesta
  const salt = u ? u.pass_salt : "0".repeat(32);
  const calculado = Buffer.from(hashPassword(password, salt), "hex");
  const real = Buffer.from(u ? u.pass_hash : "0".repeat(128), "hex");
  const ok = crypto.timingSafeEqual(calculado, real) && Boolean(u);
  return ok ? limpiarUsuarioRecoleccion(u) : null;
}

// Cronograma vigente: { id, datos, por, nota, fecha } o null si todavía no se cargó nada
function getCronogramaRecoleccion() {
  const v = db.prepare("SELECT * FROM recoleccion_versiones ORDER BY id DESC LIMIT 1").get();
  return v ? { id: v.id, datos: JSON.parse(v.datos), por: v.por, nota: v.nota, fecha: v.fecha } : null;
}
function getVersionRecoleccion(id) {
  const v = db.prepare("SELECT * FROM recoleccion_versiones WHERE id = ?").get(id);
  return v ? { id: v.id, datos: JSON.parse(v.datos), por: v.por, nota: v.nota, fecha: v.fecha } : null;
}
function listarVersionesRecoleccion(limite = 60) {
  return db.prepare("SELECT id, por, nota, fecha FROM recoleccion_versiones ORDER BY id DESC LIMIT ?").all(limite);
}
const MAX_VERSIONES_RECOLECCION = 300;
// Guarda una versión nueva y devuelve su id. Se conservan las últimas MAX_VERSIONES_RECOLECCION;
// los mapas que ya no usa ninguna versión guardada se borran.
function guardarCronogramaRecoleccion(datos, por, nota = null) {
  const id = Number(db.prepare("INSERT INTO recoleccion_versiones (datos, por, nota) VALUES (?, ?, ?)")
    .run(JSON.stringify(datos), por, nota).lastInsertRowid);
  const corte = db.prepare("SELECT id FROM recoleccion_versiones ORDER BY id DESC LIMIT 1 OFFSET ?").get(MAX_VERSIONES_RECOLECCION - 1);
  if (corte) {
    db.prepare("DELETE FROM recoleccion_versiones WHERE id < ?").run(corte.id);
    limpiarMapasRecoleccion();
  }
  return id;
}
function limpiarMapasRecoleccion() {
  const usados = new Set();
  for (const v of db.prepare("SELECT datos FROM recoleccion_versiones").all()) {
    try {
      for (const z of JSON.parse(v.datos).zonas || []) {
        if (z.finde?.mapa) usados.add(Number(z.finde.mapa));
        for (const g of z.grupos || []) if (g?.mapa) usados.add(Number(g.mapa));
      }
    } catch { /* versión ilegible: se ignora */ }
  }
  // Los mapas recién subidos (todavía sin guardar en ninguna versión) se respetan durante un día
  for (const m of db.prepare("SELECT id FROM recoleccion_mapas WHERE creado < datetime('now', 'localtime', '-1 day')").all()) {
    if (!usados.has(m.id)) db.prepare("DELETE FROM recoleccion_mapas WHERE id = ?").run(m.id);
  }
}

function guardarMapaRecoleccion(mime, datos) {
  return Number(db.prepare("INSERT INTO recoleccion_mapas (mime, datos) VALUES (?, ?)").run(mime, datos).lastInsertRowid);
}
function getMapaRecoleccion(id) {
  return db.prepare("SELECT id, mime, datos FROM recoleccion_mapas WHERE id = ?").get(id) || null;
}

// Avisos que todavía no vencieron (vigentes hoy o programados para más adelante)
function listarAvisosRecoleccion() {
  return db.prepare(`
    SELECT * FROM recoleccion_avisos WHERE hasta >= date('now', 'localtime') ORDER BY desde, id
  `).all();
}
// Avisos vigentes hoy (los que Felipe muestra)
function avisosRecoleccionDeHoy() {
  return db.prepare(`
    SELECT * FROM recoleccion_avisos
    WHERE desde <= date('now', 'localtime') AND hasta >= date('now', 'localtime') ORDER BY id
  `).all();
}
function crearAvisoRecoleccion({ texto, zona, desde, hasta, por }) {
  return Number(db.prepare("INSERT INTO recoleccion_avisos (texto, zona, desde, hasta, por) VALUES (?, ?, ?, ?, ?)")
    .run(texto, zona || null, desde, hasta, por).lastInsertRowid);
}
function eliminarAvisoRecoleccion(id) {
  return db.prepare("DELETE FROM recoleccion_avisos WHERE id = ?").run(id).changes > 0;
}

// ── Backup consistente (VACUUM INTO) ──────────────────────────
// Genera una copia íntegra de la base aunque el bot esté escribiendo. Falla si el destino ya existe.
function respaldarA(destino) {
  fs.rmSync(destino, { force: true });
  db.exec(`VACUUM INTO '${destino.replace(/'/g, "''")}'`);
}

module.exports = {
  DB_DIR,
  PERMISOS_RECOLECCION_DEFECTO,
  crearUsuarioRecoleccion,
  listarUsuariosRecoleccion,
  getUsuarioRecoleccion,
  getUsuarioRecoleccionPorId,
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
  ESTADOS_PUBLICACION,
  guardarPublicacionEstado,
  publicacionesEstadoPendientes,
  marcarDescargaEstado,
  guardarArchivosEstado,
  getPublicacionesEstado,
  getArchivoEstado,
  cambiarEstadoPublicacion,
  reintentarDescargaEstado,
  borrarPublicacionesEstadoAntesDe,
  registrarAlertaSaludMental,
  getAlertasSaludMental,
  atenderAlertaSaludMental,
  reabrirAlertaSaludMental,
  registrarAlertaViolenciaGenero,
  getAlertasViolenciaGenero,
  atenderAlertaViolenciaGenero,
  reabrirAlertaViolenciaGenero,
  respaldarA,
  getConfig,
  setConfig,
  guardarSuscripcionAvisos,
  borrarSuscripcionAvisos,
  listarSuscripcionesAvisos,
  ESTADOS,
  getReclamoPorId,
  getReclamoPorNumero,
  registrarConsultaReclamo,
  cambiarEstadoReclamo,
  PERMISOS_AREA_DEFECTO,
  crearUsuarioReclamos,
  listarUsuariosReclamos,
  getUsuarioReclamos,
  actualizarUsuarioReclamos,
  eliminarUsuarioReclamos,
  verificarUsuarioReclamos,
  guardarReclamo,
  getReclamos,
  actualizarReclamo,
  eliminarReclamo,
  getEstadisticasReclamos,
  registrarMensaje,
  getResumenTotal,
  getTopFaqs,
  getNoRespondidos,
  descartarNoRespondida,
  descartarTodasNoRespondidas,
  getUltimosMensajes,
  getMensajesParaCsv,
  getDistribucionTipos,
  getMensajesPorPeriodo,
};
