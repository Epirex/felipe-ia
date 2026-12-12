// ============================================================
// RECOLECCIÓN DE RESIDUOS — cronograma que carga Servicios Públicos
//
// - Forma de los datos y su validación (el servidor nunca confía en lo que manda la pantalla).
// - Arma el mensaje de WhatsApp de cada zona: el panel lo muestra como vista previa y,
//   más adelante, Felipe va a mandar exactamente el mismo texto.
// - Carga inicial con los datos del folleto impreso (solo si todavía no hay nada cargado).
//
// Forma del cronograma:
// {
//   zonas: [{
//     id, nombre,
//     grupos: [{ titulo, lugares, dias: [1..6, 0], franjas: [{ desde: "HH:MM", hasta: "HH:MM" }], mapa?: id }],
//     finde: null | { franjas, calles: [texto], contenedores: [texto], mapa: id | null }
//   }],
//   telefonos: [texto],
//   pie: texto
// }
// Días: 0 = domingo, 1 = lunes … 6 = sábado (como Date.getDay()).
// ============================================================

const fs = require("fs");
const path = require("path");
const {
  getCronogramaRecoleccion, guardarCronogramaRecoleccion, guardarMapaRecoleccion, getMapaRecoleccion, avisosRecoleccionDeHoy,
} = require("./db");

const LIMITES = { zonas: 20, grupos: 15, franjas: 3, calles: 40, contenedores: 20, telefonos: 4 };
const NOMBRE_DIA = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const ORDEN_DIAS = [1, 2, 3, 4, 5, 6, 0]; // la semana empieza el lunes

// ── Validación ────────────────────────────────────────────────
const texto = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

function validarFranjas(lista, donde) {
  if (!Array.isArray(lista)) return { error: `Faltan los horarios de ${donde}.` };
  const franjas = [];
  for (const f of lista.slice(0, LIMITES.franjas)) {
    const desde = texto(f?.desde, 5), hasta = texto(f?.hasta, 5);
    if (!desde && !hasta) continue; // franja vacía: se ignora
    if (!HORA.test(desde) || !HORA.test(hasta)) return { error: `Revisá los horarios de ${donde}: tienen que ser como 07:30.` };
    franjas.push({ desde, hasta });
  }
  if (!franjas.length) return { error: `Poné al menos un horario en ${donde}.` };
  return { franjas };
}

function validarLista(lista, max, largo) {
  if (!Array.isArray(lista)) return [];
  return lista.map((x) => texto(x, largo)).filter(Boolean).slice(0, max);
}

// Id de una imagen de mapa ya subida, o null
const idMapa = (v) => (Number.isInteger(v) && v > 0 ? v : null);

// Devuelve { datos } con el cronograma limpio, o { error } con un mensaje para el funcionario
function validarCronograma(c) {
  if (!c || typeof c !== "object" || !Array.isArray(c.zonas)) return { error: "Cronograma inválido." };
  if (c.zonas.length > LIMITES.zonas) return { error: `Como máximo ${LIMITES.zonas} zonas.` };
  const ids = new Set();
  const zonas = [];
  for (const z of c.zonas) {
    const id = texto(z?.id, 40);
    const nombre = texto(z?.nombre, 60);
    if (!/^[a-z0-9-]{1,40}$/.test(id) || ids.has(id)) return { error: "Hay una zona con un identificador inválido." };
    if (nombre.length < 2) return { error: "Cada zona tiene que tener un nombre." };
    ids.add(id);
    if (!Array.isArray(z.grupos)) return { error: `Faltan los barrios de «${nombre}».` };
    if (z.grupos.length > LIMITES.grupos) return { error: `«${nombre}» tiene demasiados grupos de barrios (máximo ${LIMITES.grupos}).` };
    const grupos = [];
    for (const g of z.grupos) {
      const titulo = texto(g?.titulo, 80);
      const lugares = texto(g?.lugares, 400);
      if (!titulo && !lugares) return { error: `En «${nombre}» hay un grupo sin barrios ni título.` };
      const dias = [...new Set(Array.isArray(g?.dias) ? g.dias.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) : [])];
      if (!dias.length) return { error: `En «${nombre}», marcá los días de «${titulo || lugares}».` };
      dias.sort((a, b) => ORDEN_DIAS.indexOf(a) - ORDEN_DIAS.indexOf(b));
      const f = validarFranjas(g?.franjas, `«${titulo || lugares}»`);
      if (f.error) return f;
      const grupo = { titulo, lugares, dias, franjas: f.franjas };
      // El mapa de un recorrido de la semana es opcional: si no hay, la clave no se guarda
      const mapa = idMapa(g?.mapa);
      if (mapa) grupo.mapa = mapa;
      grupos.push(grupo);
    }
    let finde = null;
    if (z.finde) {
      const f = validarFranjas(z.finde.franjas, `fines de semana y feriados de «${nombre}»`);
      if (f.error) return f;
      const mapa = idMapa(z.finde.mapa);
      finde = {
        franjas: f.franjas,
        calles: validarLista(z.finde.calles, LIMITES.calles, 80),
        contenedores: validarLista(z.finde.contenedores, LIMITES.contenedores, 80),
        mapa,
      };
    }
    if (!grupos.length && !finde) return { error: `«${nombre}» no tiene ningún horario cargado.` };
    zonas.push({ id, nombre, grupos, finde });
  }
  return {
    datos: {
      zonas,
      telefonos: validarLista(c.telefonos, LIMITES.telefonos, 30),
      pie: texto(c.pie, 200),
    },
  };
}

