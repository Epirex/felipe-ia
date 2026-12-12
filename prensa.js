// ============================================================
// GRUPO DE PRENSA — Felipe avisa en un grupo de WhatsApp de Prensa
//
// Es lo ÚNICO que Felipe escribe sin que le escriban primero, así que va con frenos
// (no usamos la API oficial de Meta y cuidamos el número):
//  - Un solo grupo, elegido por el administrador desde el panel. Alguien de Prensa
//    agrega a Felipe al grupo desde su celular (gente que ya lo tiene agendado).
//  - Como mucho MAX_POR_DIA mensajes por día. Pasado el tope no se manda nada más
//    (el aviso a los vecinos se publica igual).
//  - Mismo ritmo humano que con los vecinos: pausa, "escribiendo..." y recién ahí el mensaje.
//  - Un mensaje por vez (si llegan dos juntos, el segundo espera al primero).
//  - Felipe NUNCA responde en el grupo: index.js ignora todo lo que llega de grupos.
// ============================================================

const botState = require("./state");
const { getConfig, setConfig } = require("./db");

const MAX_POR_DIA = 3;
const PAUSA_LECTURA_MS = [1500, 3500];
const TIPEO_MS = [2500, 4500];

let sock = null;
let cola = Promise.resolve();

const azar = (min, max) => min + Math.random() * (max - min);
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const hoy = () => new Date().toLocaleDateString("sv-SE"); // "2026-12-12" (hora local del servidor)

// index.js le pasa la conexión de WhatsApp cada vez que (re)conecta
function usarSocket(s) { sock = s; }
const conectado = () => !!(sock && botState.online);

function grupoElegido() {
  try { return JSON.parse(getConfig("prensa_grupo") || "null"); } catch { return null; }
}
function enviosDeHoy() {
  let e = null;
  try { e = JSON.parse(getConfig("prensa_envios") || "null"); } catch { /* vacío */ }
  return e && e.fecha === hoy() ? e.n : 0;
}
function sumarEnvio() {
  setConfig("prensa_envios", JSON.stringify({ fecha: hoy(), n: enviosDeHoy() + 1 }));
}

function estado() {
  const grupo = grupoElegido();
  return { grupo, conectado: conectado(), enviosHoy: enviosDeHoy(), maxPorDia: MAX_POR_DIA };
}

// Grupos donde está Felipe (para que el administrador elija). Solo se consulta cuando lo piden desde el panel.
async function listarGrupos() {
  if (!conectado()) throw new Error("Felipe no está conectado a WhatsApp en este momento.");
  const todos = await sock.groupFetchAllParticipating();
  return Object.values(todos || {})
    .map((g) => ({ id: g.id, nombre: g.subject || "Grupo sin nombre", personas: (g.participants || []).length }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

// null desactiva el envío
function elegirGrupo(g) {
  setConfig("prensa_grupo", JSON.stringify(g ? { id: g.id, nombre: g.nombre } : null));
}

// Manda un texto al grupo de Prensa. Nunca tira error: devuelve { enviado, motivo }
// para que el panel le diga al funcionario qué pasó.
function avisar(texto, logger = console) {
  const tarea = cola.then(async () => {
    const g = grupoElegido();
    if (!g) return { enviado: false, motivo: "No hay un grupo de prensa elegido." };
    if (!conectado()) return { enviado: false, motivo: "Felipe no está conectado a WhatsApp en este momento." };
    if (enviosDeHoy() >= MAX_POR_DIA) {
      return { enviado: false, motivo: `Ya se mandaron ${MAX_POR_DIA} mensajes hoy al grupo de prensa (es el tope por día, para cuidar el número de Felipe).` };
    }
    try {
      await dormir(azar(...PAUSA_LECTURA_MS));
      await sock.sendPresenceUpdate("composing", g.id).catch(() => {});
      await dormir(azar(...TIPEO_MS));
      await sock.sendPresenceUpdate("paused", g.id).catch(() => {});
      await sock.sendMessage(g.id, { text: texto });
      sumarEnvio();
      logger.info?.(`📰 Aviso enviado al grupo de prensa «${g.nombre}» (${enviosDeHoy()}/${MAX_POR_DIA} hoy).`);
      return { enviado: true, grupo: g.nombre };
    } catch (err) {
      logger.error?.(`📰 No se pudo mandar al grupo de prensa: ${err.message}`);
      return { enviado: false, motivo: "WhatsApp no dejó mandar el mensaje. Revisá que Felipe siga en el grupo." };
    }
  });
  cola = tarea.catch(() => {});
  return tarea;
}

module.exports = { MAX_POR_DIA, usarSocket, estado, listarGrupos, elegirGrupo, avisar };
