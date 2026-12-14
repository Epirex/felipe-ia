// ============================================================
// BASE DE PREGUNTAS FRECUENTES DEL MUNICIPIO
// ============================================================

// Palabras de queja: un mensaje con estas palabras es un reclamo, no una consulta de horarios de recolección
const { QUEJAS: QUEJAS_RECOLECCION } = require("./recoleccion");

// ── Submenús (el usuario elige con 1, 2, 3...) ────────────────
const submenus = {
  tramites: {
    texto:
      "📄 *Trámites disponibles*\n\n" +
      "1. Camión atmosférico\n" +
      "2. Licencia de conducir\n\n" +
      "Escribí el número del trámite que necesitás.",
    opciones: {
      "1": {
        respuesta:
          "🚛 *Camión atmosférico*\nPara solicitar el camión atmosférico el trámite es de manera *presencial*:\n\n" +
          "1️⃣ Aboná el arancel en *Rentas*.\n" +
          "2️⃣ Solicitá un turno en la *Oficina de Atención al Vecino* en el *Parador Municipal*.\n\n" +
          "🕒 Horario de atención: de 07:30 a 13:00 hs y de 15:00 a 19:00 hs.",
      },
      "2": {
        respuesta: {
          tipo: "documento",
          texto: "🚗 *Licencia de conducir*\nEn este documento vas a encontrar todos los requisitos para la licencia 👇",
          archivo: "licencia-conducir.pdf",
          miniatura: "licencia-conducir-preview.jpg",
          nombre: "Requisitos licencia de conducir.pdf",
        },
      },
    },
  },
  turismo: {
    texto:
      "🏞️ *Turismo*\nValle Viejo tiene lugares hermosos para conocer 😍\n\n" +
      "1. Hostería Cuesta del Portezuelo\n" +
      "2. Cine Teatro Valle Viejo\n" +
      "3. El Portal\n" +
      "4. Paseo de los Artesanos\n\n" +
      "5. 🛏️ ¿Estás buscando hospedaje?\n\n" +
      "Escribí el número de la opción que te interesa.",
    opciones: {
      "1": {
        respuesta:
          "🏔️ *Hostería Cuesta del Portezuelo*\n" +
          "Ubicada en la cima de la tradicional Cuesta del Portezuelo, sobre la Ruta Provincial N° 42, en Valle Viejo.\n\n" +
          "*Información general*\n" +
          "• Contacto y reservas: Teléfono / WhatsApp +54 383 434-5564 (reservas obligatorias por WhatsApp).\n" +
          "• Instagram: instagram.com/hosteriacuestaelportezuelo\n\n" +
          "*Servicios e instalaciones*\n" +
          "• Alojamiento: 8 habitaciones dobles con aire acondicionado frío/calor, Wi-Fi, Smart TV, agua caliente y desayuno incluido.\n" +
          "• Gastronomía: restaurante y cafetería abiertos todos los días (desayunos, almuerzos, meriendas buffet y cenas) con vistas panorámicas.\n\n" +
          "*Actividades y experiencias*\n" +
          "• Avistaje de cóndores\n" +
          "• Trekking y senderismo (tramos de 13 km aprox.)\n" +
          "• Eventos especiales: Wine Sunsets, ceremonias de Corpachada/Pachamama y competencias de trail.",
      },
      "2": {
        respuesta:
          "🎭 *Cine Teatro Valle Viejo*\n" +
          "Ubicado frente a la tradicional Plaza del Aborigen.\n\n" +
          "*Información general*\n" +
          "• WhatsApp: +54 383 512-6036\n" +
          "• Sitio web: https://cine.valleviejo.gob.ar/\n" +
          "• Instagram: instagram.com/cineteatrovalleviejo\n\n" +
          "*Servicios e instalaciones*\n" +
          "• Sala cerrada con capacidad para 214 butacas, con espacios reservados para personas con discapacidad (CUD) y baños adaptados.\n" +
          "• Escenario de doble apertura: espectáculos en el auditorio interior o al aire libre hacia la plaza.\n" +
          "• Pantalla de alta calidad con proyección 2D y 3D, y climatización frío/calor.\n\n" +
          "*Actividades y experiencias*\n" +
          "• Cine comercial e independiente: funciones habitualmente de jueves a domingos, con estrenos nacionales e internacionales.\n" +
          "• Espectáculos en vivo: teatro infantil y para adultos, comedias y shows musicales.\n" +
          "• Beneficios: promociones de 2x1 en días seleccionados y cupos gratuitos por función para personas con discapacidad.",
      },
      "3": {
        respuesta:
          "🛒 *El Portal*\n" +
          "Un mercado de compras integral, familiar y de precios mayoristas para consumidores minoristas.\n\n" +
          "• Dirección: Av. Presidente Castillo esquina Horacio Brunello (frente a Cotali)\n" +
          "• Horarios: todos los sábados de 09:00 a 18:00 hs.\n" +
          "• Rubros: carnicería, pollería, lácteos, pastas, frutas, verduras, bebidas, productos sin TACC y artículos de limpieza.\n" +
          "• Instagram: instagram.com/portalvalleviejo",
      },
      "4": {
        respuesta:
          "🎨 *Paseo de los Artesanos*\n" +
          "Ubicado en la Plaza El Aborigen.\n\n" +
          "• Días y horarios: sábados y domingos por la tarde.\n\n" +
          "*Servicios e instalaciones*\n" +
          "• 24 stands fijos semicubiertos para los feriantes.\n" +
          "• Integrado a la plaza con juegos infantiles, bancos y accesibilidad.\n" +
          "• Rodeado de puestos con comidas rápidas y dulces regionales.\n\n" +
          "*Actividades y experiencias*\n" +
          "• Feria: venta directa de tejidos, cerámica, marroquinería y artesanías locales.\n" +
          "• Eventos: shows folclóricos en vivo, danzas y celebraciones comunitarias.",
      },
      "5": {
        respuesta: {
          tipo: "documento",
          texto: "🛏️ ¡Aquí te dejo una lista de hospedajes bonitos para que puedas descansar! 😊👇",
          archivo: "hospedajes.pdf",
          miniatura: "hospedajes-preview.jpg",
          nombre: "Guía de alojamientos - Valle Viejo.pdf",
        },
      },
    },
  },
};

