// ============================================================
// Service worker del panel de reclamos (app instalable)
// - Guarda solo la "cáscara": la pantalla, estilos, scripts, íconos y logo.
// - NUNCA guarda datos de reclamos ni respuestas de /api (son datos personales).
// - La pantalla se pide siempre primero a internet; la copia guardada solo
//   se usa si no hay conexión, así nunca queda una versión vieja.
// - Las direcciones son relativas a donde está este archivo: en producción vive en
//   valleviejociudad.com.ar/felipe/dashboard/ y en local en la raíz.
// - También muestra los avisos de reclamos nuevos (push) y abre el reclamo al tocarlos.
// Al cambiar archivos de la lista, subí el número de VERSION.
// ============================================================
const VERSION = "reclamos-v6";
const BASE = new URL("./", self.location).pathname; // "/felipe/dashboard/" o "/"
const PANTALLA = BASE + "reclamos";
// Dirección de la app instalada: /felipe/reclamos en producción, /reclamos en local (igual que el manifiesto).
// Los avisos abren acá y no en /felipe/dashboard/reclamos, que pertenece a la app del panel principal.
const APP = new URL("../reclamos", self.location).pathname;
const CASCARA = [
  PANTALLA,
  BASE + "assets/felipe-m3.css",
  BASE + "assets/felipe-ui.js",
  BASE + "assets/favicon-32.png",
  BASE + "assets/reclamos-icono-192.png",
  BASE + "assets/logo-valle-viejo.png",
  BASE + "assets/logo-valle-viejo-oscuro.png",
  BASE + "assets/felipe-wordmark.svg",
  BASE + "assets/reclamo-imagen.js",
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

// ── Avisos de reclamos nuevos ──
// El aviso trae solo número y categoría (nada de datos personales: se ve con el celular bloqueado).
self.addEventListener("push", (ev) => {
  let d = {};
  try { d = ev.data ? ev.data.json() : {}; } catch (e) { d = { texto: ev.data && ev.data.text() }; }
  const titulo = d.titulo || "Nuevo reclamo";
  ev.waitUntil(Promise.all([
    self.registration.showNotification(titulo, {
      body: d.texto || "Tocá para verlo.",
      icon: BASE + "assets/reclamos-icono-192.png",
      badge: BASE + "assets/reclamos-icono-192.png",
      tag: "reclamo-" + (d.numero || Date.now()), // el mismo reclamo no se repite
      data: { numero: d.numero || "" },
      lang: "es-AR",
    }),
    // Si la app está abierta, que actualice la lista sola
    self.clients.matchAll({ type: "window", includeUncontrolled: true })
      .then((ventanas) => ventanas.forEach((v) => v.postMessage({ tipo: "reclamo-nuevo", numero: d.numero || "" }))),
  ]));
});

// Al tocar el aviso: si la app ya está abierta se trae al frente y muestra el reclamo; si no, se abre
self.addEventListener("notificationclick", (ev) => {
  ev.notification.close();
  const numero = (ev.notification.data && ev.notification.data.numero) || "";
  const destino = APP + (numero ? "?n=" + encodeURIComponent(numero) : "");
  ev.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((ventanas) => {
      const abierta = ventanas.find((v) => new URL(v.url).pathname.endsWith("/reclamos"));
      if (abierta) {
        abierta.postMessage({ tipo: "abrir-reclamo", numero });
        return abierta.focus();
      }
      return self.clients.openWindow(destino);
    })
  );
});