// ── Textos ────────────────────────────────────────────────────
const mayus = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const unirY = (lista) => (lista.length <= 1 ? lista.join("") : lista.slice(0, -1).join(", ") + " y " + lista[lista.length - 1]);

// [1,2,3,4,5] → "Lunes a viernes"; [1,3,5] → "Lunes, miércoles y viernes"; [3] → "Miércoles"
function textoDias(dias) {
  const orden = ORDEN_DIAS.filter((d) => dias.includes(d));
  if (orden.length === 7) return "Todos los días";
  // Tramos de días seguidos (lunes a viernes); un tramo de 3 o más se escribe "de … a …"
  const tramos = [];
  for (const d of orden) {
    const ult = tramos[tramos.length - 1];
    if (ult && ORDEN_DIAS.indexOf(d) === ORDEN_DIAS.indexOf(ult[ult.length - 1]) + 1) ult.push(d);
    else tramos.push([d]);
  }
  const partes = [];
  for (const t of tramos) {
    if (t.length >= 3) partes.push(`${NOMBRE_DIA[t[0]]} a ${NOMBRE_DIA[t[t.length - 1]]}`);
    else partes.push(...t.map((d) => NOMBRE_DIA[d]));
  }
  return mayus(unirY(partes));
}

// [{07:00,13:00},{18:00,20:00}] → "07:00 a 13:00 y 18:00 a 20:00 hs"
function textoFranjas(franjas) {
  return unirY(franjas.map((f) => `${f.desde} a ${f.hasta}`)) + " hs";
}

// "2026-12-06 18:30:00" → "06/12/2026"
function fechaCorta(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}

// Mensaje de WhatsApp de una zona (texto con el formato de WhatsApp: *negrita*, _cursiva_)
// avisos: los avisos vigentes hoy (se muestran los de esa zona y los de todas las zonas)
function mensajeZona(datos, zonaId, { avisos = [], actualizado = "" } = {}) {
  const z = datos.zonas.find((x) => x.id === zonaId);
  if (!z) return "";
  const l = [];
  l.push("♻️ *RECOLECCIÓN DE RESIDUOS*");
  l.push(`📍 *${z.nombre.toUpperCase()}*`);

  const propios = avisos.filter((a) => !a.zona || a.zona === z.id);
  if (propios.length) {
    l.push("");
    for (const a of propios) l.push(`⚠️ *Aviso:* ${a.texto}`);
  }

  if (z.grupos.length) {
    l.push("", "🗓️ *Días hábiles*");
    for (const g of z.grupos) {
      const quien = g.titulo && g.lugares ? `*${g.titulo}:* ${g.lugares}` : g.titulo ? `*${g.titulo}*` : g.lugares;
      l.push(`• ${quien}`);
      l.push(`   ${textoDias(g.dias)} de ${textoFranjas(g.franjas)}`);
    }
  }

  if (z.finde) {
    l.push("", "🗓️ *Fines de semana y feriados*");
    l.push(`🕒 ${textoFranjas(z.finde.franjas)}`);
    if (z.finde.calles.length) l.push(`🛣️ *Recorrido:* ${unirY(z.finde.calles)}`);
    if (z.finde.contenedores.length) l.push(`🗑️ *Contenedores:* ${unirY(z.finde.contenedores)}`);
  }

  const cierre = [];
  if (datos.pie) cierre.push(`🙏 ${datos.pie}`);
  if (datos.telefonos.length) cierre.push(`📞 Más información: ${datos.telefonos.join(" | ")}`);
  if (actualizado) cierre.push(`_Actualizado el ${fechaCorta(actualizado)}_`);
  if (cierre.length) l.push("", ...cierre);
  return l.join("\n");
}

