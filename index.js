// ============================================================
// BOT DE WHATSAPP - MUNICIPIO
// Librería: Baileys (@whiskeysockets/baileys)
// No usa navegador/Puppeteer -> mucho más estable que whatsapp-web.js
// ============================================================

// Baileys 7 es un módulo ESM: se carga con import() dinámico dentro de iniciarBot().
let makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion,
    downloadMediaMessage, generateWAMessage;
async function cargarBaileys() {
  if (makeWASocket) return;
  const b = await import("@whiskeysockets/baileys");
  makeWASocket              = b.default || b.makeWASocket;
  useMultiFileAuthState     = b.useMultiFileAuthState;
  DisconnectReason          = b.DisconnectReason;
  fetchLatestBaileysVersion = b.fetchLatestBaileysVersion;
  downloadMediaMessage      = b.downloadMediaMessage;
  generateWAMessage         = b.generateWAMessage;
}
const qrcode         = require("qrcode-terminal");
const QRCode         = require("qrcode");          // genera imagen PNG del QR para el panel
const pino = require("pino");
const fs = require("fs");
const path = require("path");
const { faqs, charla, submenus, bienvenida, noEntendido } = require("./faqs");
const reclamos = require("./reclamos");
const { registrarMensaje, registrarContacto, getContactosConocidos, registrarAlertaSaludMental, registrarAlertaViolenciaGenero } = require("./db");
const { iniciarPanel }     = require("./panel");
const botState             = require("./state");
const { notificarAlerta }  = require("./alertas");
const { iniciarBackups }    = require("./backup");
const clima                = require("./clima");
const { transcribirAudio, transcripcionDisponible, MAX_SEGUNDOS_AUDIO } = require("./transcripcion");

// ── Configuración ────────────────────────────────────────────
// Carpeta donde Baileys guarda la sesión de WhatsApp
const AUTH_FOLDER = process.env.AUTH_FOLDER || "auth";

// Número de teléfono del bot para vinculación sin QR (recomendado en servidores).
// Formato: código de país + número, sin +, sin espacios. Ej: 5493834403982
// Si está definido, el bot muestra un código de 8 dígitos en los logs en lugar del QR.
const PHONE_NUMBER = process.env.PHONE_NUMBER || null;

// JID del grupo privado desde donde se publican estados de WhatsApp.
// El bot detecta automáticamente los JIDs de los grupos que le escriben (ver logs).
// Formato: 120363XXXXXXXXXX@g.us
const STATUS_GRUPO_ID = process.env.STATUS_GRUPO_ID || null;

// Rate limiting: un usuario debe esperar COOLDOWN_MS entre respuestas
// para evitar que el bot responda en bucle o sea abusado.
// En 0 = desactivado (los mensajes seguidos se responden siempre).
const COOLDOWN_MS = 0;

// Límite por ventana: máximo VENTANA_MAX_MSGS mensajes por usuario cada VENTANA_MS.
// Si lo supera, sus mensajes se ignoran (sin responder) hasta que la ventana se libere.
const VENTANA_MS       = 60 * 1000;
const VENTANA_MAX_MSGS = 50;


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
// un reclamo en curso (ese flujo se atiende antes, en manejarUpsert).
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
  const plano = textoPlano(texto);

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
  if (activo && Date.now() - activo.ts < SUBMENU_TTL_MS) {
    const opcion = submenus[activo.id].opciones[plano];
    if (opcion) {
      return { respuesta: opcion.respuesta, faq: `${activo.id}_${plano}`, respondido: true, enviarVolver: true };
    }
  }

  // FAQs del municipio: gana la coincidencia MÁS ESPECÍFICA (palabra clave más larga),
  // así "en qué calle está la casa de la juventud" va a Juventud y no a Reclamos.
  // Se revisan antes que saludos y nombre: "Hola, quiero hacer un reclamo" debe abrir Reclamos.
  let mejor = null, mejorLargo = 0;
  for (const item of faqs) {
    for (const kw of item.palabras_clave) {
      if (!contienePalabra(plano, kw)) continue;
      const largo = textoPlano(normalizar(kw)).length;
      if (largo > mejorLargo) { mejor = item; mejorLargo = largo; }
    }
  }
  if (mejor) {
    if (mejor.respuesta.tipo === "submenu") {
      submenuActivo.set(jid, { id: mejor.respuesta.id, ts: Date.now() });
    } else {
      submenuActivo.delete(jid);
    }
    const enviarVolver = mejor.enviarVolver !== undefined ? mejor.enviarVolver : true;
    return { respuesta: mejor.respuesta, faq: mejor.palabras_clave[0], respondido: true, enviarVolver };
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

  if (SALUDOS.some((s) => contienePalabra(plano, s))) {
    submenuActivo.delete(jid);
    return { respuesta: bienvenida, faq: "bienvenida", respondido: true, enviarVolver: false };
  }

  // Ninguna FAQ del municipio: probar charla casual
  const conv = buscarCharla(texto);
  if (conv) {
    return { respuesta: elegir(conv.respuesta), faq: `charla:${conv.palabras_clave[0] || "risa"}`, respondido: true, enviarVolver: false };
  }

  return { respuesta: noEntendido, faq: null, respondido: false, enviarVolver: false };
}

