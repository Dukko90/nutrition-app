// Service worker: tiene in cache i file dell'app per l'uso offline.
// Le chiamate allo script Google non passano di qui (altra origine).
const VERSION = 'np-v55';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'comune.js', 'manifest.webmanifest', 'icons/icon-192-v2.png', 'icons/icon-512-v2.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Rete prima, cache come riserva: gli aggiornamenti arrivano subito quando sei online.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    // no-cache: chiede sempre al server se il file è cambiato (risposta 304 se no),
    // invece di riusare per 10 minuti la copia nella cache HTTP di GitHub Pages
    fetch(e.request, { cache: 'no-cache' })
      .then(res => {
        // in cache solo le risposte buone: una pagina d'errore non deve sostituire la copia offline
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then(c => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
  );
});