// ── Barrios: para reconocer "santa rosa" como Zona Norte ──────
// Texto comparable con el de Felipe: minúsculas, sin tildes, solo letras/números y espacios
const plano = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const ROMANOS = { i: "1", ii: "2", iii: "3", iv: "4", v: "5" };
const PREFIJOS = /^(barrios?|loteos?|villa de|zona|b) (de |del )?/;
const ARTICULO = /^(el|la|los|las) /;

// "Barrios de Pozo El Mistol, Sumalao, San Isidro y El Bañado" → ["Pozo El Mistol", "Sumalao", "San Isidro", "El Bañado"]
function nombresDeLugares(lugares) {
  return String(lugares || "")
    .split(/,| y /)
    .map((s) => s.trim().replace(/^barrios? (de |del )?/i, "").trim())
    .filter((s) => s.length >= 3 && !/^[ivx]+$/i.test(s));
}

// Formas en que un vecino puede escribir un barrio: "barrio los plateados i" → "los plateados i", "los plateados", "plateados"
function variantes(nombre) {
  const out = new Set();
  let base = plano(nombre).replace(PREFIJOS, "");
  const sumar = (s) => { s = s.trim(); if (s.length >= 4) out.add(s); };
  sumar(base);
  const sinRomano = base.replace(/ (i|ii|iii|iv|v)$/, "");
  sumar(sinRomano);
  if (ARTICULO.test(sinRomano)) { const sinArt = sinRomano.replace(ARTICULO, ""); if (sinArt.length >= 5) sumar(sinArt); }
  return [...out];
}

const contiene = (texto, frase) => new RegExp(`(^| )${frase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`).test(texto);

// Palabras de queja: si aparecen, el mensaje es un reclamo y NO se responde con el cronograma
const QUEJAS = [
  "reclamo", "reclamos", "reclamar", "queja", "quejarme", "denuncia", "denunciar",
  "no paso", "no pasa", "no pasaron", "no pasan", "no vino", "no vinieron", "no vienen", "no viene",
  "no levantaron", "no levanto", "no recogieron", "no recogio", "no juntaron", "no junto", "nunca pasa", "nunca pasan",
];
const esQueja = (p) => QUEJAS.some((q) => contiene(p, q));

// ── Para Felipe ───────────────────────────────────────────────
function cronogramaVigente() {
  try { return getCronogramaRecoleccion(); } catch { return null; }
}

// Menú de zonas. null si no hay cronograma cargado (Felipe usa el folleto de respaldo).
function menuZonas(datos) {
  const l = ["♻️ *RECOLECCIÓN DE RESIDUOS*", "", "¿En qué zona vivís? Respondé con el *número* o con el *nombre de tu barrio*:", ""];
  datos.zonas.forEach((z, i) => {
    if (i > 0) l.push(""); // una línea en blanco entre zona y zona
    const nombres = z.grupos.flatMap((g) => nombresDeLugares(g.lugares));
    const muestra = nombres.length > 6 ? nombres.slice(0, 6).join(", ") + " y más" : unirY(nombres);
    l.push(`*${i + 1}.* ${z.nombre}${muestra ? `\n      _${muestra}_` : ""}`);
  });
  return l.join("\n");
}

function textoMenuParaVecino(prefijo = "") {
  const c = cronogramaVigente();
  if (!c || !c.datos.zonas.length) return null;
  return (prefijo ? prefijo + "\n\n" : "") + menuZonas(c.datos);
}