// ── Despachador de respuestas según tipo ─────────────────────
// Soporta: string (texto), { tipo: "ubicacion", ... }, { tipo: "lista", ... }
async function enviarRespuesta(sock, jid, respuesta) {
  if (typeof respuesta === "string") {
    await sock.sendMessage(jid, { text: respuesta });
    return;
  }
  if (respuesta.tipo === "submenu") {
    await sock.sendMessage(jid, { text: respuesta.texto });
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
    } else {
      logger.error(`Falta el archivo ${docPath}`);
      await sock.sendMessage(jid, {
        text: "⚠️ Por el momento no puedo enviarte el documento. Consultalo en la web: https://valleviejo.gob.ar/",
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
    return;
  }

  if (respuesta.tipo === "bienvenida") {
    // Solo el texto del menú (el audio ahora se manda con la opción "Saludo especial")
    await sock.sendMessage(jid, { text: respuesta.texto });
    // Mensaje aparte debajo del menú: invitar a agendar el número para ver los estados
    await new Promise((r) => setTimeout(r, 600));
    await sock.sendMessage(jid, {
      text: "📲 *¡Agendá mi número!* Así vas a poder ver mis *estados*, donde publico novedades del municipio, y no te perdés ninguna.",
    });
    // Si el SMN tiene una alerta (amarilla/naranja/roja) para Valle Viejo, avisarle al vecino (una vez por conversación)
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
    return;
  }

  // Fallback: convertir a string por si acaso
  await sock.sendMessage(jid, { text: String(respuesta) });
}

// ── Publicador de estados de WhatsApp ────────────────────────
// WhatsApp rechaza (ack error 479) los estados armados como los arma Baileys por defecto
// en cuentas migradas a LID. Baileys lo esconde y sendMessage "funciona" igual.
// Por eso: armamos el estado a mano, esperamos el ACK real del servidor y, si lo rechaza,
// probamos variantes de formato una tras otra hasta que alguna sea aceptada.
// Una variante rechazada NO publica nada, así que no hay estados duplicados.
// Cuando una funciona, queda recordada y se loguea su nombre (podés fijarla con STATUS_VARIANTE).
const crypto = require("crypto");
const META_STATUS = [{ tag: "meta", attrs: { status_setting: "contacts" } }];
const VARIANTES_ESTADO = [
  { nombre: "lid-sinattr",      lid: true,  attr: null },
  { nombre: "lid-meta",         lid: true,  attr: null,  meta: true },
  { nombre: "lid-attrlid-meta", lid: true,  attr: "lid", meta: true },
  { nombre: "pn-sinattr",       lid: false, attr: null },
  { nombre: "pn-meta",          lid: false, attr: null,  meta: true },
  { nombre: "pn-attrpn",        lid: false, attr: "pn" },
  { nombre: "lid-attrlid",      lid: true,  attr: "lid" },
  // Diagnóstico: solo al propio bot. Si esta funciona y las otras no, el problema son los destinatarios.
  { nombre: "solo-propio-lid",  lid: true,  attr: null,  soloPropio: true },
];
let varianteOk = process.env.STATUS_VARIANTE || null;

function esperarAckEstado(sock, id, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const fin = (r) => { clearTimeout(t); sock.ws.off("CB:ack,class:message", onAck); resolve(r); };
    const onAck = (node) => {
      if (node?.attrs?.id !== id) return;
      fin(node.attrs.error ? { ok: false, error: node.attrs.error } : { ok: true });
    };
    const t = setTimeout(() => fin({ ok: false, error: "timeout (sin ack)" }), timeoutMs);
    sock.ws.on("CB:ack,class:message", onAck);
  });
}

