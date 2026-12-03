// ============================================================
// AVISOS DE RECLAMOS NUEVOS — notificaciones push de la app de reclamos
//
// - Cada usuario del panel puede activar los avisos en su celular o compu.
// - Cuando entra un reclamo (por WhatsApp o cargado en el panel) se avisa a los
//   dispositivos de los usuarios que ven esa categoría. El admin recibe todos.
// - El aviso NO lleva datos personales (nombre, DNI, texto del reclamo): se ve en la
//   pantalla bloqueada. Solo dice el número y la categoría.
// - Nunca debe frenar ni romper la carga de un reclamo: todo va en segundo plano y
//   cualquier error se ignora.
//
// Claves VAPID (firman los avisos): se toman de VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY si
// existen; si no, se generan una vez y quedan guardadas en la base (tabla config).
// Si cambian, los dispositivos tienen que volver a activar los avisos.
// ============================================================

const {
  getConfig, setConfig, listarSuscripcionesAvisos, borrarSuscripcionAvisos, getUsuarioReclamos,
} = require("./db");

let webpush = null;
let claves = null;

function iniciar() {
  if (webpush) return true;
  try {
    webpush = require("web-push");
  } catch (e) {
    return false; // sin la librería instalada, los avisos quedan apagados
  }
  let publica = process.env.VAPID_PUBLIC_KEY, privada = process.env.VAPID_PRIVATE_KEY;
  if (!publica || !privada) {
    publica = getConfig("vapid_publica"); privada = getConfig("vapid_privada");
    if (!publica || !privada) {
      const k = webpush.generateVAPIDKeys();
      publica = k.publicKey; privada = k.privateKey;
      setConfig("vapid_publica", publica); setConfig("vapid_privada", privada);
    }
  }
  // Los servicios de avisos (Google, Apple, Mozilla) piden un contacto: va el sitio del municipio
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "https://valleviejociudad.com.ar", publica, privada);
  claves = { publica };
  return true;
}

function clavePublica() {
  return iniciar() ? claves.publica : null;
}

// ¿Ese usuario ve esa categoría? (se lee de la base en el momento: respeta cambios de permisos)
function veCategoria(sus, categoria) {
  if (sus.rol === "admin") return true;
  const u = getUsuarioReclamos(sus.usuario);
  if (!u) return null; // el usuario ya no existe
  return u.todas || u.categorias.includes(categoria);
}

// reclamo: { numero, categoria, viaAudio, cargadoPor }; noAvisarA: usuario que lo cargó (no se avisa a sí mismo)
function avisarReclamoNuevo(reclamo, noAvisarA = null) {
  setImmediate(async () => {
    try {
      if (!iniciar()) return;
      const origen = reclamo.cargadoPor ? "Cargado en el panel" : (reclamo.viaAudio ? "Llegó por audio de WhatsApp" : "Llegó por WhatsApp");
      const cuerpo = JSON.stringify({
        titulo: `Nuevo reclamo N° ${reclamo.numero}`,
        texto: `${reclamo.categoria} · ${origen}. Tocá para verlo.`,
        numero: String(reclamo.numero),
      });
      for (const sus of listarSuscripcionesAvisos()) {
        if (noAvisarA && sus.usuario === noAvisarA) continue;
        const ve = veCategoria(sus, reclamo.categoria);
        if (ve === null) { borrarSuscripcionAvisos(sus.endpoint); continue; }
        if (!ve) continue;
        webpush
          .sendNotification({ endpoint: sus.endpoint, keys: { p256dh: sus.p256dh, auth: sus.auth } }, cuerpo, { TTL: 24 * 60 * 60, urgency: "high" })
          .catch((e) => {
            // 404/410: el dispositivo desactivó los avisos o desinstaló la app
            if (e && (e.statusCode === 404 || e.statusCode === 410)) borrarSuscripcionAvisos(sus.endpoint);
          });
      }
    } catch (e) { /* un aviso que falla nunca afecta al reclamo */ }
  });
}

module.exports = { clavePublica, avisarReclamoNuevo };
