// ============================================================
// BOT DE WHATSAPP - MUNICIPIO
// Librería: Baileys (@whiskeysockets/baileys)
// No usa navegador/Puppeteer -> mucho más estable que whatsapp-web.js
// ============================================================

// Baileys 7 es un módulo ESM: se carga con import() dinámico dentro de iniciarBot().
let makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion,
    fetchLatestWaWebVersion, downloadMediaMessage, normalizeMessageContent, WAMessageStubType;
async function cargarBaileys() {
  if (makeWASocket) return;
  const b = await import("@whiskeysockets/baileys");
  makeWASocket              = b.default || b.makeWASocket;
  useMultiFileAuthState     = b.useMultiFileAuthState;
  DisconnectReason          = b.DisconnectReason;
  fetchLatestBaileysVersion = b.fetchLatestBaileysVersion;
  fetchLatestWaWebVersion   = b.fetchLatestWaWebVersion;
  downloadMediaMessage      = b.downloadMediaMessage;
  normalizeMessageContent   = b.normalizeMessageContent;
  WAMessageStubType         = b.WAMessageStubType;
}
const qrcode         = require("qrcode-terminal");
const QRCode         = require("qrcode");          // genera imagen PNG del QR para el panel
const pino = require("pino");
const fs = require("fs");
const path = require("path");
const { faqs, charla, submenus, bienvenida, noEntendido } = require("./faqs");
const reclamos = require("./reclamos");
const recoleccion = require("./recoleccion");
const prensa = require("./prensa");
const { registrarMensaje, registrarAlertaSaludMental, registrarAlertaViolenciaGenero } = require("./db");
const { iniciarPanel }     = require("./panel");
const botState             = require("./state");
const { notificarAlerta }  = require("./alertas");
const { iniciarBackups }    = require("./backup");
const clima                = require("./clima");
const pronosticoTiempo     = require("./pronostico");
const { transcribirAudio, transcripcionDisponible, MAX_SEGUNDOS_AUDIO } = require("./transcripcion");

// ── Configuración ────────────────────────────────────────────
// Carpeta donde Baileys guarda la sesión de WhatsApp
const AUTH_FOLDER = process.env.AUTH_FOLDER || "auth";

// Número de teléfono del bot para vinculación sin QR (recomendado en servidores).
// Formato: código de país + número, sin +, sin espacios. Ej: 5493834403982
// Si está definido, el bot muestra un código de 8 dígitos en los logs en lugar del QR.
const PHONE_NUMBER = process.env.PHONE_NUMBER || null;

// Rate limiting: un usuario debe esperar COOLDOWN_MS entre respuestas
// para evitar que el bot responda en bucle o sea abusado.
// En 0 = desactivado (los mensajes seguidos se responden siempre).
const COOLDOWN_MS = 0;

// Límite por ventana: máximo VENTANA_MAX_MSGS mensajes por usuario cada VENTANA_MS.
// Si lo supera, sus mensajes se ignoran (sin responder) hasta que la ventana se libere.
const VENTANA_MS       = 60 * 1000;
const VENTANA_MAX_MSGS = 25;


// ── Logs con fecha/hora ───────────────────────────────────────
function log(nivel, ...args) {
  const ts = new Date().toLocaleString("es-AR", { timeZone: "America/Argentina/Catamarca" });
  console.log(`[${ts}] [${nivel}]`, ...args);
}
const logger = {
  info:  (...a) => log("INFO ", ...a),
  warn:  (...a) => log("WARN ", ...a),
  error: (...a) => log("ERROR", ...a),
};

// ── Rate limiting ─────────────────────────────────────────────
// Mapa: JID del usuario → timestamp del último mensaje respondido
const ultimaRespuesta = new Map();

function enCooldown(jid) {
  const ultimo = ultimaRespuesta.get(jid);
  if (!ultimo) return false;
  return Date.now() - ultimo < COOLDOWN_MS;
}

// Límite por ventana deslizante: JID → { tiempos: [timestamps], avisado: bool }
const ventanaMensajes = new Map();

// Devuelve "ok" (puede seguir), "excedido" (recién superó el límite) o "bloqueado" (sigue excedido)
function controlarVentana(jid) {
  const ahora = Date.now();
  const reg = ventanaMensajes.get(jid) || { tiempos: [], avisado: false };
  reg.tiempos = reg.tiempos.filter((t) => ahora - t < VENTANA_MS);

  if (reg.tiempos.length >= VENTANA_MAX_MSGS) {
    // No se registra el mensaje ignorado: apenas pase la ventana vuelve a la normalidad
    const primeraVez = !reg.avisado;
    reg.avisado = true;
    ventanaMensajes.set(jid, reg);
    return primeraVez ? "excedido" : "bloqueado";
  }

  reg.tiempos.push(ahora);
  reg.avisado = false;
  ventanaMensajes.set(jid, reg);

  // Limpiar usuarios inactivos para no acumular memoria
  if (ventanaMensajes.size > 500) {
    for (const [k, v] of ventanaMensajes) {
      if (!v.tiempos.some((t) => ahora - t < VENTANA_MS)) ventanaMensajes.delete(k);
    }
  }
  return "ok";
}

function registrarRespuesta(jid) {
  ultimaRespuesta.set(jid, Date.now());
  // Limpiar entradas viejas cada 500 usuarios para no acumular memoria
  if (ultimaRespuesta.size > 500) {
    const limite = Date.now() - COOLDOWN_MS * 2;
    for (const [k, v] of ultimaRespuesta) {
      if (v < limite) ultimaRespuesta.delete(k);
    }
  }
}

// ── Palabras que disparan el menú de bienvenida ───────────────
const SALUDOS = ["hola", "buenas", "buenos dias", "buen dia", "buen día", "buenas tardes", "buenas noches", "menu", "menú", "ayuda"];
// Saludos estirados o cariñosos: "holaa", "holaaa", "hooola", "holis", "holus", "holiii", "holas"
const RE_SALUDO = /(^| )(h+o+l+a+s*|h+o+l+i+s*|h+o+l+u+s+)( |$)/;

// Opciones del menú principal ("1. Horarios de atención", ...), para cuando el vecino manda un número que no existe
const OPCIONES_MENU = bienvenida.texto.split("\n").filter((l) => /^\d+\./.test(l));

function normalizar(texto) {
  return texto
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // saca tildes para comparar más fácil
    .trim();
}

// Submenú activo por usuario: JID → { id, ts }. Expira a los 10 minutos.
const SUBMENU_TTL_MS = 10 * 60 * 1000;
const submenuActivo = new Map();

// Palabras que llevan de vuelta al menú principal
const VOLVER = ["regresar", "retornar", "retomar", "retroceder", "volver", "atras"];

// Palabras que NO son un nombre ("soy de Valle Viejo", "soy un vecino"...)
const NO_NOMBRES = new Set([
  "de", "del", "un", "una", "el", "la", "lo", "los", "las", "nuevo", "nueva", "vecino", "vecina",
  "yo", "muy", "tu", "mi", "bot", "alguien", "persona", "empleado", "empleada", "estudiante",
  "turista", "joven", "mayor", "papa", "mama", "no", "si", "para", "con", "en", "por", "que",
]);

function detectarNombre(mensaje) {
  const m = mensaje.toLowerCase().match(/(?:^|\s)(?:soy|me llamo|mi nombre es|mi nombre|me dicen)\s+([\p{L}]{2,20})/u);
  if (!m) return null;
  const palabra = m[1];
  if (NO_NOMBRES.has(normalizar(palabra))) return null;
  return palabra.charAt(0).toUpperCase() + palabra.slice(1);
}

function elegir(respuesta) {
  if (Array.isArray(respuesta)) return respuesta[Math.floor(Math.random() * respuesta.length)];
  if (typeof respuesta === "function") return respuesta();
  return respuesta;
}