// Dentro del menú de Recolección: ¿el vecino eligió una zona (por número, nombre de zona o barrio)?
// Devuelve { zonaId } | { ambiguo: "santa rosa" } | null (no es una elección de zona: Felipe sigue con lo normal)
function elegirZona(p) {
  const c = cronogramaVigente();
  if (!c || !p) return null;
  const zonas = c.datos.zonas;
  if (/^\d{1,2}$/.test(p)) {
    const z = zonas[Number(p) - 1];
    return z ? { zonaId: z.id } : null;
  }
  if (esQueja(p)) return null;
  // Nombre de la zona: "zona norte", "interior 1", "interior i"
  for (const z of zonas) {
    const n = plano(z.nombre);
    const conNumero = n.replace(/ (i|ii|iii|iv|v)$/, (m, r) => " " + ROMANOS[r]);
    if (contiene(p, n) || contiene(p, conNumero)) return { zonaId: z.id };
  }
  // Barrios: gana la coincidencia más larga; si la misma está en dos zonas, no se adivina
  let mejor = null, largo = 0;
  const encontradas = new Map(); // frase → Set(zonaId)
  for (const z of zonas) {
    for (const g of z.grupos) {
      for (const nombre of nombresDeLugares(g.lugares)) {
        for (const v of variantes(nombre)) {
          if (!contiene(p, v)) continue;
          if (!encontradas.has(v)) encontradas.set(v, new Set());
          encontradas.get(v).add(z.id);
          if (v.length > largo) { mejor = v; largo = v.length; }
        }
      }
    }
  }
  if (!mejor) return null;
  const ids = [...encontradas.get(mejor)];
  return ids.length === 1 ? { zonaId: ids[0] } : { ambiguo: mejor };
}

// Mapas de una zona, en el orden en que los manda Felipe (después del horario): primero los recorridos de la
// semana, al final el del fin de semana. Cada uno va en su propio mensaje, con un epígrafe corto.
function mapasDeZona(z) {
  const l = [];
  for (const g of z.grupos) {
    if (!g.mapa) continue;
    const quien = (g.titulo || g.lugares).slice(0, 120);
    l.push({ id: g.mapa, epigrafe: `🗺️ Recorrido de *${quien}* · ${z.nombre}` });
  }
  if (z.finde?.mapa) l.push({ id: z.finde.mapa, epigrafe: `🗺️ Recorrido de fines de semana y feriados · *${z.nombre}*` });
  return l;
}

// Mensaje de una zona listo para mandar: { texto, cuerpo, pie, mapas: [{ imagen: Buffer, mime, epigrafe }], zona } o null
// texto = cuerpo + pie. Con mapas, Felipe manda el cuerpo, después los mapas y el pie al final (en el último mapa).
function respuestaZona(zonaId, pie = "") {
  const c = cronogramaVigente();
  if (!c) return null;
  const avisos = avisosRecoleccionDeHoy();
  const texto = mensajeZona(c.datos, zonaId, { avisos, actualizado: c.fecha });
  if (!texto) return null;
  const z = c.datos.zonas.find((x) => x.id === zonaId);
  const mapas = [];
  for (const { id, epigrafe } of mapasDeZona(z)) {
    const m = getMapaRecoleccion(id);
    if (m) mapas.push({ imagen: Buffer.from(m.datos), mime: m.mime, epigrafe });
  }
  return { texto: pie ? `${texto}\n\n${pie}` : texto, cuerpo: texto, pie, mapas, zona: z.nombre };
}

// ── Carga inicial (folleto impreso de la Dirección de Servicios Públicos) ──
const L_V = [1, 2, 3, 4, 5];
const FINDE = [{ desde: "07:00", hasta: "13:00" }, { desde: "18:00", hasta: "20:00" }];
const franja = (desde, hasta) => [{ desde, hasta }];

