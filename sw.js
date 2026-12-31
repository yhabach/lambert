/* sw.js : garde une copie de l'application dans l'iPhone pour l'ouvrir sans réseau.
 * À chaque nouvelle version de l'application, changer VERSION. */
const VERSION = "lambert-2.0";
const FICHIERS = ["./", "index.html", "style.css", "geo.js", "app.js", "trace.js", "sauvegarde.js", "manifest.json",
  "icone-180.png", "icone-192.png", "icone-512.png"];

// Installation : tout est téléchargé d'un bloc. Si un seul fichier manque, rien n'est installé
// et l'ancienne version, complète, reste en service.
self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(VERSION)
      .then((c) => c.addAll(FICHIERS.map((f) => new Request(f, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((cles) => Promise.all(cles.filter((c) => c.startsWith("lambert-") && c !== VERSION).map((c) => caches.delete(c))))
      .then(() => self.clients.claim())
  );
});

// Réponse : la copie locale d'abord, le réseau seulement si elle manque.
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== self.location.origin) return;
  const cible = e.request.mode === "navigate" ? "index.html" : e.request;
  e.respondWith(
    caches.open(VERSION)
      .then((c) => c.match(cible, { ignoreSearch: true }))
      .then((r) => r || fetch(e.request))
  );
});