async function armarDestinatariosEstado(sock, { lid, soloPropio }) {
  const sinDevice = (j) => (j || "").replace(/:\d+(?=@)/, "");
  const crudos = new Set();
  const creds = sock.authState?.creds;
  const propioPN  = sinDevice(creds?.me?.id || sock.user?.id);
  const propioLID = sinDevice(creds?.me?.lid || sock.user?.lid);
  if (propioPN)  crudos.add(propioPN);
  if (propioLID) crudos.add(propioLID);
  if (!soloPropio) {
    if (PHONE_NUMBER) crudos.add(`${PHONE_NUMBER}@s.whatsapp.net`);
    for (const n of (process.env.STATUS_DESTINATARIOS || "").split(",")) {
      const num = n.trim().replace(/\D/g, "");
      if (num) crudos.add(`${num}@s.whatsapp.net`);
    }
    for (const jid of getContactosConocidos()) crudos.add(sinDevice(jid));
  }

  const map = sock.signalRepository?.lidMapping;
  const final = new Map(); // user -> jid (dedupe por usuario)
  let omitidos = 0;
  for (const jid of crudos) {
    const esLid = jid.endsWith("@lid");
    if (!esLid && !jid.endsWith("@s.whatsapp.net")) continue;
    let destino = jid;
    try {
      if (lid && !esLid)      destino = sinDevice(await map.getLIDForPN(jid));
      else if (!lid && esLid) destino = sinDevice(await map.getPNForLID(jid));
    } catch { destino = null; }
    if (!destino) { omitidos++; continue; }
    final.set(destino.split("@")[0], destino);
  }
  if (omitidos) logger.warn(`📢 [Estados] ${omitidos} contacto(s) sin equivalencia ${lid ? "LID" : "teléfono"}, omitidos.`);
  return [...final.values()];
}

async function manejarMensajeEstado(sock, msg) {
  const imagen = msg.message?.imageMessage;
  const video  = msg.message?.videoMessage;

  if (!imagen && !video) return;

  const tipo    = imagen ? "imagen" : "video";
  const caption = imagen?.caption || video?.caption || "";

  try {
    logger.info(`📢 [Estados] Procesando ${tipo}...`);
    const buffer = await downloadMediaMessage(msg, "buffer", {});
    const contenido = imagen ? { image: buffer, caption } : { video: buffer, caption, gifPlayback: false };
    const fullMsg = await generateWAMessage("status@broadcast", contenido, {
      logger: pino({ level: "silent" }),
      userJid: sock.user.id,
      upload: sock.waUploadToServer,
    });

    // Primero la variante que ya funcionó (o la fijada por env); después el resto.
    const orden = [...VARIANTES_ESTADO].sort((x, y) => (y.nombre === varianteOk) - (x.nombre === varianteOk));
    const errores = [];
    let publicado = null, nDest = 0;

    for (const v of orden) {
      if (process.env.STATUS_VARIANTE && v.nombre !== process.env.STATUS_VARIANTE) continue;
      const statusJidList = await armarDestinatariosEstado(sock, v);
      const id = "3EB0" + crypto.randomBytes(9).toString("hex").toUpperCase();
      logger.info(`📢 [Estados] Probando variante "${v.nombre}" → ${statusJidList.length} destinatario(s): ${statusJidList.join(", ")}`);
      const ackPromesa = esperarAckEstado(sock, id);
      try {
        await sock.relayMessage("status@broadcast", fullMsg.message, {
          messageId: id,
          statusJidList,
          additionalAttributes: v.attr ? { addressing_mode: v.attr } : {},
          additionalNodes: v.meta ? META_STATUS : undefined,
        });
      } catch (e) {
        errores.push(`${v.nombre}: ${e.message}`);
        logger.warn(`📢 [Estados] Variante "${v.nombre}" falló al enviar: ${e.message}`);
        continue;
      }
      const ack = await ackPromesa;
      if (ack.ok) { publicado = v; nDest = statusJidList.length; break; }
      errores.push(`${v.nombre}: ${ack.error}`);
      logger.warn(`📢 [Estados] Variante "${v.nombre}" rechazada por el servidor (error ${ack.error}).`);
    }

    if (!publicado) throw new Error(`todas las variantes fueron rechazadas → ${errores.join(" | ")}`);

    varianteOk = publicado.nombre;
    logger.info(`📢 [Estados] ✅ ACEPTADO con la variante "${publicado.nombre}" (${nDest} destinatarios, ${tipo}). Fijala con STATUS_VARIANTE=${publicado.nombre}`);
    await sock.sendMessage(msg.key.remoteJid, { react: { text: "✅", key: msg.key } });
  } catch (err) {
    logger.error(`📢 [Estados] Error: ${err.message}`);
    await sock.sendMessage(msg.key.remoteJid, { react: { text: "❌", key: msg.key } }).catch(() => {});
  }
}