function cronogramaDelFolleto(mapas) {
  return {
    zonas: [
      {
        id: "zona-sur", nombre: "Zona Sur",
        grupos: [
          { titulo: "", lugares: "Barrios de Pozo El Mistol, Sumalao, San Isidro y El Bañado", dias: L_V, franjas: franja("05:00", "08:00") },
          { titulo: "", lugares: "Loteo sur del Country, Country Chacras del Valle Nuevo, Antapoca y Nueva Catamarca", dias: [3], franjas: franja("08:00", "11:00") },
          { titulo: "", lugares: "Loteo Mas Saadi y Loteo Mistoles del Sol", dias: [1, 3, 5], franjas: franja("13:00", "17:00") },
          { titulo: "", lugares: "Barrio Los Plateados I y II, Vías Oeste y Bella Vista", dias: [2, 4, 5], franjas: franja("13:00", "17:00") },
          { titulo: "Zona comercial y contenedores", lugares: "Plaza El Aborigen y Plaza de San Isidro", dias: [2, 4, 5], franjas: franja("08:00", "11:00") },
        ],
        finde: {
          franjas: FINDE,
          calles: [
            "Padre Esquiú", "Eulalia A. de Vildoza", "Ramírez de Velazco", "Facundo Segura", "Luis Medina", "Tristán Lobo",
            "Congresal Acevedo", "Dermidio Narváez", "Av. Félix Avellaneda", "Manuel Soria", "Enrique Ocampo", "Tomás Vergara",
          ],
          contenedores: ["Eulalia Ares de Vildoza", "Plaza de San Isidro"],
          mapa: mapas.sur || null,
        },
      },
      {
        id: "zona-norte", nombre: "Zona Norte",
        grupos: [
          { titulo: "", lugares: "Barrios de Villa Dolores, Polcos y Santa Rosa", dias: L_V, franjas: franja("19:00", "21:00") },
          { titulo: "Zona comercial y contenedores", lugares: "", dias: L_V, franjas: franja("17:00", "19:00") },
        ],
        finde: {
          franjas: FINDE,
          calles: [
            "Av. Pres. Castillo", "Crisanto Gómez", "Pacífico Arques", "Olmos de Aguilera", "José J. de Acuña",
            "Manuel Navarro", "Fortunato Rodríguez", "José Espeche", "Av. Felipe Varela",
          ],
          contenedores: ["Plaza de Santa Rosa", "Plaza El Aborigen"],
          mapa: mapas.norte || null,
        },
      },
      {
        id: "interior-1", nombre: "Interior I",
        grupos: [
          { titulo: "", lugares: "Barrios de Santa Cruz, El Portezuelo y Huaycama", dias: [1, 5], franjas: franja("08:00", "12:00") },
        ],
        finde: null,
      },
      {
        id: "interior-2", nombre: "Interior II",
        grupos: [
          { titulo: "", lugares: "Barrios de Las Esquinas, Las Tejas, Aguas Coloradas y Aeropuerto", dias: [2, 4], franjas: franja("08:00", "12:00") },
        ],
        finde: null,
      },
    ],
    telefonos: ["383-4038196", "383-4341011"],
    pie: "Respetá los días y horarios de tu zona.",
  };
}

// Si todavía no hay ningún cronograma guardado, carga el del folleto (con los mapas recortados del folleto).
function sembrarCronogramaInicial(logger = console) {
  if (getCronogramaRecoleccion()) return;
  const mapas = {};
  for (const [clave, archivo] of [["sur", "recoleccion-mapa-sur.jpg"], ["norte", "recoleccion-mapa-norte.jpg"]]) {
    try { mapas[clave] = guardarMapaRecoleccion("image/jpeg", fs.readFileSync(path.join(__dirname, "public", "docs", archivo))); }
    catch { /* sin el archivo el cronograma se carga igual, sin mapa */ }
  }
  const v = validarCronograma(cronogramaDelFolleto(mapas));
  if (v.error) { logger.error?.(`[Recolección] La carga inicial no es válida: ${v.error}`); return; }
  guardarCronogramaRecoleccion(v.datos, "Carga inicial", "Datos del folleto impreso");
  logger.info?.("[Recolección] Cronograma inicial cargado con los datos del folleto.");
}

module.exports = {
  validarCronograma, mensajeZona, menuZonas, textoDias, textoFranjas, sembrarCronogramaInicial, NOMBRE_DIA,
  // Para Felipe
  QUEJAS, esQueja, textoMenuParaVecino, elegirZona, respuestaZona,
};
