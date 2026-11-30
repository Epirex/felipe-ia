// ============================================================
// PROBAR EL PANEL EN LOCAL (sin WhatsApp)
// Arranca solamente el panel web. NO conecta el bot, así que no
// toca la sesión de WhatsApp de producción ni envía mensajes.
// Usa una COPIA de la base (data/prueba.db), nunca la original.
//
//   node probar-panel.js        → http://localhost:3000
//   usuario: devadmin   contraseña: devpass
//
// Para empezar de nuevo con datos frescos, borrá data/prueba.db.
// ============================================================
const fs = require("fs");
const path = require("path");

const original = path.join(__dirname, "data", "bot.db");
const copia = path.join(__dirname, "data", "prueba.db");
if (!fs.existsSync(copia) && fs.existsSync(original)) fs.copyFileSync(original, copia);

process.env.DB_PATH = copia;
process.env.PORT = process.env.PORT || "3000";
delete process.env.RAILWAY_ENVIRONMENT;
delete process.env.ADMIN_USER;
delete process.env.ADMIN_PASS;

const pino = require("pino");
require("./panel").iniciarPanel(pino({ level: "info" }));