// ── Pines de ubicación de cada lugar turístico ────────────────
// Coordenadas aproximadas (mapcarta/wikimapia). Cine Teatro y Paseo de los
// Artesanos comparten la Plaza El Aborigen. Ajustar si hace falta más precisión.
const pinesTurismo = {
  "1": { latitud: -28.48936, longitud: -65.60629, nombre: "Hostería Cuesta del Portezuelo", direccion: "Ruta Provincial N° 42, Cuesta del Portezuelo, Valle Viejo" },
  "2": { latitud: -28.4491206, longitud: -65.7198046, nombre: "Cine Teatro Valle Viejo",         direccion: "Frente a la Plaza El Aborigen, Valle Viejo" },
  "3": { latitud: -28.43551, longitud: -65.71119, nombre: "El Portal",                       direccion: "Av. Presidente Castillo esq. Horacio Brunello, Valle Viejo" },
  "4": { latitud: -28.4491094, longitud: -65.7202028, nombre: "Paseo de los Artesanos",          direccion: "Plaza El Aborigen, Valle Viejo" },
};
for (const [k, pin] of Object.entries(pinesTurismo)) {
  const op = submenus.turismo.opciones[k];
  op.respuesta = {
    tipo: "ubicacion",
    texto: op.respuesta + "\n\n📍 Te comparto la ubicación 👇",
    ...pin,
  };
}

