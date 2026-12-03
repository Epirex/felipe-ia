// ============================================================
// Service worker del panel de reclamos (app instalable)
// - Guarda solo la "cáscara": la pantalla, estilos, scripts, íconos y logo.
// - NUNCA guarda datos de reclamos ni respuestas de /api (son datos personales).
// - La pantalla se pide siempre primero a internet; la copia guardada solo
//   se usa si no hay conexión, así nunca queda una versión vieja.
// Al cambiar archivos de la lista, subí el número de VERSION.
// ============================================================
const VERSION = "reclamos-v1";
const CASCARA = [
  "/reclamos",
  "/assets/felipe-m3.css",
  "/assets/felipe-ui.js",
  "/assets/favicon-32.png",
  "/assets/reclamos-icono-192.png",
  "/assets/logo-valle-viejo.png",
  "/assets/logo-valle-viejo-oscuro.png",
];

self.addEventListener("install", (ev) => {
  ev.waitUntil(caches.open(VERSION).then((c) => c.addAll(CASCARA)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (ev) => {
  ev.waitUntil(
    caches.keys()
      .then((claves) => Promise.all(claves.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (ev) => {
  const req = ev.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Otros sitios (fuentes de Google) y datos (/api) van directo a internet, sin guardar nada
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  // La pantalla: primero internet, si no hay conexión la copia guardada
  if (req.mode === "navigate") {
    ev.respondWith(
      fetch(req)
        .then((r) => {
          if (r.ok) { const copia = r.clone(); caches.open(VERSION).then((c) => c.put("/reclamos", copia)); }
          return r;
        })
        .catch(() => caches.match("/reclamos"))
    );
    return;
  }

  // Estilos, scripts e imágenes: se usa la copia guardada y se actualiza por detrás
  if (url.pathname.startsWith("/assets/")) {
    ev.respondWith(
      caches.open(VERSION).then(async (c) => {
        const guardada = await c.match(req);
        const red = fetch(req).then((r) => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => guardada);
        return guardada || red;
      })
    );
  }
});