// Charla casual: coincide por palabra/frase completa, no por substring
function buscarCharla(texto) {
  for (const item of charla) {
    if (item.regex && item.regex.test(texto)) return item;
    const match = item.palabras_clave.some((kw) => {
      const k = normalizar(kw);
      if (item.exacto) return texto === k;
      return new RegExp(`(^|\\s)${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|\\s|[?!.,])`).test(texto);
    });
    if (match) return item;
  }
  return null;
}

// Texto sin signos de puntuación: "¡Hola, buen día!" → "hola buen dia"
function textoPlano(texto) {
  return texto.replace(/[^a-z0-9]+/g, " ").trim();
}

// ¿El texto contiene la palabra/frase COMPLETA? (no por substring: "programa" no contiene "rama").
// Los números solo valen si el mensaje es exactamente ese número. Acepta plural simple (s/es).
function contienePalabra(plano, kw) {
  const k = textoPlano(normalizar(kw));
  if (!k) return false;
  if (/^\d+$/.test(k)) return plano === k;
  const esc = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^| )${esc}(s|es)?( |$)`).test(plano);
}

// Volver al menú: solo si el mensaje ES un pedido de volver (hasta 3 palabras),
// no cuando la palabra aparece dentro de una frase ("tuve que volver a llamar").
function esVolver(plano) {
  const palabras = plano.split(" ");
  return palabras.length <= 3 && palabras.some((p) => VOLVER.includes(p));
}

// ── Violencia de género ──────────────────────────────────────
// Para evitar falsos positivos ("mi mamá me va a matar", "pega el cartel") se exige:
//  a) una frase específica del tema, o
//  b) una conducta violenta/controladora Y una pareja o ex pareja en el mismo mensaje,
//     siempre que la conducta no esté negada ("no me pega").
// Prioridad máxima, incluso sobre salud mental.
const VIOLENCIA_FRASES = [
  "violencia de genero", "violencia domestica", "violencia familiar", "violencia machista",
  "violencia contra la mujer", "violencia hacia la mujer", "maltrato domestico",
  "boton antipanico", "linea 144", "llamar al 144", "orden de restriccion",
  "restriccion de acercamiento", "exclusion del hogar", "denuncia por violencia",
];
const PAREJA = "(?:pareja|marido|esposo|novio|conviviente|concubino|ex|ex pareja|ex novio|ex marido|ex esposo|papa de mis hijos|padre de mis hijos)";
const CONDUCTA = "(?:" + [
  "me (?:pega|pegaba|pegan|golpea|golpeaba|maltrata|maltrataba|lastima|lastimaba|empuja|empujaba|amenaza|amenazaba|ahorca|persigue|acosa)",
  "me (?:va a|quiere|quiso|dijo que me) matar",
  "me dijo que me mata",
  "me agarro del cuello",
  "me tiene (?:encerrada|encerrado|amenazada|amenazado|controlada|controlado)",
  "no me deja (?:salir|trabajar|ver a mi familia|hablar con nadie)",
  "me (?:controla|revisa|saco|quita) (?:el celular|el telefono|la plata|el sueldo|el dinero)",
  "(?:tengo|siento) miedo de",
  "le tengo miedo",
  "me tiene miedo",
].join("|") + ")";
const RE_CONDUCTA_PAREJA = new RegExp(
  `(?<!(?:^| )(?:no|nunca|jamas) )\\b${CONDUCTA}\\b`
);
const RE_PAREJA = new RegExp(`(^| )${PAREJA}( |$)`);

function esViolenciaGenero(plano) {
  if (VIOLENCIA_FRASES.some((kw) => contienePalabra(plano, kw))) return true;
  return RE_PAREJA.test(plano) && RE_CONDUCTA_PAREJA.test(plano);
}

const RESPUESTA_VIOLENCIA_GENERO =
  "Estoy acá y no estás sola 💜\n\n" +
  "Lo que me contás es serio y se maneja con reserva. Si estás en una situación de violencia, no es tu culpa y hay personas que te pueden ayudar.\n\n" +
  "📞 *Línea 144*: atención gratuita, las 24 horas, todos los días. Te escuchan y te orientan.\n" +
  "🚨 *911*: llamá de inmediato si estás en peligro o sentís que puede pasar algo ahora.\n\n" +
  "Si podés, buscá un lugar seguro y avisale a alguien de confianza. " +
  "Y por tu seguridad, recordá borrar este chat si alguien más revisa tu celular. 💜";
// ── Salud mental ─────────────────────────────────────────────
// Si el vecino dice que está triste, deprimido, angustiado o menciona suicidio/muerte,
// Felipe responde con contención + 2 imágenes con lugares donde pedir ayuda.
// Tiene prioridad sobre todo lo demás (menú, FAQs, charla casual) pero NO interrumpe
// un reclamo en curso (ese flujo se atiende antes, en manejarMensaje).
const SALUD_MENTAL_KW = [
  "triste", "tristeza", "estoy mal", "me siento mal", "depresion", "deprimido", "deprimida", "depre",
  "angustia", "angustiado", "angustiada", "ansiedad", "salud mental",
  "suicidio", "suicidarme", "suicidarse", "suicida", "suicidar",
  "matarme", "quitarme la vida", "quitarse la vida", "acabar con mi vida", "terminar con mi vida",
  "no quiero vivir", "no quiero seguir viviendo", "ya no quiero seguir", "no aguanto mas", "no doy mas",
  "morir", "morirme", "muerte", "quiero morir", "me quiero morir",
];

const RESPUESTA_SALUD_MENTAL = {
  tipo: "imagenes",
  texto:
    "Eu! Tranqui, estoy acá para ayudarte 🧡\n\n" +
    "Si necesitás hablar con una persona sobre lo que te está pasando, te paso los siguientes lugares para que puedas pedir ayuda 🧡",
  archivos: ["saludmental1.jpeg", "saludmental2.png"],
};

function esSaludMental(plano) {
  return SALUD_MENTAL_KW.some((kw) => contienePalabra(plano, kw));
}

function buscarRespuesta(mensaje, jid) {
  const texto = normalizar(mensaje);
  let plano = textoPlano(texto);

  // "Número 4", "opción 4", "la 4", "nro. 4" => es la opción 4 del menú
  // (si no, "número" dispara Contacto y se pierde el 4)
  const opcionEscrita = plano.match(/^(?:(?:el|la)\s+)?(?:numero|nro|num|n|opcion|opc)?\s*(\d{1,2})$/);
  if (opcionEscrita) plano = opcionEscrita[1];

  // Violencia de género: prioridad máxima (si además hay riesgo de salud mental, se levantan las dos alertas)
  if (esViolenciaGenero(plano)) {
    submenuActivo.delete(jid);
    return { respuesta: RESPUESTA_VIOLENCIA_GENERO, faq: "violencia_genero", respondido: true, enviarVolver: false, sensible: "violencia_genero", tambienSaludMental: esSaludMental(plano) };
  }

  // Salud mental: prioridad máxima
  if (esSaludMental(plano)) {
    submenuActivo.delete(jid);
    return { respuesta: RESPUESTA_SALUD_MENTAL, faq: "salud_mental", respondido: true, enviarVolver: false, sensible: "salud_mental" };
  }

  // Volver al menú desde cualquier lado
  if (esVolver(plano)) {
    submenuActivo.delete(jid);
    return { respuesta: bienvenida, faq: "volver", respondido: true, enviarVolver: false };
  }

  // Si el usuario está dentro de un submenú y manda una opción válida
  const activo = submenuActivo.get(jid);
  const enRecoleccion = activo && activo.id === "recoleccion" && Date.now() - activo.ts < SUBMENU_TTL_MS;
  if (enRecoleccion) {
    // Recolección: elige la zona con el número, el nombre de la zona o el de su barrio.
    // Los barrios SOLO se reconocen acá adentro (afuera, "santa rosa" en un reclamo no dispara nada).
    let eleccion = null;
    try { eleccion = recoleccion.elegirZona(plano); } catch (err) { logger.error(`Recolección: no se pudo elegir la zona: ${err.message}`); }
    if (eleccion?.zonaId) {
      activo.ts = Date.now(); // sigue en el menú: puede pedir otra zona
      return { respuesta: { tipo: "recoleccion_zona", zonaId: eleccion.zonaId }, faq: `recoleccion_${eleccion.zonaId}`, respondido: true, enviarVolver: false };
    }
    if (eleccion?.ambiguo) {
      activo.ts = Date.now();
      return { respuesta: { tipo: "recoleccion", aviso: `📍 *${eleccion.ambiguo}* aparece en más de una zona. Elegí tu zona con el número:` }, faq: "recoleccion_ambiguo", respondido: true, enviarVolver: true };
    }
  } else if (activo && Date.now() - activo.ts < SUBMENU_TTL_MS) {
    const opcion = submenus[activo.id]?.opciones[plano];
    if (opcion) {
      return { respuesta: opcion.respuesta, faq: `${activo.id}_${plano}`, respondido: true, enviarVolver: true };
    }
  }

  // FAQs del municipio: gana la coincidencia MÁS ESPECÍFICA (palabra clave más larga),
  // así "en qué calle está la casa de la juventud" va a Juventud y no a Reclamos.
  // Se revisan antes que saludos y nombre: "Hola, quiero hacer un reclamo" debe abrir Reclamos.
  let mejor = null, mejorLargo = 0;
  for (const item of faqs) {
    // "excluir": palabras que descartan esta FAQ ("reclamo por la recolección" no es pedir el cronograma)
    if (item.excluir && item.excluir.some((kw) => contienePalabra(plano, kw))) continue;
    for (const kw of item.palabras_clave) {
      if (!contienePalabra(plano, kw)) continue;
      const largo = textoPlano(normalizar(kw)).length;
      if (largo > mejorLargo) { mejor = item; mejorLargo = largo; }
    }
  }
  if (mejor) {
    if (mejor.respuesta.tipo === "submenu" || mejor.respuesta.tipo === "recoleccion") {
      submenuActivo.set(jid, { id: mejor.respuesta.id, ts: Date.now() });
      // "recolección en santa rosa": pidió Recolección y nombró su barrio → directo a su zona (no si es solo el número)
      if (mejor.respuesta.tipo === "recoleccion" && !/^\d+$/.test(plano)) {
        let eleccion = null;
        try { eleccion = recoleccion.elegirZona(plano); } catch { eleccion = null; }
        if (eleccion?.zonaId) {
          return { respuesta: { tipo: "recoleccion_zona", zonaId: eleccion.zonaId }, faq: `recoleccion_${eleccion.zonaId}`, respondido: true, enviarVolver: false };
        }
      }
    } else {
      submenuActivo.delete(jid);
    }
    const enviarVolver = mejor.enviarVolver !== undefined ? mejor.enviarVolver : true;
    return { respuesta: mejor.respuesta, faq: mejor.palabras_clave[0], respondido: true, enviarVolver };
  }

  // Un número que no es ninguna opción del menú ("13", "0"): mostrarle las opciones que sí existen
  if (/^\d+$/.test(plano)) {
    submenuActivo.delete(jid);
    return {
      respuesta:
        `🤔 La opción *${plano}* no está en el menú. Estas son las opciones:\n\n` +
        OPCIONES_MENU.join("\n") +
        "\n\nEscribí el número de la opción que necesitás.",
      faq: "bienvenida",
      respondido: true,
      enviarVolver: false,
    };
  }

  // Se presentó con su nombre: "hola soy Esteban", "me llamo Ana"
  const nombre = detectarNombre(mensaje);
  if (nombre) {
    submenuActivo.delete(jid);
    return {
      respuesta: `¡Hola ${nombre}! 😊 Un gusto. ¿Cómo estás?\n\nSoy *Felipe*, el asistente virtual del Municipio de Valle Viejo. Escribí *menú* para ver en qué puedo ayudarte.`,
      faq: "nombre",
      respondido: true,
      enviarVolver: false,
    };
  }

  if (SALUDOS.some((s) => contienePalabra(plano, s)) || RE_SALUDO.test(plano)) {
    submenuActivo.delete(jid);
    return { respuesta: bienvenida, faq: "bienvenida", respondido: true, enviarVolver: false };
  }

  // Ninguna FAQ del municipio: probar charla casual
  const conv = buscarCharla(texto);
  if (conv) {
    return { respuesta: elegir(conv.respuesta), faq: `charla:${conv.palabras_clave[0] || "risa"}`, respondido: true, enviarVolver: false };
  }

  // Sin letras ni números (".", "?", "👍"): no es una pregunta, solo invitarlo a escribir
  if (!plano) {
    return {
      respuesta: "😊 ¿En qué te puedo ayudar? Escribime tu consulta o *menú* para ver las opciones.",
      faq: "charla:sin_texto",
      respondido: true,
      enviarVolver: false,
    };
  }

  // Dentro de Recolección escribió algo que no es ninguna zona ni barrio cargado: se le vuelven a mostrar las zonas
  if (enRecoleccion) {
    return { respuesta: { tipo: "recoleccion", aviso: "🤔 No encontré ese barrio. Elegí tu zona con el número:" }, faq: "recoleccion_sin_barrio", respondido: false, enviarVolver: true };
  }

  return { respuesta: noEntendido, faq: null, respondido: false, enviarVolver: false };
}

// ── Ritmo "humano" de respuesta ──────────────────────────────
// Contestar al instante delata al bot. Antes de cada respuesta Felipe:
//  1) "lee" el mensaje: pausa al azar entre LECTURA_MS[0] y LECTURA_MS[1];
//  2) muestra "escribiendo..." un tiempo según el largo de la respuesta,
//     entre TIPEO_MIN_MS y TIPEO_MAX_MS, con una variación al azar de ±15%.
// En total, entre unos 2 y 5 segundos (las respuestas más largas tardan más).
const LECTURA_MS = [600, 1400];
const TIPEO_MS_POR_CARACTER = 15;
const TIPEO_MIN_MS = 1000;
const TIPEO_MAX_MS = 3500;

// Varios vecinos en una misma tanda: cuántos se atienden a la vez y pausa (ms) antes de abrir el próximo chat
const MAX_VECINOS_A_LA_VEZ = 2;
const PAUSA_ENTRE_VECINOS_MS = [2000, 5000];

const azar = (min, max) => min + Math.random() * (max - min);
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

function largoDeRespuesta(respuesta) {
  if (typeof respuesta === "string") return respuesta.length;
  return respuesta?.texto?.length || 150;
}

async function simularEscritura(sock, jid, largo) {
  await dormir(azar(...LECTURA_MS));
  await sock.sendPresenceUpdate("composing", jid).catch(() => {});
  const tipeo = Math.min(TIPEO_MAX_MS, Math.max(TIPEO_MIN_MS, largo * TIPEO_MS_POR_CARACTER));
  await dormir(tipeo * azar(0.85, 1.15));
}

// Respuesta corta de texto con el mismo ritmo
async function responderTexto(sock, jid, texto) {
  await simularEscritura(sock, jid, texto.length);
  await sock.sendMessage(jid, { text: texto });
}

// ── Despachador de respuestas según tipo ─────────────────────
// Soporta: string (texto), { tipo: "ubicacion", ... }, { tipo: "lista", ... }
// `pie` (opcional): texto que va al final de la respuesta ("Escribí menú para volver...").
// Se pega en el mismo mensaje (o como epígrafe del documento) para mandar menos
// mensajes; va aparte cuando el último mensaje es un pin o un audio, y las
// respuestas con imágenes no lo llevan.
const PIE_VOLVER = "↩️ Escribí *menú* para volver al inicio o elegir otra opción.";
const conPie = (texto, pie) => (pie ? `${texto}\n\n${pie}` : texto);

async function enviarPieAparte(sock, jid, pie) {
  if (!pie) return;
  await new Promise((r) => setTimeout(r, 600));
  await sock.sendMessage(jid, { text: pie });
}

async function enviarRespuesta(sock, jid, respuesta, pie = null) {
  if (typeof respuesta === "string") {
    await sock.sendMessage(jid, { text: conPie(respuesta, pie) });
    return;
  }
  if (respuesta.tipo === "submenu") {
    await sock.sendMessage(jid, { text: conPie(respuesta.texto, pie) });
    return;
  }

  if (respuesta.tipo === "recoleccion" || respuesta.tipo === "recoleccion_zona") {
    await enviarRecoleccion(sock, jid, respuesta, pie);
    return;
  }

  if (respuesta.tipo === "clima") {
    // Si hay una alerta (oficial o cargada en el panel), va primero: es lo más importante
    let alerta = null, pronostico = null;
    try { alerta = clima.textoParaVecino(); } catch (err) { logger.error(`Clima: no se pudo armar la alerta: ${err.message}`); }
    try { pronostico = pronosticoTiempo.textoParaVecino(); } catch (err) { logger.error(`Pronóstico: no se pudo armar el texto: ${err.message}`); }
    if (alerta) {
      await sock.sendMessage(jid, { text: alerta });
      await new Promise((r) => setTimeout(r, 600));
    }
    const texto = pronostico
      || "🌤️ En este momento no pude consultar el pronóstico. Podés verlo en https://www.smn.gob.ar/";
    await sock.sendMessage(jid, { text: conPie(texto, pie) });
    return;
  }

  if (respuesta.tipo === "reclamo") {
    // Arranca la conversación guiada para cargar el reclamo (ver reclamos.js)
    reclamos.iniciarReclamo(jid);
    await sock.sendMessage(jid, { text: reclamos.MENSAJE_INICIO });
    return;
  }

  if (respuesta.tipo === "imagen" || respuesta.tipo === "imagenes") {
    if (respuesta.texto) {
      await sock.sendMessage(jid, { text: respuesta.texto });
      await new Promise((r) => setTimeout(r, 400));
    }
    // Las respuestas con imágenes (Talleres, Postas Sanitarias...) van sin el pie de "volver al menú"
    const listaArchivos = respuesta.archivos || (respuesta.archivo ? [respuesta.archivo] : []);
    for (const arch of listaArchivos) {
      const imgPath = path.join(__dirname, "public", "docs", arch);
      if (fs.existsSync(imgPath)) {
        await sock.sendMessage(jid, { image: { url: imgPath } });
        await new Promise((r) => setTimeout(r, 400));
      } else {
        logger.error(`Falta el archivo ${imgPath}`);
        await sock.sendMessage(jid, {
          text: "⚠️ Por el momento no puedo enviarte la imagen. Consultalo en la web: https://valleviejo.gob.ar/",
        });
      }
    }
    return;
  }

  if (respuesta.tipo === "documento") {
    if (respuesta.texto) {
      await sock.sendMessage(jid, { text: respuesta.texto });
      await new Promise((r) => setTimeout(r, 300));
    }
    const docPath = path.join(__dirname, "public", "docs", respuesta.archivo);
    if (fs.existsSync(docPath)) {
      const msg = {
        document: { url: docPath },
        mimetype: "application/pdf",
        fileName: respuesta.nombre || respuesta.archivo,
      };
      // Vista previa (miniatura) del PDF
      if (respuesta.miniatura) {
        const thumbPath = path.join(__dirname, "public", "docs", respuesta.miniatura);
        if (fs.existsSync(thumbPath)) msg.jpegThumbnail = fs.readFileSync(thumbPath);
      }
      await sock.sendMessage(jid, msg);
      // El pie ("Escribí menú para volver...") va como mensaje aparte, no pegado debajo del PDF
      await enviarPieAparte(sock, jid, pie);
    } else {
      logger.error(`Falta el archivo ${docPath}`);
      await sock.sendMessage(jid, {
        text: conPie("⚠️ Por el momento no puedo enviarte el documento. Consultalo en la web: https://valleviejo.gob.ar/", pie),
      });
    }
    return;
  }

  if (respuesta.tipo === "ubicacion") {
    // Primero el texto introductorio, luego el pin
    if (respuesta.texto) {
      await sock.sendMessage(jid, { text: respuesta.texto });
      await new Promise((r) => setTimeout(r, 300));
    }
    await sock.sendMessage(jid, {
      location: {
        degreesLatitude:  respuesta.latitud,
        degreesLongitude: respuesta.longitud,
        name:    respuesta.nombre,
        address: respuesta.direccion,
      },
    });
    await enviarPieAparte(sock, jid, pie); // un pin no lleva texto: el pie va aparte
    return;
  }

  if (respuesta.tipo === "bienvenida") {
    // Menú + invitación a agendar el número, en un solo mensaje
    // (el audio ahora se manda con la opción "Saludo especial")
    await sock.sendMessage(jid, {
      text: respuesta.texto + "\n\n📲 *¡Agendá mi número!* Así vas a poder ver mis *estados*, donde publico novedades del municipio, y no te perdés ninguna.",
    });
    // Si el SMN tiene una alerta (amarilla/naranja/roja) en Catamarca, avisarle al vecino (una vez por conversación),
    // aclarando qué departamentos toca y si incluye o no a Valle Viejo
    const avisoClima = clima.mensajeParaVecino(jid);
    if (avisoClima) {
      await new Promise((r) => setTimeout(r, 600));
      await sock.sendMessage(jid, { text: avisoClima });
    }
    return;
  }

  if (respuesta.tipo === "audio") {
    if (respuesta.texto) {
      await sock.sendMessage(jid, { text: respuesta.texto });
      await new Promise((r) => setTimeout(r, 300));
    }
    const audioPath = path.join(__dirname, "public", "audio", respuesta.archivo);
    if (fs.existsSync(audioPath)) {
      try {
        await sock.sendMessage(jid, {
          audio:    { url: audioPath },
          mimetype: "audio/ogg; codecs=opus",
          ptt:      true,  // Se manda como nota de voz (el formato OGG Opus es nativo y lo soportan todos los celulares)
        });
      } catch (e) {
        logger.error("Error al enviar el audio:", e.message);
      }
    } else {
      logger.error(`Falta el archivo ${audioPath}`);
    }
    await enviarPieAparte(sock, jid, pie); // un audio no lleva texto: el pie va aparte
    return;
  }

  // Fallback: convertir a string por si acaso
  await sock.sendMessage(jid, { text: conPie(String(respuesta), pie) });
}

// ── Recolección de residuos ───────────────────────────────────
// El cronograma lo carga Servicios Públicos desde su panel (/recoleccion). Si por algún motivo no hay
// cronograma o falla la lectura, Felipe manda el folleto impreso de siempre: el vecino nunca se queda sin respuesta.
const RESPALDO_RECOLECCION = {
  tipo: "imagenes",
  texto: "♻️ *Cronograma de recolección de residuos* 👇",
  archivos: ["recoleccion1.jpg", "recoleccion2.jpg"],
};
// "recolección" vuelve a mostrar la lista de todas las zonas (no coincide con ningún barrio: cae en la FAQ de Recolección)
const PIE_ZONA = "↩️ Escribí el número de otra zona para verla, o *recolección* para ver todas las zonas.";

async function enviarRecoleccion(sock, jid, respuesta, pie) {
  let r = null;
  try {
    if (respuesta.tipo === "recoleccion") {
      const texto = recoleccion.textoMenuParaVecino(respuesta.aviso || "");
      if (texto) r = { texto: conPie(texto, pie) };
    } else {
      r = recoleccion.respuestaZona(respuesta.zonaId, PIE_ZONA);
    }
  } catch (err) {
    logger.error(`Recolección: no se pudo leer el cronograma: ${err.message}`);
    r = null;
  }
  if (!r) {
    submenuActivo.delete(jid);
    await enviarRespuesta(sock, jid, RESPALDO_RECOLECCION);
    return;
  }
  const mapas = r.mapas || [];
  if (!mapas.length) {
    await sock.sendMessage(jid, { text: r.texto });
    return;
  }
  // Primero el horario y después los mapas, cada uno en su mensaje con un epígrafe corto.
  // El pie ("escribí el número de otra zona…") va en el último mapa, para que siga siendo lo último que lee el vecino.
  await sock.sendMessage(jid, { text: r.cuerpo });
  for (let i = 0; i < mapas.length; i++) {
    const m = mapas[i], ultimo = i === mapas.length - 1;
    await new Promise((res) => setTimeout(res, 400));
    await sock.sendMessage(jid, { image: m.imagen, mimetype: m.mime, caption: ultimo && r.pie ? `${m.epigrafe}\n\n${r.pie}` : m.epigrafe });
  }
}

// El panel web solo debe iniciarse una vez, no en cada reconexión de WhatsApp
let panelIniciado = false;
let checkConexionInterval = null;

// Códigos de vinculación pedidos en este arranque (ver iniciarBot)
const MAX_CODIGOS_VINCULACION = 3;

// Tiempo sin mensajes tras el cual Felipe deja de aparecer "en línea" (1 minuto)
const PRESENCIA_INACTIVA_MS = 60 * 1000;
let codigosPedidos = 0;
let avisoCodigosAgotados = false;

// Versión de WhatsApp Web que Felipe declara al conectarse. Si es vieja, WhatsApp
// rechaza la conexión con el código 405 y Felipe no vuelve a entrar.
// La fuente buena es web.whatsapp.com; el archivo del repo de Baileys quedó
// desactualizado (así fue la caída del 30/11/2026), por eso solo es respaldo.
// Se usa la más nueva de las que se consigan.
async function versionWhatsApp() {
  const opciones = { timeout: 10000 };
  const [web, repo] = await Promise.all([
    fetchLatestWaWebVersion(opciones),
    fetchLatestBaileysVersion(opciones),
  ]);
  const candidatas = [web, repo].filter((r) => r.isLatest).map((r) => r.version);
  if (!web.isLatest) {
    logger.warn(`No se pudo leer la versión de WhatsApp Web (${web.error?.message || "sin detalle"}). Si aparece el código 405, la versión quedó vieja.`);
  }
  if (!candidatas.length) return repo.version; // la que trae Baileys instalada
  return candidatas.reduce((a, b) => (b[2] > a[2] ? b : a));
}

// Motivo real de un corte, para el log. El código solo no alcanza: Baileys pone 500 cuando no
// reconoce el motivo. Acá se arma el mensaje del error y lo que mandó WhatsApp, por ejemplo:
//   Stream Errored (ack) | WhatsApp mandó: <stream:error><ack class="message" id="..."/></stream:error>
// Nunca tira error: un problema al armar el texto no puede impedir la reconexión.
function detalleCorte(error) {
  try {
    if (!error) return "sin detalle";
    const nodoATexto = (n, nivel = 0) => {
      if (!n?.tag) return "";
      const attrs = Object.entries(n.attrs || {}).map(([k, v]) => ` ${k}="${v}"`).join("");
      const c = n.content;
      let dentro = "";
      if (Array.isArray(c)) dentro = nivel < 4 ? c.map((h) => nodoATexto(h, nivel + 1)).join("") : "…";
      else if (typeof c === "string") dentro = c;
      else if (c?.length) dentro = `[${c.length} bytes]`;
      return dentro ? `<${n.tag}${attrs}>${dentro}</${n.tag}>` : `<${n.tag}${attrs}/>`;
    };
    const partes = [error.message || String(error)];
    const data = error.data;
    if (data?.tag) partes.push(`WhatsApp mandó: ${nodoATexto(data)}`);
    else if (data instanceof Error) partes.push(`Origen: ${data.code ? `${data.code} ` : ""}${data.message}`);
    else if (data) partes.push(`Datos: ${JSON.stringify(data)}`);
    return partes.join(" | ").slice(0, 1000);
  } catch (e) {
    return `no se pudo leer el detalle (${e?.message || e})`;
  }
}

// ── Confirmaciones que a Baileys se le escapan ────────────────
// WhatsApp exige confirmar todo lo que entrega. Lo que queda sin confirmar lo vuelve a mandar en
// cada conexión y, a los 50 minutos, corta con "Stream Errored (ack)". Baileys 6.7 deja dos casos así:
//  1. Los estados que llegan como <status>: no los atiende. Se confirman sin abrirlos.
//  2. Los mensajes que no puede descifrar: antes de pedirle el reenvío a quien escribió le pide una
//     copia al celular de Felipe; WhatsApp rechaza ese pedido (bad-request) y el reenvío nunca sale.
const ESPERA_CONFIRMAR_MS = 3000; // da tiempo a que salga primero el pedido de reenvío

// Caché que Baileys consulta antes de pedirle una copia al celular: si get() da true, saltea ese
// pedido y va directo al reenvío. Solo para los mensajes cifrados; el resto funciona como siempre.
function crearCacheCopias() {
  const pedidas = new Map();
  const cifrados = new Map(); // id → nodo recibido (hace falta entero para confirmarlo)
  return {
    cifrados,
    get: (id) => cifrados.has(id) || pedidas.get(id),
    set: (id, v) => { pedidas.set(id, v); },
    del: (id) => { pedidas.delete(id); },
    flushAll: () => { pedidas.clear(); },
    anotarCifrado(nodo) {
      cifrados.set(nodo.attrs.id, nodo);
      if (cifrados.size > 1000) cifrados.delete(cifrados.keys().next().value);
    },
  };
}

function confirmarLoPendiente(sock, cacheCopias) {
  const confirmar = (nodo) => sock.sendMessageAck(nodo)
    .catch((e) => logger.warn(`No se pudo confirmar a WhatsApp (${nodo.tag}): ${e?.message || e}`));

  sock.ws.on("CB:status", (nodo) => {
    if (nodo?.attrs?.id && nodo.attrs.from) confirmar(nodo);
  });

  sock.ws.on("CB:message", (nodo) => {
    const hijos = Array.isArray(nodo?.content) ? nodo.content.map((h) => h.tag) : [];
    if (nodo?.attrs?.id && hijos.includes("enc") && !hijos.includes("unavailable")) cacheCopias.anotarCifrado(nodo);
  });

  // Llega tanto "notify" como "append": los trabados vuelven a entrar al reconectar
  sock.ev.on("messages.upsert", ({ messages }) => {
    for (const msg of messages || []) {
      if (msg?.messageStubType !== WAMessageStubType.CIPHERTEXT) continue;
      const nodo = cacheCopias.cifrados.get(msg.key?.id);
      if (!nodo) continue;
      logger.warn(`🔐 No se pudo descifrar un mensaje de ${msg.key.participant || msg.key.remoteJid} (${msg.key.remoteJid === "status@broadcast" ? "estado" : "chat"}). Se le pide a su WhatsApp que lo reenvíe.`);
      setTimeout(() => confirmar(nodo), ESPERA_CONFIRMAR_MS);
    }
  });
}

// Un mensaje reenviado trae el mismo id: si ya se atendió, no se responde de nuevo.
const idsAtendidos = new Set();
function yaAtendido(key) {
  const clave = `${key.remoteJid}:${key.id}`;
  if (idsAtendidos.has(clave)) return true;
  idsAtendidos.add(clave);
  if (idsAtendidos.size > 5000) idsAtendidos.delete(idsAtendidos.values().next().value);
  return false;
}

// Duración legible de una conexión: "50 min 2 s"
function duracionConexion(desde) {
  if (!desde) return "no llegó a conectarse";
  const seg = Math.round((Date.now() - desde) / 1000);
  return `${Math.floor(seg / 60)} min ${seg % 60} s`;
}

async function iniciarBot(intentosReconexion = 0) {
  // Guarda la sesión en la carpeta ./auth para no tener que escanear
  // el QR cada vez que reinicies el bot.
  await cargarBaileys();
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_FOLDER);
  const version = await versionWhatsApp();
  if (intentosReconexion === 0) logger.info(`Conectando con la versión de WhatsApp Web ${version.join(".")}`);

  // Suprimir el ruido de "Closing session: SessionEntry" que imprime Baileys
  const consoleLogOriginal = console.log;
  console.log = (...args) => {
    if (typeof args[0] === "string" && args[0].startsWith("Closing session")) return;
    consoleLogOriginal(...args);
  };

  const cacheCopias = crearCacheCopias();
  const sock = makeWASocket({
    version,
    placeholderResendCache: cacheCopias,
    auth: state,
    logger: pino({ level: "silent" }),
    printQRInTerminal: false,
    // No aparecer "en línea" las 24 horas (además, así el celular de Felipe sigue recibiendo notificaciones).
    // Felipe se muestra en línea solo mientras responde: ver ponerEnLinea().
    markOnlineOnConnect: false,
  });

  sock.ev.on("creds.update", saveCreds);
  confirmarLoPendiente(sock, cacheCopias);
  // El panel de Recolección avisa al grupo de Prensa con esta misma conexión (ver prensa.js)
  prensa.usarSocket(sock);

  // Presencia como la de una persona: "en línea" al responder y "desconectado"
  // después de PRESENCIA_INACTIVA_MS sin mensajes.
  let enLinea = false;
  let timerPresencia = null;
  const ponerEnLinea = async () => {
    clearTimeout(timerPresencia);
    timerPresencia = setTimeout(() => {
      enLinea = false;
      sock.sendPresenceUpdate("unavailable").catch(() => {});
    }, PRESENCIA_INACTIVA_MS);
    if (!enLinea) {
      enLinea = true;
      await sock.sendPresenceUpdate("available").catch(() => {});
    }
  };

  // ── Vinculación: pairing code (servidor) o QR (local) ────────
  // Como mucho MAX_CODIGOS_VINCULACION códigos por arranque: pedir códigos sin fin
  // (uno en cada reintento) es una señal de abuso para WhatsApp.
  if (PHONE_NUMBER && !sock.authState.creds.registered && codigosPedidos >= MAX_CODIGOS_VINCULACION) {
    if (!avisoCodigosAgotados) {
      avisoCodigosAgotados = true;
      logger.warn(`📱 Ya se pidieron ${MAX_CODIGOS_VINCULACION} códigos de vinculación sin usar. No se piden más: reiniciá el servicio para pedir uno nuevo o vinculá con el QR desde /qr.`);
      notificarAlerta("vinculacion_agotada", `📱 Felipe pidió ${MAX_CODIGOS_VINCULACION} códigos de vinculación y no se usó ninguno, así que dejó de pedirlos (pedir códigos sin parar es una señal de abuso para WhatsApp). Para vincular: reiniciá el servicio en Railway y usá el código nuevo que aparece en los logs, o escaneá el QR desde /qr en el panel.`, logger);
    }
  } else if (PHONE_NUMBER && !sock.authState.creds.registered) {
    codigosPedidos++;
    // Esperar un momento antes de pedir el código
    await new Promise((r) => setTimeout(r, 3000));
    try {
      const code = await sock.requestPairingCode(PHONE_NUMBER);
      logger.info("═══════════════════════════════════════════");
      logger.info(`📱 CÓDIGO DE VINCULACIÓN (${codigosPedidos} de ${MAX_CODIGOS_VINCULACION}): ${code}`);
      logger.info("Abrí WhatsApp > Dispositivos vinculados >");
      logger.info("Vincular con número de teléfono > ingresá el código");
      logger.info("═══════════════════════════════════════════");
    } catch (err) {
      logger.error("No se pudo obtener el código de vinculación:", err.message);
    }
  }

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      // Generar QR como imagen y guardarlo en el estado para el panel web
      try {
        botState.qrCode = await QRCode.toDataURL(qr, { width: 300, margin: 2 });
        logger.info("📱 QR listo — abrí el panel en tu celular y escanealo desde /qr");
      } catch (e) {
        logger.error("No se pudo generar imagen del QR:", e.message);
      }
      // También mostrar en terminal (útil en desarrollo local)
      if (!PHONE_NUMBER) qrcode.generate(qr, { small: true });
    }

    if (connection === "close") {
      const duracion = duracionConexion(botState.connectedAt); // antes de borrar connectedAt
      botState.online      = false;
      botState.connectedAt = null;
      // Solo fijar el inicio de la caída la primera vez; los reintentos fallidos no deben reiniciar el contador de 5 min
      if (!botState.ultimaDesconexion) botState.ultimaDesconexion = Date.now();
      
      const motivo = lastDisconnect?.error?.output?.statusCode;
      botState.motivoDesconexion = motivo;

      // Casos en los que reintentar solo empeora las cosas: se frena y se avisa por correo.
      //  403: WhatsApp rechazó la cuenta (bloqueo o restricción). Insistir puede agravarlo.
      //  440: otra copia de Felipe se conectó con la misma sesión. Si las dos reintentan,
      //       se pelean sin fin y las dos les responden a los vecinos (mensajes duplicados).
      const sesionCerrada = motivo === DisconnectReason.loggedOut;
      const detenido = motivo === DisconnectReason.forbidden ? "bloqueo"
        : motivo === DisconnectReason.connectionReplaced ? "otra_sesion"
        : null;
      const debeReconectar = !sesionCerrada && !detenido;
      botState.sesionCerrada = sesionCerrada;
      botState.detenido = detenido;

      logger.warn(`❌ Conexión cerrada. Código: ${motivo} | Reconectar: ${debeReconectar}`);
      logger.warn(`🔎 Motivo del corte: ${detalleCorte(lastDisconnect?.error)} | Duró conectado: ${duracion}`);
      if (motivo === 405) {
        logger.warn(`WhatsApp rechazó la conexión (405): casi siempre es porque la versión ${version.join(".")} quedó vieja. En el próximo intento se vuelve a consultar la vigente.`);
      }

      if (detenido === "bloqueo") {
        logger.error("🚫 WhatsApp rechazó la conexión (403). Felipe deja de reintentar.");
        notificarAlerta("bloqueo", "🚫 WhatsApp rechazó la conexión de Felipe (código 403): la cuenta puede estar bloqueada o restringida. Felipe dejó de reintentar para no empeorarlo. Revisá el celular de Felipe: si WhatsApp muestra un aviso, seguí sus pasos (ahí podés pedir una revisión). Cuando esté resuelto, reiniciá el servicio en Railway.", logger);
      } else if (detenido === "otra_sesion") {
        logger.error("⚠️ Otra copia de Felipe se conectó con la misma sesión (440). Esta copia deja de reintentar.");
        notificarAlerta("otra_sesion", "⚠️ Otra copia de Felipe se conectó con la misma sesión de WhatsApp (código 440), por ejemplo en otra computadora. Esta copia dejó de reintentar para no pelearse con la otra ni duplicar respuestas. Apagá la otra copia y reiniciá el servicio en Railway.", logger);
      } else if (debeReconectar) {
        const tiempos = [2000, 5000, 10000, 30000, 60000];
        const espera = tiempos[Math.min(intentosReconexion, tiempos.length - 1)];
        logger.info(`Intentando reconectar en ${espera / 1000}s (Intento ${intentosReconexion + 1})...`);
        
        setTimeout(() => {
          arrancarBot(intentosReconexion + 1);
        }, espera);
      } else {
        logger.error("🔒 Sesión cerrada. Borrá la carpeta 'auth' y reiniciá el servicio en Railway.");
        notificarAlerta("loggedOut", "🔒 Sesión de WhatsApp cerrada. Se requiere escanear el QR de nuevo. Entrá a /qr en el panel admin.", logger);
      }
    } else if (connection === "open") {
      // Avisar la recuperación solo si se había avisado la caída prolongada (>5 min)
      if (botState.alertaCaidaEnviada) {
        notificarAlerta("recuperacion", "✅ Felipe volvió a estar en línea tras una caída de más de 5 minutos.", logger);
        botState.alertaCaidaEnviada = false;
      }
      botState.online      = true;
      botState.connectedAt = Date.now();
      botState.qrCode      = null;  // ya no se necesita el QR
      botState.ultimaDesconexion = null;
      botState.motivoDesconexion = null;
      botState.sesionCerrada = false;
      botState.detenido = null;
      intentosReconexion = 0; // reset
      logger.info("✅ Bot conectado y funcionando.");
    }

  });
  
  // Revisión periódica de desconexión prologada
  if (!checkConexionInterval) {
    checkConexionInterval = setInterval(() => {
      // Si Felipe se frenó a propósito (sesión cerrada, bloqueo u otra copia) ya se mandó su propio aviso
      if (!botState.online && botState.ultimaDesconexion && !botState.sesionCerrada && !botState.detenido) {
        const caidaMs = Date.now() - botState.ultimaDesconexion;
        if (caidaMs > 5 * 60 * 1000 && !botState.alertaCaidaEnviada) { // 5 minutos, un solo aviso por caída
          botState.alertaCaidaEnviada = true;
          notificarAlerta("caida_prolongada", `⚠️ Felipe lleva más de 5 minutos desconectado. Reintentando reconexión internamente.`, logger);
        }
      }
    }, 60000);
  }

  // ── Escucha de mensajes entrantes ────────────────────────────
  // WhatsApp puede entregar varios mensajes en una misma tanda (p. ej. dos vecinos que escriben
  // en el mismo segundo). Se procesan TODOS: antes solo se miraba el primero y el resto se perdía.
  // Los de un mismo vecino van en orden (importa en los reclamos). A los vecinos distintos se los
  // atiende escalonados, como una persona que va abriendo los chats pendientes: como mucho
  // MAX_VECINOS_A_LA_VEZ al mismo tiempo y con una pausa entre uno y otro. Así, al reconectarse
  // después de una caída, Felipe no larga una ráfaga de respuestas juntas (cara de bot ante WhatsApp).
  const manejarUpsert = async ({ messages, type }) => {
    if (type !== "notify") return;

    const porVecino = new Map();
    for (const msg of messages || []) {
      // Lo que se va a ignorar igual (propios, vacíos, grupos, estados) no ocupa turno ni genera pausa
      const jid = msg?.key?.remoteJid || "";
      if (!msg?.message || msg.key.fromMe) continue;
      if (!jid.endsWith("@s.whatsapp.net") && !jid.endsWith("@lid")) continue;
      if (yaAtendido(msg.key)) continue;
      if (!porVecino.has(jid)) porVecino.set(jid, []);
      porVecino.get(jid).push(msg);
    }

    const pendientes = [...porVecino.values()];
    if (pendientes.length > 1) logger.info(`📬 Llegaron mensajes de ${pendientes.length} vecinos juntos: se atienden escalonados.`);

    const atenderVecino = async (lista) => {
      for (const msg of lista) {
        try {
          await manejarMensaje(msg);
        } catch (err) {
          logger.error("Error procesando mensaje entrante:", err?.message || err);
        }
      }
    };

    let siguiente = 0;
    const turno = async () => {
      while (siguiente < pendientes.length) {
        const i = siguiente++;
        if (i > 0) await dormir(azar(...PAUSA_ENTRE_VECINOS_MS));
        await atenderVecino(pendientes[i]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(MAX_VECINOS_A_LA_VEZ, pendientes.length) }, turno));
  };

  const manejarMensaje = async (msg) => {
    if (!msg?.message || msg.key.fromMe) return;

    // Solo chats de personas: número de teléfono (@s.whatsapp.net) o identificador LID (@lid).
    // Quedan afuera grupos, estados de otros (status@broadcast), canales (@newsletter) y cualquier otro tipo.
    const remitente = msg.key.remoteJid || "";
    if (!remitente.endsWith("@s.whatsapp.net") && !remitente.endsWith("@lid")) return;

    // Contenido real del mensaje (desarma envoltorios como mensajes temporales o de una sola vista)
    const contenido = normalizeMessageContent(msg.message) || {};

    // Texto normal, selección de lista interactiva o epígrafe de una foto/video
    let texto =
      contenido.conversation ||
      contenido.extendedTextMessage?.text ||
      contenido.listResponseMessage?.singleSelectReply?.selectedRowId ||
      contenido.imageMessage?.caption ||
      contenido.videoMessage?.caption ||
      "";
    const esImagenOVideo = Boolean(contenido.imageMessage || contenido.videoMessage);
    const audioMsg = contenido.audioMessage;

    // Lo que no es un mensaje para responder (reacciones, mensajes borrados o editados, votos de
    // encuestas, stickers...) se ignora del todo: sin ponerse en línea ni confirmar la lectura.
    // La app oficial nunca marca como leída una reacción o un borrado.
    if (!texto && !esImagenOVideo && !audioMsg) return;

    // ── Rate limiting ─────────────────────────────────────────
    const estadoVentana = controlarVentana(remitente);
    if (estadoVentana !== "ok") {
      // Se loguea solo la primera vez que se excede, para no llenar los logs
      if (estadoVentana === "excedido") {
        logger.warn(`🚫 ${remitente} superó ${VENTANA_MAX_MSGS} mensajes/min. Se ignoran sus mensajes hasta que baje el ritmo.`);
      }
      return;
    }
    if (enCooldown(remitente)) {
      logger.warn(`⏳ Rate limit activo para ${remitente}, mensaje ignorado.`);
      return;
    }

    // Como la app oficial: aparecer en línea y marcar el mensaje como leído antes de responder
    await ponerEnLinea();
    await sock.readMessages([msg.key]).catch((e) => logger.warn(`No se pudo marcar como leído: ${e.message}`));

    // ── Imágenes o videos sin texto ───────────────────────────
    if (!texto && esImagenOVideo) {
      const esVideo = Boolean(contenido.videoMessage);
      logger.info(`📷 ${esVideo ? "Video" : "Imagen"} sin texto de ${remitente}`);

      // En medio de un reclamo: pedir la respuesta por texto o audio y mantener el paso actual
      if (reclamos.reclamoActivo(remitente)) {
        await responderTexto(sock, remitente,
          `📷 Por ahora no puedo ver ${esVideo ? "videos" : "fotos"}. Respondeme con un *mensaje de texto o un audio* para seguir con tu reclamo, o escribí *cancelar* para salir.`);
        return;
      }
      registrarRespuesta(remitente);
      registrarMensaje({
        jid: remitente,
        pregunta: esVideo ? "🎥 [Video]" : "📷 [Imagen]",
        faqDisparada: "media_sin_texto",
        respondido: true,
      });
      await responderTexto(sock, remitente,
        `📷 ¡Recibí tu ${esVideo ? "video" : "imagen"}! Por ahora no puedo ver ${esVideo ? "videos" : "fotos"}.\n\n` +
        "Si es por un *reclamo*, escribí *4* y te ayudo a cargarlo.\n\n" +
        "También podés escribirme tu consulta con texto o mandar *menú* para ver las opciones.");
      return;
    }

    // ── Notas de voz / audios: transcribir con Groq ───────────
    let esAudio = false;
    if (!texto && audioMsg) {
      esAudio = true;
      const pedirTexto = "🎙️ ¡Perdón! No pude escuchar tu audio. ¿Me lo escribís? También podés escribir *menú* para ver las opciones.";
      const segundos = audioMsg.seconds || 0;

      if (!transcripcionDisponible()) {
        await responderTexto(sock, remitente, pedirTexto);
        return;
      }
      if (segundos > MAX_SEGUNDOS_AUDIO) {
        await responderTexto(sock, remitente,
          `🎙️ Tu audio es un poco largo (más de ${MAX_SEGUNDOS_AUDIO} segundos). ¿Me lo podés mandar más cortito o escribirlo?`);
        return;
      }

      try {
        const buffer = await downloadMediaMessage(msg, "buffer", {});
        texto = await transcribirAudio(buffer);
        logger.info(`🎙️ Audio de ${remitente} (${segundos}s) transcripto: ${reclamos.reclamoActivo(remitente) ? "[oculto: reclamo en curso]" : `"${texto}"`}`);
      } catch (err) {
        logger.error(`🎙️ Error transcribiendo audio de ${remitente}: ${err.message}`);
        await responderTexto(sock, remitente, pedirTexto);
        return;
      }

      if (!texto) {
        await responderTexto(sock, remitente, pedirTexto);
        return;
      }
    }

    if (!texto) return;

    // ── Reclamo en curso: la conversación guiada tiene prioridad ──
    // No se loguea ni se guarda el texto en "mensajes" porque incluye datos personales (DNI, nombre).
    if (reclamos.reclamoActivo(remitente)) {
      try {
        registrarRespuesta(remitente);

        if (reclamos.esCancelacion(texto)) {
          reclamos.cancelarReclamo(remitente);
          registrarMensaje({ jid: remitente, pregunta: "[Reclamo cancelado]", faqDisparada: "reclamo_cancelado", respondido: true });
          await responderTexto(sock, remitente, "❌ Cancelé tu reclamo. No se guardó nada.");
          await new Promise((r) => setTimeout(r, 600));
          await enviarRespuesta(sock, remitente, bienvenida);
          return;
        }

        const telefono = (msg.key.senderPn || remitente).split("@")[0];
        const { mensaje, terminado, tipo } = reclamos.procesarReclamo(remitente, texto, telefono, { viaAudio: esAudio });
        // Eligió "3. Volver al menú principal" antes de empezar: directo al menú
        if (tipo === "menu") {
          registrarMensaje({ jid: remitente, pregunta: "[Volver al menú desde Reclamos]", faqDisparada: "volver", respondido: true });
          await simularEscritura(sock, remitente, largoDeRespuesta(bienvenida));
          await enviarRespuesta(sock, remitente, bienvenida);
          return;
        }
        const marca = tipo === "alta"
          ? ["[Reclamo registrado]", "reclamo_registrado"]
          : tipo === "consulta"
            ? ["[Consulta de reclamo]", "reclamo_consulta"]
            : ["[Reclamo en curso]", "reclamo_paso"];
        registrarMensaje({ jid: remitente, pregunta: marca[0], faqDisparada: marca[1], respondido: true });
        await responderTexto(sock, remitente, mensaje);
        if (terminado && tipo === "alta") logger.info(`📢 Reclamo nuevo registrado desde ${remitente}.`);
      } catch (err) {
        logger.error(`Error en reclamo de ${remitente}:`, err.message);
      }
      return;
    }

    logger.info(`📩 Mensaje de ${remitente}: ${texto}`);

    try {
      const { respuesta, faq, respondido, enviarVolver, sensible, tambienSaludMental } = buscarRespuesta(texto, remitente);

      registrarRespuesta(remitente);
      // Mensajes de salud mental: no se guarda el texto del vecino (dato sensible),
      // pero sí se levanta una alerta en el panel con su teléfono para poder contactarlo.
      if (sensible) {
        const real = msg.key.senderPn || remitente;
        const tel = real.split("@")[0];
        const esLid = !real.endsWith("@s.whatsapp.net");
        if (sensible === "violencia_genero") {
          registrarAlertaViolenciaGenero(tel, esLid);
          logger.warn(`💜 Alerta de violencia de género registrada (${tel}).`);
        }
        if (sensible === "salud_mental" || tambienSaludMental) {
          registrarAlertaSaludMental(tel, esLid);
          logger.warn(`🧡 Alerta de salud mental registrada (${tel}).`);
        }
      }
      registrarMensaje({
        jid: remitente,
        pregunta: sensible ? (sensible === "violencia_genero" ? "[Violencia de género]" : "[Salud mental]") : esAudio ? `🎙️ ${texto}` : texto,
        faqDisparada: faq,
        respondido,
      });

      // Pausa de lectura + "escribiendo...". Si es un tema sensible (violencia, salud mental)
      // se usa la pausa mínima: ahí importa responder rápido.
      await simularEscritura(sock, remitente, sensible ? 0 : largoDeRespuesta(respuesta));

      // El "cómo volver al menú" va dentro de la misma respuesta (menos mensajes enviados)
      await enviarRespuesta(sock, remitente, respuesta, enviarVolver ? PIE_VOLVER : null);

      logger.info(`✉️  Respuesta enviada a ${remitente} [faq: ${faq || "sin match"}].`);
    } catch (err) {
      logger.error(`No se pudo enviar respuesta a ${remitente}:`, err.message);
    }
  };

  // Cualquier error en un mensaje se loguea y NO tumba el proceso (una promesa rechazada sin manejar lo mata)
  sock.ev.on("messages.upsert", (ev) => {
    manejarUpsert(ev).catch((err) => logger.error("Error procesando mensaje entrante:", err?.message || err));
  });

  // ── Arrancar panel web (solo la primera vez, no en reconexiones) ──
  if (!panelIniciado) {
    iniciarPanel(logger);
    iniciarBackups(logger, notificarAlerta);
    clima.iniciarClima(logger, notificarAlerta);
    pronosticoTiempo.iniciarPronostico(logger);
    panelIniciado = true;
  }
}

// Arranca (o re-arranca) el bot. Si iniciarBot() falla antes de conectar (p. ej. sin internet
// al pedir la versión de WhatsApp), reintenta con espera creciente en vez de quedar muerto.
const ESPERAS_REINTENTO = [2000, 5000, 10000, 30000, 60000];
function arrancarBot(intento = 0) {
  iniciarBot(intento).catch((err) => {
    const espera = ESPERAS_REINTENTO[Math.min(intento, ESPERAS_REINTENTO.length - 1)];
    logger.error(`Error crítico al iniciar el bot: ${err?.message || err}. Reintento en ${espera / 1000}s.`);
    setTimeout(() => arrancarBot(intento + 1), espera);
  });
}

// Red de seguridad global: loguear y seguir, en vez de que el proceso muera por un error suelto.
process.on("unhandledRejection", (reason) => {
  logger.error("Promesa rechazada sin manejar:", reason?.message || reason);
});
process.on("uncaughtException", (err) => {
  logger.error("Excepción no capturada:", err?.stack || err);
  notificarAlerta("error_no_capturado", `🚨 Felipe tuvo un error inesperado: ${String(err?.message || err).slice(0, 300)}`, logger);
});

arrancarBot();