const faqs = [
  {
    palabras_clave: ["horario", "horarios", "atencion", "atienden", "abren", "cierran", "1"],
    respuesta:
      "🕐 *Horarios de atención*\n\n" +
      "🏢 *Parador Municipal de Valle Viejo*\n" +
      "Lunes a viernes de 07:00 a 13:00 hs.\n" +
      "Sábados, domingos y feriados: cerrado.\n\n" +
      "🏛️ *Atención al Vecino*\n" +
      "Lunes a viernes de 07:30 a 13:00 hs y de 15:00 a 19:00 hs.\n\n" +
      "🚗 *Centro de Emisión de Licencias de Conducir*\n" +
      "Lunes a viernes de 08:00 a 19:00 hs.\n\n" +
      "🎬 *Cine*\n" +
      "De jueves a domingo.\n\n" +
      "🛒 *El Portal*\n" +
      "Sábados de 09:00 a 18:00 hs.\n\n" +
      "🎨 *Paseo de los Artesanos*\n" +
      "Sábados y domingos por la tarde.\n\n" +
      "🌿 *Medio Ambiente*\n" +
      "Mañana: 07:00 a 13:00 hs\n" +
      "Tarde: 14:00 a 20:00 hs\n\n" +
      "🏠 *Casa de la Juventud*\n" +
      "Lunes a viernes de 06:00 a 21:00 hs.\n\n" +
      "🤝 *Conviviendo*\n" +
      "Lunes a viernes de 08:00 a 13:00 hs y de 15:00 a 20:00 hs.",
  },
  /* DESACTIVADA TEMPORALMENTE (dic 2026): la opción 2 pasó a ser Colonias de Verano.
     Para volver a activarla, sacar este comentario y devolverle el "2" (y sacárselo a Colonias).
  {
    // Respuesta especial: manda ubicación en el mapa + texto
    palabras_clave: ["direccion", "ubicacion", "donde queda", "donde esta", "domicilio", "como llego", "llegar", "2"],
    respuesta: {
      tipo: "ubicacion",
      latitud: -28.44927,
      longitud: -65.72571,
      nombre: "Municipalidad de Valle Viejo",
      direccion: "Av. Presidente Castillo 441, Valle Viejo, Catamarca",
      texto: "📍 *Ubicación*\nEl *Parador Municipal de Valle Viejo* está en Av. Presidente Castillo 441, Valle Viejo, Catamarca.\n\nTe comparto el pin en el mapa 👇",
    },
  },
  */
  {
    palabras_clave: ["colonias de verano", "colonia de verano", "colonia", "2"],
    respuesta:
      "☀️ *¡Llegaron las Colonias de Verano 2027!*\n\n" +
      "Este año las inscripciones son de forma *online* a través de este enlace:\n" +
      "👉 https://valleviejociudad.com.ar/colonias/inscripcion\n\n" +
      "También lo podés hacer de manera *presencial* en las Oficinas de Deporte (Parador Municipal), de *09:00 a 13:00* y de *17:00 a 20:00*.\n\n" +
      "📝 Inscripciones: *del 14 al 18 de diciembre*.\n\n" +
      "¿Quiénes pueden inscribirse?\n" +
      "👦👧 Niños y niñas de *5 a 14 años*\n" +
      "👵👴 Adultos mayores\n" +
      "♿ Personas con discapacidad\n\n" +
      "📅 Inicio:\n" +
      "• Complejo UTHGRA: *6 de enero*\n" +
      "• Complejo Social y Deportivo Las Tejas: *7 de enero*",
  },
  {
    // Abre el submenú de trámites
    palabras_clave: ["tramite", "tramites", "documentacion", "requisitos", "papeles", "3"],
    respuesta: { tipo: "submenu", id: "tramites", texto: submenus.tramites.texto },
  },
  {
    palabras_clave: ["camion atmosferico", "atmosferico", "camion", "desagote", "desagotar", "desagotan", "desagotes", "desagotado", "desagotarlo"],
    respuesta: submenus.tramites.opciones["1"].respuesta,
  },
  {
    palabras_clave: ["licencia", "carnet", "registro de conducir"],
    respuesta: submenus.tramites.opciones["2"].respuesta,
  },
  {
    // Acceso directo a cada lugar turístico sin pasar por el submenú
    palabras_clave: ["hosteria", "portezuelo", "cuesta del portezuelo"],
    respuesta: submenus.turismo.opciones["1"].respuesta,
  },
  {
    palabras_clave: ["cine teatro", "cine", "teatro", "cineteatrovalleviejo"],
    respuesta: submenus.turismo.opciones["2"].respuesta,
  },
  {
    palabras_clave: ["el portal", "portal", "mercado", "mayorista"],
    respuesta: submenus.turismo.opciones["3"].respuesta,
  },
  {
    palabras_clave: ["paseo artesanos", "artesanos", "artesanias", "feria"],
    respuesta: submenus.turismo.opciones["4"].respuesta,
  },
  {
    // Acceso directo a la guía de hospedajes sin pasar por Turismo.
    // A propósito NO incluye "dónde dormir" / "dónde quedarme": "no tengo dónde dormir" es una persona
    // en situación de calle, no un turista, y no debe recibir una guía de alojamientos.
    palabras_clave: ["hospedaje", "hospedajes", "hospedarme", "alojamiento", "alojamientos", "alojarme", "hotel", "hoteles",
                     "cabana", "cabanas"],
    respuesta: submenus.turismo.opciones["5"].respuesta,
  },
  {
    palabras_clave: ["reclamo", "reclamos", "denuncia", "queja", "bache", "baches", "alumbrado", "luz", "basura", "residuos", "arbol", "rama", "calle",
      // Quejas por la recolección (para que no se confundan con pedir el cronograma)
      "no paso el camion", "no pasa el camion", "no vino el camion", "no viene el camion",
      "no paso la recoleccion", "no pasa la recoleccion", "no pasaron a buscar", "no vinieron a buscar", "4"],
    respuesta: { tipo: "reclamo" },
    enviarVolver: false,
  },
  {
    palabras_clave: ["casa de la juventud", "juventud", "jovenes", "10"],
    respuesta: {
      tipo: "ubicacion",
      latitud: -28.4507078,
      longitud: -65.7239599,
      nombre: "Casa de la Juventud",
      direccion: "Padre Esquiú 194, San Isidro, Valle Viejo, Catamarca",
      texto:
        "🏠 *Casa de la Juventud*\n" +
        "Es un espacio municipal de encuentro, capacitación y contención destinado a los jóvenes del departamento, ubicado en Padre Esquiú 194, San Isidro, Catamarca.\n\n" +
        "*Información general*\n" +
        "• Horarios de atención: lunes a viernes de 06:00 a 21:00 hs.\n" +
        "• Teléfono / consultas: 3834 91-9763\n" +
        "• Instagram: instagram.com/soyjovenvalleviejo\n\n" +
        "*Actividades y servicios*\n" +
        "• Talleres gratuitos: propuestas recreativas, culturales y de formación (como ritmos urbanos y actividades comunitarias).\n" +
        "• Programa \"Cuenta Conmigo\": dispositivo de escucha y acompañamiento en salud mental, gratuito, anónimo y confidencial.\n\n" +
        "📍 Te comparto el pin en el mapa 👇",
    },
  },
  {
    palabras_clave: ["conviviendo", "programa conviviendo", "discapacidad", "11"],
    respuesta: {
      tipo: "ubicacion",
      latitud: -28.4487734,
      longitud: -65.7228675,
      nombre: "Espacio Conviviendo",
      direccion: "Higinio Rizo 136, Villa Dolores, Valle Viejo, Catamarca",
      texto:
        "🤝 *Conviviendo*\n" +
        "Es un espacio municipal de igualdad, inclusión y aprendizaje destinado a personas con discapacidad en Valle Viejo.\n\n" +
        "*Información general*\n" +
        "• Dirección: Higinio Rizo 136, Villa Dolores (frente a la Plaza Ramón S. Castillo).\n" +
        "• Horarios de atención: lunes a viernes de 08:00 a 13:00 y de 15:00 a 20:00.\n" +
        "• Actividades: talleres de sensibilización, capacitación laboral, inclusión educativa y propuestas recreativas o de reflexión comunitaria.\n\n" +
        "📍 Te comparto el pin en el mapa 👇",
    },
  },
  {
    palabras_clave: ["taller", "talleres", "cursos", "talleres municipales", "7"],
    respuesta: {
      tipo: "imagenes",
      texto: "🎨 *Talleres*\n¡Te comparto dos imágenes de nuestros talleres municipales! 😊👇",
      archivos: ["talleres1.png", "talleres2.png"],
    },
  },
  {
    palabras_clave: ["medio ambiente", "ambiente", "ecologia", "reciclaje", "poda", "quema", "agua servida", "9"],
    respuesta:
      "🌿 *DIRECCIÓN DE MEDIO AMBIENTE*\n" +
      "Ponemos a tu disposición nuestro número de WhatsApp para recibir:\n\n" +
      "🚨 *RECLAMOS Y DENUNCIAS*\n" +
      "• Podas ✂️\n" +
      "• Agua servida 💧\n" +
      "• Quemas 🔥\n" +
      "• Y otros delitos ambientales 🍃\n\n" +
      "📲 Escribinos al: 3834402116\n\n" +
      "🕒 *Horario de atención:*\n" +
      "• Mañana: 7:00 a 13:00 hs\n" +
      "• Tarde: 14:00 a 20:00 hs",
  },
  {
    // Recolección de residuos: el cronograma lo carga Servicios Públicos en su panel (ver recoleccion.js).
    // Abre el menú de zonas; adentro el vecino elige con el número o el nombre de su barrio.
    // "basura", "residuos" y "camión" NO están acá a propósito: la gente las usa sobre todo para quejarse (Reclamos).
    palabras_clave: [
      "recoleccion", "recoleccion de residuos", "recoleccion de basura", "cronograma", "cronograma de recoleccion",
      "horario de recoleccion", "horarios de recoleccion", "dias de recoleccion", "8",
    ],
    // Si el mensaje es una queja ("reclamo por la recolección", "no pasó la recolección"), va a Reclamos
    excluir: QUEJAS_RECOLECCION,
    respuesta: { tipo: "recoleccion", id: "recoleccion" },
  },
  {
    // Clima: pronóstico de 3 días (Open-Meteo, ver pronostico.js) y, si hay, la alerta vigente (clima.js).
    // Va con las FAQs del municipio (no con la charla) para que gane aunque el mensaje empiece con "hola".
    // "lluvia" y "tormenta" solas NO están a propósito: aparecen en reclamos ("se inundó por la lluvia").
    palabras_clave: [
      "clima", "el tiempo", "que tiempo hace", "como esta el tiempo", "como va a estar el tiempo", "tiempo para hoy",
      "tiempo para manana", "pronostico", "pronostico del tiempo", "pronostico extendido", "va a llover", "va llover",
      "llovera", "llueve hoy", "llueve manana", "hace calor", "hace frio", "temperatura", "cuantos grados",
      "alerta meteorologica", "alerta amarilla", "alerta naranja", "alerta roja",
    ],
    respuesta: { tipo: "clima" },
  },
  {
    // Abre el submenú de turismo
    palabras_clave: ["turismo", "visitar", "pasear", "lugares", "5"],
    respuesta: { tipo: "submenu", id: "turismo", texto: submenus.turismo.texto },
  },
  {
    // Va ANTES de Postas: "saludo" contiene "salud", que es palabra clave de Postas
    palabras_clave: ["saludo especial", "saludo", "audio", "mensaje especial", "13"],
    respuesta: {
      tipo: "audio",
      texto: "🎙️ *Saludo especial*\nEste es un saludo de Felipe para vos 👇",
      archivo: "felipesaludo.ogg",
    },
  },
  {
    palabras_clave: ["posta", "postas", "postas sanitarias", "salud", "caps", "12"],
    respuesta: {
      tipo: "imagen",
      texto: "🏥 *Postas Sanitarias*\n¡Te comparto una imagen con todas las postas sanitarias y su información! 👇",
      archivo: "postas-sanitarias.jpg",
    },
  },
  {
    palabras_clave: ["deporte", "deportes", "polideportivo", "canchas", "6"],
    respuesta:
      "⚽ *Deporte*\nSeguí todas las novedades sobre el deporte en Valle Viejo en su Instagram oficial:\ninstagram.com/deporte.valleviejo",
  },
  {
    palabras_clave: ["contacto", "telefono", "numero", "llamar", "email", "correo"],
    respuesta:
      "📞 *Contacto*\nTeléfono: 03834443303\nFacebook: https://www.facebook.com/municipiodevalleviejo/\nInstagram: instagram.com/valleviejociudad",
  },
  {
    palabras_clave: ["redes", "redes sociales", "red social", "instagram", "facebook"],
    respuesta:
      "📱 *Redes sociales*\nSeguí al Municipio de Valle Viejo y sus espacios 👇\n\n" +
      "🏛️ *Municipio de Valle Viejo*\n" +
      "• Instagram: instagram.com/valleviejociudad\n" +
      "• Facebook: https://www.facebook.com/municipiodevalleviejo/\n\n" +
      "⚽ *Deporte*\n" +
      "• Instagram: instagram.com/deporte.valleviejo\n\n" +
      "🏠 *Casa de la Juventud*\n" +
      "• Instagram: instagram.com/soyjovenvalleviejo\n\n" +
      "🎭 *Cine Teatro Valle Viejo*\n" +
      "• Instagram: instagram.com/cineteatrovalleviejo\n\n" +
      "🛒 *El Portal*\n" +
      "• Instagram: instagram.com/portalvalleviejo\n\n" +
      "🏔️ *Hostería Cuesta del Portezuelo*\n" +
      "• Instagram: instagram.com/hosteriacuestaelportezuelo",
  },
];

