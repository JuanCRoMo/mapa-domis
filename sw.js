// Mapa Domis: guarda la app para abrir rápido y recibe capturas compartidas.
const VERSION = 'domis-v10';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/parser.js', 'js/geocoder.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION && k !== 'share-inbox' && k !== 'cdn').map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // Captura o texto compartido desde otra app (menú Compartir de Android)
  if (e.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      const form = await e.request.formData();
      const inbox = await caches.open('share-inbox');
      const files = form.getAll('image').filter(f => f && f.size);
      const text = [form.get('title'), form.get('text'), form.get('url')].filter(Boolean).join('\n');
      const stamp = Date.now();
      for (let i = 0; i < files.length; i++) await inbox.put('shared-image-' + stamp + '-' + i, new Response(files[i]));
      if (!files.length && text) await inbox.put('shared-text-' + stamp, new Response(text));
      return Response.redirect('./?shared=1', 303);
    })());
    return;
  }
  if (e.request.method !== 'GET') return;
  // Librerías del CDN (mapa y lector): guardarlas para la próxima vez
  if (url.hostname === 'cdn.jsdelivr.net') {
    e.respondWith(caches.open('cdn').then(async c => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const r = await fetch(e.request);
      if (r.ok) c.put(e.request, r.clone());
      return r;
    }));
    return;
  }
  // Archivos de la app: primero la red (para tener lo último), si no hay señal, lo guardado
  if (url.origin === location.origin) {
    e.respondWith(fetch(e.request).then(r => {
      if (r.ok) caches.open(VERSION).then(c => c.put(e.request, r.clone()));
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true })));
  }
});
