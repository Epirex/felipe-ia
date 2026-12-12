// ============================================================
// IMAGEN DE UN RECLAMO para compartir (WhatsApp, correo…)
// La usan el panel de Reclamos y el de Recolección, así la imagen es igual en los dos.
// Se dibuja en un <canvas> dentro del navegador: los datos nunca salen a otro servidor.
//
//   const blob = await FelipeReclamoImagen.crear(reclamo, colorDeCategoria);
// ============================================================
(function () {
  // Carpeta donde está publicado el panel (en producción no es "/"): se toma del <link> del manifiesto
  const BASE = new URL(".", document.querySelector('link[rel="manifest"]').href).pathname;
  let colorDe = () => "#78909c";

  // "2026-11-15 00:57:08" → "15/11/2026 00:57"
  function fechaLinda(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(s || "");
    return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : (s || "");
  }
  const origenDe = (r) => (r.cargado_por ? "Funcionario" : (r.via_audio ? "Audio" : "Texto"));

  // Se dibuja en un <canvas> dentro del navegador: los datos nunca salen a otro servidor.
  // La imagen va siempre en modo claro para que se lea bien en cualquier teléfono o impresa.
  const PALETA = {
    primario: "#415f91", sobrePrimario: "#ffffff", primarioCont: "#d6e3ff", sobrePrimarioCont: "#001b3e",
    fondo: "#f9f9ff", blanco: "#ffffff", texto: "#191c20", textoSec: "#44474e", borde: "#c4c6d0",
    secundarioCont: "#dae2f9", sobreSecundarioCont: "#131c2b",
  };
  const PALETA_ESTADO = {
    "Pendiente": ["#ffddb8", "#2a1700", "#8a4f00"], "En curso": ["#d6e3ff", "#001b3e", "#415f91"],
    "Resuelto": ["#b6f2c0", "#002109", "#1e7a36"], "Rechazado": ["#e2e2e9", "#191c20", "#74777f"],
  };
  const fuente = (peso, tam) => `${peso} ${tam}px Roboto, system-ui, -apple-system, "Segoe UI", sans-serif`;
  const imagenes = {};
  function cargarImagen(archivo) {
    if (imagenes[archivo]) return Promise.resolve(imagenes[archivo]);
    return new Promise((ok) => {
      const i = new Image();
      i.onload = () => { imagenes[archivo] = i; ok(i); };
      i.onerror = () => ok(null);
      i.src = BASE + "assets/" + archivo;
    });
  }

  // Corta el texto en renglones que entren en "ancho" (respeta los saltos de línea del vecino)
  function renglones(x, texto, ancho) {
    const out = [];
    for (const parrafo of String(texto || "").split(/\r?\n/)) {
      let linea = "";
      for (let palabra of parrafo.split(/\s+/).filter(Boolean)) {
        // Palabras larguísimas (links, números pegados): se parten por letra
        while (x.measureText(palabra).width > ancho) {
          let i = 1;
          while (i < palabra.length && x.measureText(palabra.slice(0, i + 1)).width <= ancho) i++;
          if (linea) { out.push(linea); linea = ""; }
          out.push(palabra.slice(0, i)); palabra = palabra.slice(i);
        }
        const prueba = linea ? linea + " " + palabra : palabra;
        if (x.measureText(prueba).width <= ancho) linea = prueba;
        else { out.push(linea); linea = palabra; }
      }
      out.push(linea);
    }
    return out;
  }

  // Escribe un bloque de texto y devuelve dónde termina
  function bloque(x, texto, px, y, ancho, { peso = 400, tam = 34, alto = 48, color = PALETA.texto } = {}) {
    x.font = fuente(peso, tam); x.fillStyle = color; x.textBaseline = "middle";
    const ls = renglones(x, texto, ancho);
    ls.forEach((l, i) => x.fillText(l, px, y + i * alto + alto / 2));
    return y + ls.length * alto;
  }

  function rect(x, px, py, w, h, radio, relleno, borde) {
    x.beginPath();
    if (x.roundRect) x.roundRect(px, py, w, h, radio); else x.rect(px, py, w, h);
    if (relleno) { x.fillStyle = relleno; x.fill(); }
    if (borde) { x.strokeStyle = borde; x.lineWidth = 2; x.stroke(); }
  }

  // Dibuja el reclamo completo y devuelve la altura total que ocupa.
  // Se llama dos veces: la primera solo para medir, la segunda en el lienzo del tamaño justo.
  function dibujarReclamo(x, r, logo, felipe) {
    const W = 1080, P = 64, AN = W - P * 2;
    x.fillStyle = PALETA.fondo; x.fillRect(0, 0, W, x.canvas.height);

    // Encabezado blanco: logo de la Municipalidad a la izquierda y "Felipe" a la derecha
    x.fillStyle = PALETA.blanco; x.fillRect(0, 0, W, 168);
    if (logo) { const h = 84; x.drawImage(logo, P, 42, logo.width * h / logo.height, h); }
    if (felipe) {
      // Insignia con el degradé azul de la presentación y la palabra "Felipe" en verde lima
      const fh = 60, fw = felipe.width * fh / felipe.height, bw = fw + 64, bh = 104;
      const bx = W - P - bw, by = (168 - bh) / 2;
      const g = x.createLinearGradient(bx, by, bx + bw, by + bh);
      g.addColorStop(0, "#0a8fd2"); g.addColorStop(0.5, "#0b6aa2"); g.addColorStop(1, "#064467");
      rect(x, bx, by, bw, bh, 28, g);
      x.drawImage(felipe, bx + 32, by + (bh - fh) / 2 + 2, fw, fh);
    }

    // Banda azul: número, fecha y estado
    let y = 168;
    x.fillStyle = PALETA.primario; x.fillRect(0, y, W, 216);
    x.textBaseline = "middle";
    x.font = fuente(500, 24); x.fillStyle = PALETA.primarioCont; x.fillText("RECLAMO DE VECINO", P, y + 50);
    x.font = fuente(700, 76); x.fillStyle = PALETA.sobrePrimario; x.fillText("N° " + r.numero, P, y + 116);
    x.font = fuente(400, 26); x.fillStyle = PALETA.primarioCont; x.fillText(fechaLinda(r.fecha) + " hs · " + origenDe(r), P, y + 178);
    // Píldora del estado
    const [eBg, eFg, eDot] = PALETA_ESTADO[r.estado] || PALETA_ESTADO["Rechazado"];
    x.font = fuente(500, 30);
    const tw = x.measureText(r.estado).width, pw = tw + 28 + 16 + 14 + 28, ph = 64;
    const pxE = W - P - pw, pyE = y + 108 - ph / 2;
    rect(x, pxE, pyE, pw, ph, 32, eBg);
    x.beginPath(); x.arc(pxE + 28 + 7, pyE + ph / 2, 7, 0, Math.PI * 2); x.fillStyle = eDot; x.fill();
    x.fillStyle = eFg; x.fillText(r.estado, pxE + 28 + 14 + 16, pyE + ph / 2 + 1);
    y += 216 + 48;

    const etiqueta = (t, px, py) => { x.font = fuente(500, 24); x.fillStyle = PALETA.textoSec; x.textBaseline = "middle"; x.fillText(t, px, py + 16); return py + 40; };

    // Categoría
    let yy = etiqueta("Categoría", P, y);
    x.beginPath(); x.arc(P + 10, yy + 24, 10, 0, Math.PI * 2); x.fillStyle = colorDe(r.categoria); x.fill();
    yy = bloque(x, r.categoria, P + 34, yy, AN - 34, { peso: 500 });
    y = yy + 32;

    // Vecino y DNI / Teléfono y domicilio, en dos columnas
    const col = (AN - 32) / 2, x2 = P + col + 32;
    const par = (t1, v1, t2, v2) => {
      const a = bloque(x, v1, P, etiqueta(t1, P, y), col);
      const b = t2 ? bloque(x, v2, x2, etiqueta(t2, x2, y), col) : a;
      y = Math.max(a, b) + 32;
    };
    par("Vecino", r.nombre, "DNI", String(r.dni));
    par("Teléfono", r.telefono ? String(r.telefono) : "No informado", "Cargado", r.cargado_por ? "Por " + r.cargado_por : (r.via_audio ? "Por WhatsApp (audio)" : "Por WhatsApp (texto)"));
    y = bloque(x, r.domicilio, P, etiqueta("Domicilio o lugar", P, y), AN) + 40;

    // Detalle en un recuadro blanco (lo más importante)
    y = etiqueta("Detalle del reclamo", P, y) + 8;
    x.font = fuente(400, 34);
    const lsD = renglones(x, r.detalle, AN - 64);
    const hD = lsD.length * 50 + 56;
    rect(x, P, y, AN, hD, 24, PALETA.blanco, PALETA.borde);
    bloque(x, r.detalle, P + 32, y + 28, AN - 64, { alto: 50 });
    y += hD + 40;

    // Comentario del área
    if (r.respuesta) {
      y = etiqueta("Comentario enviado al vecino", P, y) + 8;
      x.font = fuente(400, 30);
      const lsR = renglones(x, r.respuesta, AN - 64);
      const hR = lsR.length * 44 + 48;
      rect(x, P, y, AN, hR, 24, PALETA.secundarioCont);
      bloque(x, r.respuesta, P + 32, y + 24, AN - 64, { tam: 30, alto: 44, color: PALETA.sobreSecundarioCont });
      y += hR + 32;
    }

    // Seguimiento
    const seg = [];
    if (r.estado_fecha) seg.push("Último cambio de estado: " + fechaLinda(r.estado_fecha) + " hs" + (r.estado_por ? " — " + r.estado_por : ""));
    if (r.consultas > 0) seg.push("El vecino consultó el estado " + (r.consultas === 1 ? "1 vez" : r.consultas + " veces") + " por WhatsApp" + (r.ultima_consulta ? " (última: " + fechaLinda(r.ultima_consulta) + ")" : ""));
    for (const s of seg) y = bloque(x, s, P, y, AN, { tam: 26, alto: 38, color: PALETA.textoSec }) + 8;
    if (seg.length) y += 16;

    // Pie: cuándo se compartió
    x.fillStyle = PALETA.borde; x.fillRect(P, y, AN, 2);
    y += 28;
    const ahora = new Date();
    const hoy = String(ahora.getDate()).padStart(2, "0") + "/" + String(ahora.getMonth() + 1).padStart(2, "0") + "/" + ahora.getFullYear() +
      " " + String(ahora.getHours()).padStart(2, "0") + ":" + String(ahora.getMinutes()).padStart(2, "0");
    y = bloque(x, "Compartido el " + hoy + " hs", P, y, AN, { tam: 24, alto: 34, color: PALETA.textoSec });
    y = bloque(x, "Reclamo gestionado por Felipe Asistente Virtual", P, y, AN, { tam: 24, alto: 34, color: PALETA.textoSec });
    return y + P;
  }

  async function crearImagenReclamo(r) {
    try { await Promise.all([fuente(400, 34), fuente(500, 34), fuente(700, 76)].map((f) => document.fonts.load(f))); } catch (e) {}
    const [logo, felipe] = await Promise.all([cargarImagen("logo-valle-viejo.png"), cargarImagen("felipe-wordmark.svg")]);
    const medir = document.createElement("canvas");
    medir.width = 1080; medir.height = 1;
    const alto = Math.ceil(dibujarReclamo(medir.getContext("2d"), r, logo, felipe));
    const c = document.createElement("canvas");
    c.width = 1080; c.height = alto;
    dibujarReclamo(c.getContext("2d"), r, logo, felipe);
    return new Promise((ok, mal) => c.toBlob((b) => (b ? ok(b) : mal(new Error("sin imagen"))), "image/png"));
  }

  window.FelipeReclamoImagen = {
    crear(r, color) { if (typeof color === "function") colorDe = color; return crearImagenReclamo(r); },
  };
})();