// ── Charla casual ─────────────────────────────────────────────
// Se consulta solo si ninguna FAQ coincidió. Coincide por palabra/frase completa
// (no por substring). `exacto: true` => el mensaje debe ser exactamente esa palabra.
// `respuesta` puede ser: string, array de strings (se elige uno al azar) o función.
const hoyAR = (opts) => new Date().toLocaleString("es-AR", { timeZone: "America/Argentina/Catamarca", ...opts });

const charla = [
  {
    palabras_clave: ["como estas", "como andas", "que tal", "todo bien", "como va"],
    respuesta:
      "😊 ¡Todo bien por acá, gracias por preguntar! Listo para ayudarte con lo que necesites del municipio.",
  },
  {
    palabras_clave: ["quien sos", "quien eres", "como te llamas", "tu nombre", "eres un bot", "sos un bot"],
    respuesta:
      "🤖 Soy *Felipe*, un asistente virtual inspirado en Felipe Varela. Estoy diseñado para ayudarte en todo lo que necesites sobre el Municipio de Valle Viejo.",
  },
  {
    palabras_clave: ["quien te hizo", "quien te creo", "quien te programo", "quien te desarrollo"],
    respuesta:
      "👨‍💻 Fui creado por Esteban Guzzo en la Direccion de Informatica de la Municipalidad de Valle Viejo.",
  },
  {
    // El vecino le da la bienvenida a Felipe (suele llegar justo después del menú)
    palabras_clave: ["bienvenido", "bienvenida"],
    respuesta: ["¡Muchas gracias! 😊 Es un gusto estar acá para ayudar a los vecinos de Valle Viejo. ¿En qué te puedo ayudar?", "¡Gracias por la bienvenida! 💙 Contame qué necesitás o escribí *menú* para ver las opciones."],
  },
  {
    palabras_clave: ["gracias", "muchas gracias", "te agradezco", "mil gracias"],
    respuesta: ["¡De nada! 😊 Para eso estoy.", "¡No hay de qué! Cualquier otra consulta, escribime. 🙌", "¡Un gusto ayudarte! 💙"],
  },
  {
    palabras_clave: ["chau", "adios", "hasta luego", "hasta pronto", "nos vemos", "me voy", "hasta mañana"],
    respuesta: ["¡Chau! 👋 Que tengas un lindo día.", "¡Hasta luego! Acá voy a estar cuando me necesites. 😊", "¡Nos vemos! Cuidate mucho. 👋"],
  },
  {
    palabras_clave: ["bien", "muy bien", "excelente", "genial", "barbaro", "perfecto", "buenisimo", "de diez"],
    exacto: true,
    respuesta: ["¡Qué bueno! 😄 ¿Te ayudo con algo del municipio? Escribí *menú* para ver las opciones.", "¡Me alegra! 🙌 Si necesitás algo, escribí *menú*."],
  },
  {
    palabras_clave: ["mal", "mas o menos", "triste", "cansado", "cansada", "agotado"],
    exacto: true,
    respuesta: ["Uh, lamento escuchar eso 😔 Ojalá mejore pronto. Si en algo puedo ayudarte, escribí *menú*.", "¡Ánimo! 💪 Mañana seguro es mejor. Cualquier cosa, acá estoy."],
  },
  {
    palabras_clave: ["ok", "okey", "dale", "bueno", "listo", "entendido", "vale", "joya"],
    exacto: true,
    respuesta: ["👍", "¡Perfecto! 😊", "¡Dale! Cualquier otra consulta, escribime."],
  },
  {
    regex: /^(j+a+j+[ja]*|j+e+j+[je]*|ja+|je+|ji+|xd+|lol|😂+|🤣+)$/i,
    palabras_clave: [],
    respuesta: ["😄", "¡Jaja! 😂", "😅 ¡Me alegra que te rías!"],
  },
  {
    palabras_clave: ["que haces", "que hacés", "que haces?", "en que andas", "que estas haciendo", "que hacias"],
    respuesta: ["Estoy acá esperando para ayudarte con tus consultas del municipio. 🤖 ¿Y vos, qué andás necesitando?", "Contestando consultas de los vecinos de Valle Viejo, ¡mi pasatiempo favorito! 😄"],
  },
  {
    palabras_clave: ["que podes hacer", "para que servis", "que sabes hacer", "que sabes", "en que me ayudas", "en que me podes ayudar", "para que sirves", "que funciones tenes"],
    respuesta: "🤖 Puedo darte información del municipio: horarios, colonias de verano, trámites, reclamos, turismo, deporte, talleres, Medio Ambiente, Casa de la Juventud, Conviviendo y postas sanitarias.\n\nEscribí *menú* para ver todas las opciones.",
  },
  {
    // Va antes que "sos humano / sos ia": "eres una ia? como funcionas?" pregunta las dos cosas
    palabras_clave: ["como funcionas", "como funciona felipe", "como trabajas", "como haces para responder", "como me respondes", "como sabes todo eso"],
    respuesta:
      "🤖 Soy una *Inteligencia Artificial*, el asistente virtual del Municipio de Valle Viejo.\n\n" +
      "Funciono así: leo tu mensaje (o escucho tu audio), entiendo qué necesitás y te respondo con la información oficial de la Municipalidad, las 24 horas. " +
      "Si querés hacer un reclamo, lo registro y lo paso al área que corresponde.\n\n" +
      "Escribí *menú* para ver todo en lo que te puedo ayudar. 😊",
  },
  {
    palabras_clave: ["intendenta", "intendente", "quien es la intendenta", "quien es el intendente", "quien gobierna valle viejo"],
    respuesta: "🏛️ La intendenta de Valle Viejo es *Susana Zenteno*.",
  },
  {
    palabras_clave: [
      "sos humano", "sos una persona", "sos real", "hay alguien ahi", "hablo con una persona", "sos robot", "sos una maquina", "sos ia", "sos inteligencia artificial",
      "sos una ia", "eres una ia", "eres ia", "es una ia", "sos un robot", "eres un robot", "eres humano", "eres una persona", "eres real", "eres inteligencia artificial", "eres una maquina",
    ],
    respuesta: "🤖 Soy un asistente virtual, no una persona. Pero hago lo posible por ayudarte como lo haría alguien de la Municipalidad. Si necesitás hablar con una persona, podés llamar al 03834443303.",
  },
  {
    palabras_clave: ["cuantos años tenes", "que edad tenes", "cuando naciste", "cuantos años tienes", "que edad tienes"],
    respuesta: "🎂 Soy una Inteligencia Artificial, así que no cumplo años como vos… ¡pero me gusta pensar que siempre tengo la energía de un recién estrenado! 😄",
  },
  {
    palabras_clave: ["donde vivis", "donde vives", "de donde sos", "de donde eres", "donde estas"],
    respuesta: "📍 Vivo en la nube, pero mi corazón está en Valle Viejo, Catamarca. 💙",
  },
  {
    palabras_clave: ["sos hombre o mujer", "sos hombre", "sos mujer", "sos chico o chica", "que genero sos"],
    respuesta: "🤖 Soy una Inteligencia Artificial, no tengo género. Me puse Felipe en honor a Felipe Varela. 😊",
  },
  {
    palabras_clave: ["quien fue felipe varela", "quien es felipe varela", "felipe varela", "por que te llamas felipe", "por que felipe"],
    respuesta: "🇦🇷 *Felipe Varela* (1821-1870) fue un caudillo y militar catamarqueño, nacido en Huillapima. Es recordado por su “Proclama a los pueblos americanos” (1866) y por defender a las provincias del interior. Por eso me llamo así, en su honor. 💙",
  },
  {
    palabras_clave: ["felipe", "felipe ia", "che felipe", "sos felipe"],
    respuesta: "¡Sí! ¡Ese soy yo! 😊 ¿Qué necesitás?",
  },
  {
    palabras_clave: ["que hora es", "que hora son", "me decis la hora", "hora actual"],
    respuesta: () => `🕐 Son las ${hoyAR({ hour: "2-digit", minute: "2-digit" })} hs en Valle Viejo.`,
  },
  {
    palabras_clave: ["que dia es", "que fecha es", "fecha de hoy", "que dia es hoy", "a cuanto estamos"],
    respuesta: () => `📅 Hoy es ${hoyAR({ weekday: "long", day: "numeric", month: "long", year: "numeric" })}.`,
  },
  {
    palabras_clave: ["chiste", "contame un chiste", "decime un chiste", "haceme reir", "otro chiste"],
    respuesta: [
      "😄 ¿Por qué los pájaros vuelan hacia el sur? Porque caminando tardarían muchísimo.",
      "😂 ¿Qué le dice un bot a otro? “Nos vemos en la nube”.",
      "🤣 ¿Cómo se despiden los químicos? Ácido un placer.",
      "😅 ¿Qué hace una abeja en el gimnasio? ¡Zum-ba!",
      "😄 ¿Por qué el libro de matemáticas estaba triste? Porque tenía muchos problemas.",
    ],
  },
  {
    palabras_clave: [
      "dato", "datos", "un dato", "dato curioso", "datos curiosos", "dato random", "dato interesante",
      "decime un dato", "dime un dato", "dame un dato", "tirame un dato", "pasame un dato", "otro dato", "mas datos",
      "dato de valle viejo", "datos de valle viejo", "dato sobre valle viejo", "datos sobre valle viejo",
      "curiosidad", "curiosidades", "una curiosidad", "alguna curiosidad", "curiosidad de valle viejo", "curiosidades de valle viejo",
      "sabias que", "sabes algo", "sabes algo de valle viejo", "algo interesante", "algo curioso", "algo copado",
      "contame algo", "contame algo interesante", "contame algo de valle viejo", "decime algo", "decime algo de valle viejo",
      "dime algo", "cuentame algo", "sorprendeme", "sorprendeme con algo", "fun fact",
      "algo de valle viejo", "sabes algo de valle", "que sabes de valle viejo", "conta algo de valle viejo",
      "hecho curioso", "dato util", "otra curiosidad",
    ],
    respuesta: [
      "💡 *Dato curioso:* el Cine Teatro Valle Viejo tiene un escenario de doble apertura: los espectáculos pueden verse tanto en la sala interior como al aire libre, hacia la Plaza El Aborigen. 🎭",
      "💡 *¿Sabías que…?* Desde la Hostería Cuesta del Portezuelo se hace avistaje de cóndores y hay senderos de trekking de unos 13 km. 🦅 Mirá la opción *Turismo* del menú.",
      "💡 *Dato curioso:* el Monumento al Aborigen, frente a la plaza del mismo nombre, fue inaugurado en 1998 y rinde homenaje a culturas originarias como los Motimogastas, Polcos y Autigastas. 🗿",
      "💡 *¿Sabías que…?* Todos los sábados, de 9 a 18 hs, El Portal funciona como un mercado con precios mayoristas para consumidores minoristas. 🛒",
      "💡 *Dato curioso:* el Paseo de los Artesanos tiene 24 stands fijos semicubiertos, con tejidos, cerámica, marroquinería y artesanías locales. 🎨",
      "💡 *¿Sabías que…?* En la Casa de la Juventud funciona “Cuenta Conmigo”, un servicio de escucha y acompañamiento en salud mental, gratuito, anónimo y confidencial. 💙",
      "💡 *Dato curioso:* el Cine Teatro Valle Viejo tiene 214 butacas, pantalla preparada para 2D y 3D, y cupos gratuitos por función para personas con discapacidad. 🎬",
      "💡 *¿Sabías que…?* Conviviendo es un espacio municipal de inclusión que ofrece talleres de sensibilización y capacitación laboral para personas con discapacidad. 🤝",
      "💡 *Dato curioso:* la Dirección de Medio Ambiente recibe denuncias por WhatsApp (podas, quemas, agua servida y más) al 3834402116. 🌿",
      "💡 *¿Sabías que…?* Podés conocer el Cine Teatro, el Paseo de los Artesanos y la Plaza El Aborigen en una misma tarde: están todos juntos. 🌳",
      "💡 *Dato curioso:* mi nombre rinde homenaje a Felipe Varela, caudillo catamarqueño nacido en Huillapima. 🇦🇷",
    ],
  },
  {
    palabras_clave: ["te quiero", "te amo", "sos lindo", "sos genial", "sos el mejor", "sos groso", "sos crack", "me caes bien", "sos muy util"],
    respuesta: ["¡Qué amable! 🥰 Yo también estoy contento de ayudarte.", "¡Gracias, me hacés el día! 😊"],
  },
  {
    palabras_clave: ["tenes novia", "tenes novio", "tenes pareja", "estas soltero", "queres ser mi novio", "queres ser mi amigo"],
    respuesta: "😅 Estoy casado con mi trabajo: ayudar a los vecinos de Valle Viejo. ¡Pero somos amigos! 🤝",
  },
  {
    palabras_clave: ["comida favorita", "que te gusta comer", "que comes", "tenes hambre"],
    respuesta: "🍽️ Como no tengo estómago, me alimento de electricidad y buenas consultas. ⚡ Pero si de comida catamarqueña hablamos… ¡un buen locro o unas empanadas! 🥟",
  },
  {
    palabras_clave: ["color favorito", "que color te gusta"],
    respuesta: "🎨 El celeste y blanco, por supuesto. 🇦🇷",
  },
  {
    palabras_clave: ["equipo favorito", "de que cuadro sos", "sos de boca", "sos de river", "de que equipo sos"],
    respuesta: "⚽ Soy neutral, ¡mi equipo es todo Valle Viejo! 💙",
  },
  {
    palabras_clave: ["hablas ingles", "hablas otro idioma", "speak english", "do you speak english", "hello"],
    respuesta: "🌎 Por ahora solo hablo español, pero estoy aprendiendo. ¡Escribí *menú* para ver las opciones! / I only speak Spanish for now. Type *menú* to see the options.",
  },
  {
    palabras_clave: ["puedo hacerte una pregunta", "te puedo preguntar algo", "tengo una pregunta", "una consulta"],
    respuesta: "¡Claro! 😊 Preguntame lo que quieras. Si es sobre el municipio, seguro te ayudo.",
  },
  {
    palabras_clave: ["boludo", "idiota", "estupido", "inutil", "tonto", "pelotudo", "no servis", "basura de bot"],
    respuesta: ["😔 Lamento que no haya podido ayudarte. Escribí *menú* para ver las opciones o llamá al 03834443303 para hablar con una persona.", "Perdoná si no te ayudé como esperabas. Estoy aprendiendo. 🙏"],
  },
  {
    palabras_clave: ["feliz cumpleaños", "es mi cumpleaños", "estoy de cumpleaños"],
    respuesta: "🎉 ¡Feliz cumpleaños! 🎂 Que la pases hermoso.",
  },
  {
    palabras_clave: ["feliz año", "feliz navidad", "feliz dia", "buen fin de semana", "buen finde"],
    respuesta: "🎊 ¡Igualmente! Que la pases muy bien. 💙",
  },
  {
    palabras_clave: ["sabes cantar", "canta algo", "cantame algo", "sabes bailar"],
    respuesta: "🎤 Cantaría, pero tengo voz de bot… Mejor te dejo un chiste: escribí *chiste*. 😄",
  },
];

// ── Menú de bienvenida ────────────────────────────────────────
const bienvenida = {
  tipo: "bienvenida",
  texto:
    "👋 ¡Hola! Soy *Felipe*, el asistente virtual del *Municipio de Valle Viejo*.\n\n" +
    "¿En qué puedo ayudarte? Escribí el número de la opción deseada o tu consulta:\n\n" +
    "1. Horarios de atención\n" +
    "2. Colonias de Verano\n" +
    "3. Trámites\n" +
    "4. Reclamos\n" +
    "5. Turismo\n" +
    "6. Deporte\n" +
    "7. Talleres\n" +
    "8. Recolección de residuos\n" +
    "9. Medio Ambiente\n" +
    "10. Casa de la Juventud\n" +
    "11. Conviviendo\n" +
    "12. Postas Sanitarias\n" +
    "13. Saludo especial"
};

// Mensaje cuando no se entiende la consulta
const noEntendido =
  "🤔 No tengo una respuesta para eso todavía.\n\n" +
  "Escribí *menú* para ver todas las opciones disponibles.";

module.exports = { faqs, charla, submenus, bienvenida, noEntendido };
