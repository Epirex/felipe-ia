/* Felipe · utilidades de interfaz compartidas (tema, diálogos, avisos, menús).
   Todo el texto se arma con textContent: nunca con innerHTML. */
(function () {
  "use strict";
  const raiz = document.documentElement;
  const mqOscuro = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  const oyentes = [];

  // ── Tema claro / oscuro ──
  function temaActual() {
    const t = raiz.getAttribute("data-theme");
    if (t === "dark" || t === "light") return t;
    return mqOscuro && mqOscuro.matches ? "dark" : "light";
  }

  function actualizarControlesTema() {
    const oscuro = temaActual() === "dark";
    document.querySelectorAll("[data-tema-icono]").forEach((n) => { n.textContent = oscuro ? "light_mode" : "dark_mode"; });
    document.querySelectorAll("[data-tema-texto]").forEach((n) => { n.textContent = oscuro ? "Usar modo claro" : "Usar modo oscuro"; });
  }

  function avisarCambioTema() {
    actualizarControlesTema();
    oyentes.forEach((f) => { try { f(temaActual()); } catch (e) { console.error(e); } });
  }

  function alternarTema() {
    const nuevo = temaActual() === "dark" ? "light" : "dark";
    raiz.setAttribute("data-theme", nuevo);
    try { localStorage.setItem("felipe_theme", nuevo); } catch (e) {}
    avisarCambioTema();
  }

  if (mqOscuro && mqOscuro.addEventListener) {
    mqOscuro.addEventListener("change", () => { if (!raiz.hasAttribute("data-theme")) avisarCambioTema(); });
  }

  // ── Diálogos propios (reemplazan a confirm() y alert()) ──
  function boton(texto, clase, valor) {
    const b = document.createElement("button");
    b.type = "submit"; b.value = valor; b.className = "btn " + clase; b.textContent = texto;
    return b;
  }

  function abrirDialogo({ titulo, texto, destacado, botones, enfocar }) {
    return new Promise((resolver) => {
      const d = document.createElement("dialog");
      const f = document.createElement("form");
      f.method = "dialog"; f.className = "dlg";
      const h = document.createElement("h3");
      h.id = "dlg-ui-t"; h.textContent = titulo;
      d.setAttribute("aria-labelledby", "dlg-ui-t");
      f.appendChild(h);
      if (destacado) { const g = document.createElement("div"); g.className = "destacado"; g.textContent = destacado; f.appendChild(g); }
      if (texto) { const p = document.createElement("p"); p.style.whiteSpace = "pre-line"; p.textContent = texto; f.appendChild(p); }
      const pie = document.createElement("div");
      pie.className = "pie";
      botones.forEach((b) => pie.appendChild(b));
      f.appendChild(pie);
      d.appendChild(f);
      // Se resuelve apenas se toca un botón (submit) o se cierra con Escape (close); lo que ocurra primero
      let hecho = false;
      const terminar = (valor) => {
        if (hecho) return;
        hecho = true;
        resolver(valor);
        if (d.open) d.close();
        d.remove();
      };
      f.addEventListener("submit", (ev) => terminar(ev.submitter ? ev.submitter.value : ""));
      d.addEventListener("cancel", () => terminar(""));
      d.addEventListener("close", () => terminar(d.returnValue));
      document.body.appendChild(d);
      d.showModal();
      const foco = botones[enfocar == null ? botones.length - 1 : enfocar];
      if (foco) foco.focus();
    });
  }

  // confirmar({ titulo, texto, aceptar, cancelar, peligro }) → Promise<boolean>
  async function confirmar(o) {
    const cancelar = boton(o.cancelar || "Cancelar", "", "no");
    const aceptar = boton(o.aceptar || "Aceptar", o.peligro ? "btn-danger" : "btn-filled", "si");
    const v = await abrirDialogo({ titulo: o.titulo, texto: o.texto, botones: [cancelar, aceptar], enfocar: o.peligro ? 0 : 1 });
    return v === "si";
  }

  // informar({ titulo, texto, destacado, boton }) → Promise<void>
  async function informar(o) {
    await abrirDialogo({ titulo: o.titulo, texto: o.texto, destacado: o.destacado, botones: [boton(o.boton || "Entendido", "btn-filled", "ok")], enfocar: 0 });
  }

  // ── Aviso breve ──
  let snack = null, tSnack = 0;
  function avisar(texto) {
    if (!snack) {
      snack = document.createElement("div");
      snack.className = "snack"; snack.setAttribute("role", "status"); snack.setAttribute("aria-live", "polite");
      document.body.appendChild(snack);
    }
    snack.textContent = texto;
    snack.classList.add("visible");
    clearTimeout(tSnack);
    tSnack = setTimeout(() => snack.classList.remove("visible"), 4000);
  }

  // ── Menús desplegables (<details class="menu">): cierran al tocar afuera o con Escape ──
  document.addEventListener("click", (ev) => {
    document.querySelectorAll("details.menu[open]").forEach((m) => { if (!m.contains(ev.target)) m.removeAttribute("open"); });
    const item = ev.target.closest && ev.target.closest("details.menu .menu-item");
    if (item) { const m = item.closest("details.menu"); if (m) m.removeAttribute("open"); }
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    document.querySelectorAll("details.menu[open]").forEach((m) => {
      m.removeAttribute("open");
      const s = m.querySelector("summary"); if (s) s.focus();
    });
  });

  // ── Ojito de contraseña: <button data-ver-pass="id-del-input"> ──
  document.addEventListener("click", (ev) => {
    const b = ev.target.closest && ev.target.closest("button[data-ver-pass]");
    if (!b) return;
    const inp = document.getElementById(b.dataset.verPass);
    if (!inp) return;
    const mostrar = inp.type === "password";
    inp.type = mostrar ? "text" : "password";
    const ic = b.querySelector(".material-symbols-outlined");
    if (ic) ic.textContent = mostrar ? "visibility_off" : "visibility";
    b.title = mostrar ? "Ocultar contraseña" : "Mostrar contraseña";
    b.setAttribute("aria-label", b.title);
  });

  document.addEventListener("click", (ev) => {
    if (ev.target.closest && ev.target.closest("[data-alternar-tema]")) alternarTema();
  });

  document.addEventListener("DOMContentLoaded", actualizarControlesTema);

  window.FelipeUI = {
    temaActual, alternarTema, confirmar, informar, avisar,
    onTema(f) { oyentes.push(f); },
    movimientoReducido: () => !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches),
  };
})();
