// Motor común de las diapositivas del carrusel: escala 1080×1350, reproduce la animación en bucle
// y la reinicia con Espacio/R o cuando la vista previa avisa con postMessage('restart').
// Si la página corre con el reloj virtual del editor (editor/tiempo.js), no arranca sola:
// el editor o el exportador de MP4 la manejan con window.carruselMotor.
(() => {
  const deck = document.getElementById('deck'), sec = document.querySelector('.slide');
  const fit = () => { const s = Math.min(innerWidth / 1080, innerHeight / 1350); deck.style.transform = 'translate(-50%,-50%) scale(' + s + ')'; };
  addEventListener('resize', fit); fit();

  const cfg = window.CARRUSEL || {};
  const DUR = cfg.dur || 6000, SALIDA = 750;
  const virtual = !!window.__tiempo;
  let T = [], loopT = null;
  window.at = (fn, ms) => T.push(setTimeout(fn, ms));

  function play(){
    T.forEach(clearTimeout); T = []; clearTimeout(loopT);
    sec.classList.add('noanim'); sec.classList.remove('on');
    if (cfg.reset) cfg.reset();
    void sec.offsetWidth; sec.classList.remove('noanim'); void sec.offsetWidth;
    sec.classList.add('on');
    if (cfg.run) cfg.run();
    loopT = setTimeout(() => { sec.classList.remove('on'); loopT = setTimeout(play, SALIDA); }, DUR);
  }

  const ready = Promise.all([document.fonts.ready, ...[...document.images].map(im => im.complete ? 0 : new Promise(r => { im.onload = im.onerror = r; }))]);
  window.carruselMotor = { play, ready, dur: DUR, salida: SALIDA };
  if (virtual) return;

  addEventListener('keydown', e => { const k = e.key.toLowerCase(); if (k === ' ' || k === 'r') { e.preventDefault(); play(); } });
  addEventListener('message', e => { if (e.data === 'restart') play(); });
  let hideT; addEventListener('mousemove', () => { document.body.style.cursor = ''; clearTimeout(hideT); hideT = setTimeout(() => document.body.style.cursor = 'none', 1500); });

  ready.then(() => setTimeout(play, 250));
})();
