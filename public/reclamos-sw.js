// ============================================================
// Service worker del panel de reclamos (app instalable)
// - Guarda solo la "cáscara": la pantalla, estilos, scripts, íconos y logo.
// - NUNCA guarda datos de reclamos ni respuestas de /api (son datos personales).
// - La pantalla se pide siempre primero a internet; la copia guardada solo
//   se usa si no hay conexión, así nunca queda una versión vieja.
// - Las direcciones son relativas a donde está este archivo: en producción vive en
//   valleviejociudad.com.ar/felipe/dashboard/ y en local en la raíz.
// Al cambiar archivos de la lista, subí el número de VERSION.
// ============================================================
const VERSION = "reclamos-v3";
const BASE = new URL("./", self.location).pathname; // "/felipe/dashboard/" o "/"
const PANTALLA = BASE + "reclamos";
const CASCARA = [
  PANTALLA,
  BASE + "assets/felipe-m3.css",
  BASE + "assets/felipe-ui.js",
  BASE + "assets/favicon-32.png",
  BASE + "assets/reclamos-icono-192.png",
  BASE + "assets/logo-valle-viejo.png",
  BASE + "assets/logo-valle-viejo-oscuro.png",
  BASE + "assets/felipe-wordmark.svg",
];

self.addEventListener("install", (ev) => {
  ev.waitUntil(caches.open(VERSION).then((c) => c.addAll(CASCARA)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (ev) => {
  ev.waitUntil(
    caches.keys()
      .then((claves) => Promise.all(claves.filter((k) => k.startsWith("reclamos-") && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (ev) => {
  const req = ev.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Otros sitios (fuentes de Google) y datos (/api) van directo a internet, sin guardar nada
  if (url.origin !== self.location.origin || url.pathname.includes("/api/")) return;

  // La pantalla de reclamos: primero internet, si no hay conexión la copia guardada
  if (req.mode === "navigate") {
    if (url.pathname !== PANTALLA) return; // el resto del panel no se toca
    ev.respondWith(
      fetch(req)
        .then((r) => {
          if (r.ok) { const copia = r.clone(); caches.open(VERSION).then((c) => c.put(PANTALLA, copia)); }
          return r;
        })
        .catch(() => caches.match(PANTALLA))
    );
    return;
  }

  // Estilos, scripts e imágenes: se usa la copia guardada y se actualiza por detrás
  if (url.pathname.startsWith(BASE + "assets/")) {
    ev.respondWith(
      caches.open(VERSION).then(async (c) => {
        const guardada = await c.match(req);
        const red = fetch(req).then((r) => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => guardada);
        return guardada || red;
      })
    );
  }
});
