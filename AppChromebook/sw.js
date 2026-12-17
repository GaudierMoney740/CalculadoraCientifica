// Service worker del terminal:
//  1. Guarda la app para que funcione sin conexión (primero intenta la red, así se actualiza sola).
//  2. Guarda Python (Pyodide) y los paquetes descargados para usarlos sin conexión.
//  3. Añade las cabeceras COOP/COEP que activan el "aislamiento" que Python necesita
//     para input() y Ctrl+C (GitHub Pages no deja configurarlas de otra forma).
const APP = 'terminal-app-v2';
const EXTERNO = 'terminal-externo-v1';
const ARCHIVOS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/estilo.css',
  './js/vfs.js',
  './js/shell.js',
  './js/comandos.js',
  './js/python.js',
  './js/python-worker.js',
  './js/editor.js',
  './js/terminal.js',
  './js/app.js',
  './iconos/icono.svg',
  './iconos/icono-192.png',
  './iconos/icono-512.png',
];
// Descargas externas que se guardan (Pyodide y paquetes de PyPI)
const GUARDAR = [/^https:\/\/cdn\.jsdelivr\.net\/pyodide\//, /^https:\/\/files\.pythonhosted\.org\//];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(APP).then((c) => c.addAll(ARCHIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((claves) => Promise.all(claves.filter((k) => k !== APP && k !== EXTERNO).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function aislar(resp) {
  if (!resp || resp.status === 0 || resp.type === 'opaque') return resp;
  const h = new Headers(resp.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'credentialless');
  h.set('Cross-Origin-Resource-Policy', 'cross-origin');
  return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: h });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    // archivos de la app: red primero, caché si no hay conexión
    e.respondWith(
      fetch(req)
        .then((r) => {
          if (r.ok) {
            const copia = r.clone();
            caches.open(APP).then((c) => c.put(req, copia));
          }
          return aislar(r);
        })
        .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => aislar(r) || Response.error()))
    );
    return;
  }

  if (req.mode === 'cors' && GUARDAR.some((re) => re.test(req.url))) {
    // Pyodide y paquetes: caché primero (no cambian para una misma versión)
    e.respondWith(
      caches.open(EXTERNO).then((c) =>
        c.match(req).then(
          (r) =>
            r ||
            fetch(req).then((resp) => {
              if (resp.ok) c.put(req, resp.clone());
              return resp;
            })
        )
      )
    );
  }
});
