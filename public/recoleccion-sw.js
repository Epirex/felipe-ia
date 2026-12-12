// ============================================================
// Service worker de la app de Recolección (app instalable)
// - Guarda solo la "cáscara": la pantalla, estilos, scripts, íconos y logo.
// - NUNCA guarda respuestas de /api: el cronograma se pide siempre a internet.
// - La pantalla se pide siempre primero a internet; la copia guardada solo
//   se usa si no hay conexión, así nunca queda una versión vieja.
// - Se registra con alcance ".../recoleccion" (no la carpeta entera) para no pisar
//   el service worker de Reclamos, que usa la carpeta completa.
// Al cambiar archivos de la lista, subí el número de VERSION.
// ============================================================
const VERSION = "recoleccion-v4";
const BASE = new URL("./", self.location).pathname; // "/felipe/dashboard/" o "/"
const PANTALLA = BASE + "recoleccion";
const CASCARA = [
  PANTALLA,
  BASE + "assets/felipe-m3.css",
  BASE + "assets/felipe-ui.js",
  BASE + "assets/favicon-32.png",
  BASE + "assets/recoleccion-icono-192.png",
  BASE + "assets/logo-valle-viejo.png",
  BASE + "assets/logo-valle-viejo-oscuro.png",
  BASE + "assets/reclamo-imagen.js",
  BASE + "assets/felipe-wordmark.svg",
];

self.addEventListener("install", (ev) => {
  ev.waitUntil(caches.open(VERSION).then((c) => c.addAll(CASCARA)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (ev) => {
  ev.waitUntil(
    caches.keys()
      .then((claves) => Promise.all(claves.filter((k) => k.startsWith("recoleccion-") && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (ev) => {
  const req = ev.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Otros sitios (fuentes de Google) y datos (/api) van directo a internet, sin guardar nada
  if (url.origin !== self.location.origin || url.pathname.includes("/api/")) return;

  // La pantalla de recolección: primero internet, si no hay conexión la copia guardada
  if (req.mode === "navigate") {
    if (url.pathname !== PANTALLA) return;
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