// El panel web solo debe iniciarse una vez, no en cada reconexión de WhatsApp
let panelIniciado = false;
let checkConexionInterval = null;

async function iniciarBot(intentosReconexion = 0) {
  // Guarda la sesión en la carpeta ./auth para no tener que escanear
  // el QR cada vez que reinicies el bot.
  await cargarBaileys();
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_FOLDER);
  const { version } = await fetchLatestBaileysVersion();

  // Suprimir el ruido de "Closing session: SessionEntry" que imprime Baileys
  const consoleLogOriginal = console.log;
  console.log = (...args) => {
    if (typeof args[0] === "string" && args[0].startsWith("Closing session")) return;
    consoleLogOriginal(...args);
  };

  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: "silent" }),
    printQRInTerminal: false,
  });

  sock.ev.on("creds.update", saveCreds);

  // ── Vinculación: pairing code (servidor) o QR (local) ────────
  if (PHONE_NUMBER && !sock.authState.creds.registered) {
    // Esperar un momento antes de pedir el código
    await new Promise((r) => setTimeout(r, 3000));
    try {
      const code = await sock.requestPairingCode(PHONE_NUMBER);
      logger.info("═══════════════════════════════════════════");
      logger.info(`📱 CÓDIGO DE VINCULACIÓN: ${code}`);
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
      botState.online      = false;
      botState.connectedAt = null;
      // Solo fijar el inicio de la caída la primera vez; los reintentos fallidos no deben reiniciar el contador de 5 min
      if (!botState.ultimaDesconexion) botState.ultimaDesconexion = Date.now();
      
      const motivo = lastDisconnect?.error?.output?.statusCode;
      botState.motivoDesconexion = motivo;
      
      const debeReconectar = motivo !== DisconnectReason.loggedOut;
      botState.sesionCerrada = !debeReconectar;

      logger.warn(`❌ Conexión cerrada. Código: ${motivo} | Reconectar: ${debeReconectar}`);
      
      if (debeReconectar) {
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
      intentosReconexion = 0; // reset
      logger.info("✅ Bot conectado y funcionando.");
    }

  });
  
  // Revisión periódica de desconexión prologada
  if (!checkConexionInterval) {
    checkConexionInterval = setInterval(() => {
      if (!botState.online && botState.ultimaDesconexion) {
        const caidaMs = Date.now() - botState.ultimaDesconexion;
        if (caidaMs > 5 * 60 * 1000 && !botState.alertaCaidaEnviada) { // 5 minutos, un solo aviso por caída
          botState.alertaCaidaEnviada = true;
          notificarAlerta("caida_prolongada", `⚠️ Felipe lleva más de 5 minutos desconectado. Reintentando reconexión internamente.`, logger);
        }
      }
    }, 60000);
  }

  // ── Contactos: guardar JIDs para estados ─────────────────────
  // Baileys emite contacts.upsert al conectar y cuando llegan nuevos contactos.
  // Guardamos tanto @s.whatsapp.net como @lid (multi-device); excluimos grupos/broadcast.
  sock.ev.on("contacts.upsert", (contacts) => {
    let guardados = 0;
    for (const contact of contacts) {
      if (contact.id && !contact.id.endsWith("@g.us") && !contact.id.endsWith("@broadcast")) {
        registrarContacto(contact.id);
        guardados++;
      }
      // Si el contacto trae su número real (contact.jid), guardarlo: es el que sirve para estados
      if (contact.jid && contact.jid.endsWith("@s.whatsapp.net")) {
        registrarContacto(contact.jid);
      }
    }
    if (guardados > 0) logger.info(`📇 [Contactos] ${guardados} contacto(s) sincronizado(s) en DB.`);
  });

  // ── Escucha de mensajes entrantes ────────────────────────────
  const manejarUpsert = async ({ messages, type }) => {
    if (type !== "notify") return;

    const msg = messages[0];
    if (!msg.message || msg.key.fromMe) return;

    // Ignorar estados de contactos (status@broadcast) para no responderlos
    if (msg.key.remoteJid === "status@broadcast") return;

    // Solo responder en chats individuales, no en grupos...
    // EXCEPCIÓN: el grupo de estados se maneja aparte.
    const esGrupo = msg.key.remoteJid?.endsWith("@g.us");
    if (esGrupo) {
      // Logear el JID del grupo para facilitar la config de STATUS_GRUPO_ID
      if (!STATUS_GRUPO_ID) {
        logger.info(`[Grupos] Mensaje de grupo detectado. JID: ${msg.key.remoteJid} — copialo a la variable STATUS_GRUPO_ID si es el grupo de estados.`);
      }
      // Si es el grupo de estados configurado, procesar como publicación
      if (STATUS_GRUPO_ID && msg.key.remoteJid === STATUS_GRUPO_ID) {
        await manejarMensajeEstado(sock, msg);
      }
      return;
    }

    const remitente = msg.key.remoteJid;

    // Registrar el JID en la DB para poder usarlo como destinatario de estados
    registrarContacto(remitente);
    // Si el chat viene como @lid, WhatsApp manda el número real en key.senderPn:
    // lo guardamos porque los estados solo se pueden dirigir a números de teléfono.
    if (msg.key.senderPn && msg.key.senderPn.endsWith("@s.whatsapp.net")) {
      registrarContacto(msg.key.senderPn);
    }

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

    // Captura texto normal Y selecciones de lista interactiva
    let texto =
      msg.message.conversation ||
      msg.message.extendedTextMessage?.text ||
      msg.message.listResponseMessage?.singleSelectReply?.selectedRowId ||
      msg.message.imageMessage?.caption ||
      msg.message.videoMessage?.caption ||
      "";

    // ── Imágenes o videos sin texto ───────────────────────────
    if (!texto && (msg.message.imageMessage || msg.message.videoMessage)) {
      const esVideo = Boolean(msg.message.videoMessage);
      logger.info(`📷 ${esVideo ? "Video" : "Imagen"} sin texto de ${remitente}`);

      // En medio de un reclamo: pedir la respuesta por texto o audio y mantener el paso actual
      if (reclamos.reclamoActivo(remitente)) {
        await sock.sendMessage(remitente, {
          text: `📷 Por ahora no puedo ver ${esVideo ? "videos" : "fotos"}. Respondeme con un *mensaje de texto o un audio* para seguir con tu reclamo, o escribí *cancelar* para salir.`,
        });
        return;
      }
      registrarRespuesta(remitente);
      registrarMensaje({
        jid: remitente,
        pregunta: esVideo ? "🎥 [Video]" : "📷 [Imagen]",
        faqDisparada: "media_sin_texto",
        respondido: true,
      });
      await sock.sendPresenceUpdate("composing", remitente);
      await new Promise((r) => setTimeout(r, 600));
      await sock.sendMessage(remitente, {
        text:
          `📷 ¡Recibí tu ${esVideo ? "video" : "imagen"}! Por ahora no puedo ver ${esVideo ? "videos" : "fotos"}.\n\n` +
          "Si es por un *reclamo*, escribí *4* y te ayudo a cargarlo.\n\n" +
          "También podés escribirme tu consulta con texto o mandar *menú* para ver las opciones.",
      });
      return;
    }

    // ── Notas de voz / audios: transcribir con Groq ───────────
    let esAudio = false;
    const audioMsg = msg.message.audioMessage;
    if (!texto && audioMsg) {
      esAudio = true;
      const pedirTexto = "🎙️ ¡Perdón! No pude escuchar tu audio. ¿Me lo escribís? También podés escribir *menú* para ver las opciones.";
      const segundos = audioMsg.seconds || 0;

      if (!transcripcionDisponible()) {
        await sock.sendMessage(remitente, { text: pedirTexto });
        return;
      }
      if (segundos > MAX_SEGUNDOS_AUDIO) {
        await sock.sendMessage(remitente, {
          text: `🎙️ Tu audio es un poco largo (más de ${MAX_SEGUNDOS_AUDIO} segundos). ¿Me lo podés mandar más cortito o escribirlo?`,
        });
        return;
      }

      try {
        await sock.sendPresenceUpdate("composing", remitente);
        const buffer = await downloadMediaMessage(msg, "buffer", {});
        texto = await transcribirAudio(buffer);
        logger.info(`🎙️ Audio de ${remitente} (${segundos}s) transcripto: ${reclamos.reclamoActivo(remitente) ? "[oculto: reclamo en curso]" : `"${texto}"`}`);
      } catch (err) {
        logger.error(`🎙️ Error transcribiendo audio de ${remitente}: ${err.message}`);
        await sock.sendMessage(remitente, { text: pedirTexto });
        return;
      }

      if (!texto) {
        await sock.sendMessage(remitente, { text: pedirTexto });
        return;
      }
    }

    if (!texto) return;

    // ── Reclamo en curso: la conversación guiada tiene prioridad ──
    // No se loguea ni se guarda el texto en "mensajes" porque incluye datos personales (DNI, nombre).
    if (reclamos.reclamoActivo(remitente)) {
      try {
        registrarRespuesta(remitente);
        await sock.sendPresenceUpdate("composing", remitente);
        await new Promise((r) => setTimeout(r, 800));

        if (reclamos.esCancelacion(texto)) {
          reclamos.cancelarReclamo(remitente);
          registrarMensaje({ jid: remitente, pregunta: "[Reclamo cancelado]", faqDisparada: "reclamo_cancelado", respondido: true });
          await sock.sendMessage(remitente, { text: "❌ Cancelé tu reclamo. No se guardó nada." });
          await new Promise((r) => setTimeout(r, 600));
          await enviarRespuesta(sock, remitente, bienvenida);
          return;
        }

        const telefono = (msg.key.senderPn || remitente).split("@")[0];
        const { mensaje, terminado, tipo } = reclamos.procesarReclamo(remitente, texto, telefono, { viaAudio: esAudio });
        const marca = tipo === "alta"
          ? ["[Reclamo registrado]", "reclamo_registrado"]
          : tipo === "consulta"
            ? ["[Consulta de reclamo]", "reclamo_consulta"]
            : ["[Reclamo en curso]", "reclamo_paso"];
        registrarMensaje({ jid: remitente, pregunta: marca[0], faqDisparada: marca[1], respondido: true });
        await sock.sendMessage(remitente, { text: mensaje });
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

      await sock.sendPresenceUpdate("composing", remitente);
      await new Promise((r) => setTimeout(r, 800));

      await enviarRespuesta(sock, remitente, respuesta);

      // Mensaje separado al final: cómo volver al menú
      if (enviarVolver) {
        await new Promise((r) => setTimeout(r, 600));
        await sock.sendMessage(remitente, { text: "↩️ Escribí *menú* para volver al inicio o elegir otra opción." });
      }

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

