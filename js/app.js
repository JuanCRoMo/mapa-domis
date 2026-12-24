/* Mapa Domis: capturas de pedidos -> mapa con recogida, entrega y tu ubicación. */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const COLORS = ['#e8590c', '#1c7ed6', '#2b8a3e', '#ae3ec9', '#e03131', '#0b7285', '#f08c00', '#5f3dc4', '#c2255c', '#364fc7'];
  const CENTER = [6.2442, -75.5812];
  const CASA = [-75.5965, 6.2525]; // La América, por si no hay GPS (lng, lat)
  const ROAD_FACTOR = 1.35; // calle real vs línea recta, aproximado
  const HILL_M = 40; // metros de subida para avisar "loma"
  const MAX_AGE_MIN = 20; // pedidos más viejos se borran al cargar capturas nuevas

  let orders = load('domis.orders') || [];
  let lastText = localStorage.getItem('domis.lastText') || '';
  let me = null; // {lat,lng,acc}
  let meElev = null;
  let selected = null;
  let busy = false;
  const queue = []; // capturas o textos por leer

  function load(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
  function save() { localStorage.setItem('domis.orders', JSON.stringify(orders)); }

  // ---------- mapa ----------
  const map = L.map('map', { zoomControl: false }).setView(CENTER, 13);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
  const layer = L.layerGroup().addTo(map);
  let meMarker = null, meCircle = null;

  // Recoger = cuadrado lleno. Entregar = círculo blanco con borde. Mismo color y número = mismo pedido.
  function icon(n, color, entrega, dim) {
    const st = entrega
      ? 'border-color:' + color + ';color:' + color
      : 'background:' + color;
    return L.divIcon({
      className: '', iconSize: [32, 32], iconAnchor: [16, 16],
      html: '<div class="mk ' + (entrega ? 'e' : 'r') + (dim ? ' dim' : '') + '" style="' + st + '">' + n + '</div>',
    });
  }

  function colorOf(o) { return COLORS[orders.indexOf(o) % COLORS.length]; }

  function drawMap(fit) {
    layer.clearLayers();
    const pts = [];
    sorted().forEach((o, i) => {
      const n = i + 1, c = colorOf(o);
      const dim = selected && selected !== o.id;
      const r = o.geoR, e = o.geoE;
      if (r && r.lat && e && e.lat && !dim) {
        L.polyline([[r.lat, r.lng], [e.lat, e.lng]], { color: c, weight: selected === o.id ? 6 : 4, opacity: 0.85 }).addTo(layer);
      }
      if (r && r.lat) { if (!dim) pts.push([r.lat, r.lng]); L.marker([r.lat, r.lng], { icon: icon(n, c, false, dim), zIndexOffset: dim ? 0 : 500 }).on('click', () => select(o.id)).addTo(layer); }
      if (e && e.lat) { if (!dim) pts.push([e.lat, e.lng]); L.marker([e.lat, e.lng], { icon: icon(n, c, true, dim), zIndexOffset: dim ? 0 : 400 }).on('click', () => select(o.id)).addTo(layer); }
    });
    if (fit && pts.length) {
      if (me) pts.push([me.lat, me.lng]);
      map.fitBounds(pts, { padding: [40, 40], maxZoom: 16 });
    }
  }

  // ---------- ubicación en vivo ----------
  function startGPS() {
    if (!navigator.geolocation) return;
    navigator.geolocation.watchPosition(p => {
      const first = !me;
      me = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy };
      const ll = [me.lat, me.lng];
      if (!meMarker) {
        meMarker = L.marker(ll, { icon: L.divIcon({ className: '', iconSize: [18, 18], iconAnchor: [9, 9], html: '<div class="me"></div>' }), zIndexOffset: 1000 }).addTo(map);
        meCircle = L.circle(ll, { radius: me.acc, color: '#1a73e8', weight: 1, fillOpacity: 0.08 }).addTo(map);
      } else { meMarker.setLatLng(ll); meCircle.setLatLng(ll).setRadius(me.acc); }
      if (first) { if (!orders.length) map.setView(ll, 15); updateElevations(); drawMap(false); }
      renderList();
    }, err => {
      setStatus('No tengo tu ubicación (' + err.message + '). Activa el GPS y dale permiso de ubicación a la app.', true);
    }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
  }

  // ---------- lista ----------
  function km(m) { return m == null ? '?' : (m < 1000 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(1).replace('.', ',') + ' km'); }
  function money(v) { return v == null ? '' : '$' + Math.round(v).toLocaleString('es-CO'); }
  function d(a, b) { return (a && b && a.lat && b.lat) ? Geocoder.dist([a.lng, a.lat], [b.lng, b.lat]) * ROAD_FACTOR : null; }
  function precClass(p) { return !p ? 'bad' : (p === 'exacta' || p.startsWith('cuadra')) ? '' : p === 'no encontrada' ? 'bad' : 'warn'; }
  function precText(p) {
    return { 'exacta': 'exacta', 'cuadra': 'en esa cuadra', 'cuadra (por metros)': 'en esa cuadra', 'no encontrada': 'no la encontré' }[p] ||
      (p && p.startsWith('cerca') ? 'aprox., cuadra vecina' : p === 'aproximada' ? 'aproximada' : p);
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  function stopHtml(o, which, c) {
    const a = which === 'R' ? o.recogida : o.entrega;
    const g = which === 'R' ? o.geoR : o.geoE;
    const word = which === 'R' ? 'Recoger' : 'Entregar';
    const shape = '<div class="pin ' + (which === 'E' ? 'e' : 'r') + '" style="--c:' + c + '"></div>';
    if (!a) return '<div class="stop">' + shape + '<div><b>' + word + ':</b> <span class="prec bad">no se leyó, toca ✎ Corregir</span></div></div>';
    const zona = g && g.comuna ? '<span class="zona">' + esc(g.comuna) + '</span> · ' : '';
    const prec = g ? '<span class="prec ' + precClass(g.precision) + '">' + esc(precText(g.precision)) + '</span>' : '<span class="prec">buscando…</span>';
    return '<div class="stop">' + shape + '<div><b>' + word + ':</b> ' + zona +
      '<span class="addr">' + esc(a.ref ? a.ref + ' ' : '') + esc(a.nice) + '</span> ' + prec + '</div></div>';
  }

  function metricsOf(o) {
    const toR = d(me, o.geoR), rToE = d(o.geoR, o.geoE);
    const total = (toR || 0) + (rToE || 0);
    const pay = (o.tarifa || 0) + (o.extra || 0);
    const perKm = total > 300 && pay ? pay / (total / 1000) : null;
    let climb = null;
    if (o.elevR != null && o.elevE != null) {
      climb = Math.max(0, o.elevR - (meElev != null ? meElev : o.elevR)) + Math.max(0, o.elevE - o.elevR);
    }
    return { toR, rToE, pay, perKm, climb };
  }

  function sorted() {
    if (!me) return orders.slice();
    return orders.slice().sort((a, b) => (d(me, a.geoR) || 1e9) - (d(me, b.geoR) || 1e9));
  }

  function gmaps(dest, way) {
    let u = 'https://www.google.com/maps/dir/?api=1&destination=' + dest.lat + ',' + dest.lng;
    if (way) u += '&waypoints=' + way.lat + ',' + way.lng;
    return u;
  }

  function renderList() {
    const list = $('#list');
    if (!orders.length) { list.innerHTML = ''; return; }
    list.innerHTML = sorted().map((o, i) => {
      const c = colorOf(o);
      const m = metricsOf(o);
      const pago = [o.pago === 'Efectivo' ? 'Efectivo' + (o.efectivo ? ' ' + money(o.efectivo) : '') : o.pago, o.extra ? '+' + money(o.extra) + ' extra' : ''].filter(Boolean).join(' · ');
      const met = [];
      if (me && o.geoR && o.geoR.lat) met.push('Hasta recoger <b>' + km(m.toR) + '</b>');
      if (o.geoR && o.geoR.lat && o.geoE && o.geoE.lat) met.push('Viaje <b>' + km(m.rToE) + '</b>');
      if (m.perKm) met.push('<b>' + money(m.perKm) + '</b> por km');
      if (m.climb != null) met.push(m.climb >= HILL_M ? '<span class="hill">⛰️ loma: subes ' + Math.round(m.climb) + ' m</span>' : 'plano');
      const btns = [];
      if (o.geoR && o.geoR.lat) btns.push('<a class="btn sm primary" target="_blank" rel="noopener" href="' + gmaps(o.geoR) + '">🧭 Ir a recoger</a>');
      if (o.geoR && o.geoR.lat && o.geoE && o.geoE.lat) btns.push('<a class="btn sm" target="_blank" rel="noopener" href="' + gmaps(o.geoE, o.geoR) + '">Ruta completa</a>');
      else if (o.geoE && o.geoE.lat) btns.push('<a class="btn sm" target="_blank" rel="noopener" href="' + gmaps(o.geoE) + '">Ir a entregar</a>');
      btns.push('<button class="btn sm" data-edit="' + o.id + '">✎ Corregir</button>');
      btns.push('<button class="btn sm" data-del="' + o.id + '" title="Quitar">✕</button>');
      return '<div class="card' + (selected === o.id ? ' sel' : '') + '" style="--c:' + c + '" data-id="' + o.id + '">' +
        '<div class="head"><div class="fee"><span class="num" style="background:' + c + '">' + (i + 1) + '</span> ' + (o.tarifa ? money(o.tarifa) : 'Pedido') + '</div><div class="pay">' + esc(pago) + '</div></div>' +
        (o.comercio ? '<div class="shop">' + esc(o.comercio) + '</div>' : '') +
        stopHtml(o, 'R', c) + stopHtml(o, 'E', c) +
        (met.length ? '<div class="metrics">' + met.join('<span>·</span>') + '</div>' : '') +
        '<div class="btns">' + btns.join('') + '</div></div>';
    }).join('') + '<p class="small" style="padding:0 14px 14px">Distancias aproximadas por calle. "Por km" cuenta desde donde estás hasta la entrega.</p>';
  }

  function select(id) {
    selected = selected === id ? null : id;
    const o = orders.find(x => x.id === id);
    drawMap(false);
    renderList();
    if (selected && o) {
      const pts = [o.geoR, o.geoE].filter(g => g && g.lat).map(g => [g.lat, g.lng]);
      if (me) pts.push([me.lat, me.lng]);
      if (pts.length) map.fitBounds(pts, { padding: [50, 50], maxZoom: 17 });
      const el = document.querySelector('.card[data-id="' + id + '"]');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else drawMap(true);
  }

  $('#list').addEventListener('click', ev => {
    const t = ev.target;
    if (t.closest('a')) return;
    const edit = t.closest('[data-edit]'), del = t.closest('[data-del]');
    if (edit) return openEdit(edit.getAttribute('data-edit'));
    if (del) { orders = orders.filter(o => o.id !== del.getAttribute('data-del')); if (selected === del.getAttribute('data-del')) selected = null; save(); drawMap(false); renderList(); return; }
    const card = t.closest('.card');
    if (card) select(card.getAttribute('data-id'));
  });

  function setStatus(msg, err, pct) {
    const s = $('#status');
    s.className = 'status' + (err ? ' err' : '');
    s.innerHTML = esc(msg) + (pct != null ? '<div class="progress"><div style="width:' + Math.round(pct * 100) + '%"></div></div>' : '');
  }

  // ---------- ubicar pedidos ----------
  async function geocodeAll() {
    let n = 0;
    const total = orders.reduce((s, o) => s + (o.recogida && !o.geoR ? 1 : 0) + (o.entrega && !o.geoE ? 1 : 0), 0);
    for (const o of orders) {
      if (o.recogida && !o.geoR) {
        const hint = me ? [me.lng, me.lat] : CASA;
        o.geoR = await Geocoder.geocode(o.recogida, o.recogida.texto, hint);
        n++; setStatus('Ubicando direcciones… ' + n + '/' + total, false, n / total); drawMap(false); renderList();
      }
      if (o.entrega && !o.geoE) {
        const hint = o.geoR && o.geoR.lat ? [o.geoR.lng, o.geoR.lat] : (me ? [me.lng, me.lat] : CASA);
        o.geoE = await Geocoder.geocode(o.entrega, o.entrega.texto, hint);
        n++; setStatus('Ubicando direcciones… ' + n + '/' + total, false, n / total); drawMap(false); renderList();
      }
    }
    save();
    await updateElevations();
    const bad = orders.filter(o => !o.entrega || !o.recogida || (o.geoR && !o.geoR.lat) || (o.geoE && !o.geoE.lat)).length;
    setStatus(orders.length + (orders.length === 1 ? ' pedido' : ' pedidos') + (me ? ', el más cercano arriba' : '') + '. Toca uno para verlo solo en el mapa.' +
      (bad ? ' ' + bad + ' con una dirección sin ubicar: toca ✎ Corregir.' : ''), !!bad);
    drawMap(true);
    renderList();
  }

  async function updateElevations() {
    const pts = [];
    const refs = [];
    if (me) { pts.push([me.lat, me.lng]); refs.push(v => { meElev = v; }); }
    orders.forEach(o => {
      if (o.geoR && o.geoR.lat && o.elevR == null) { pts.push([o.geoR.lat, o.geoR.lng]); refs.push(v => { o.elevR = v; }); }
      if (o.geoE && o.geoE.lat && o.elevE == null) { pts.push([o.geoE.lat, o.geoE.lng]); refs.push(v => { o.elevE = v; }); }
    });
    if (!pts.length) return;
    const el = await Geocoder.elevations(pts.slice(0, 90));
    el.forEach((v, i) => refs[i] && refs[i](v));
    save();
    renderList();
  }

  const keyOf = o => [o.recogida && o.recogida.nice, o.entrega && o.entrega.nice, Math.round(o.tarifa || 0)].join('|');

  // Junta pedidos nuevos con los que ya hay, sin repetir. Quita los muy viejos.
  function addOrders(newOrders) {
    const now = Date.now();
    orders = orders.filter(o => !o.t || now - o.t < MAX_AGE_MIN * 60000);
    let added = 0;
    newOrders.forEach(o => {
      const k = keyOf(o);
      const prev = orders.find(x => keyOf(x) === k);
      if (prev) { prev.t = now; return; }
      o.t = now;
      orders.push(o);
      added++;
    });
    return added;
  }

  // ---------- leer capturas (OCR en el celular) ----------
  let worker = null;
  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  async function getWorker() {
    if (worker) return worker;
    if (!window.Tesseract) await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
    worker = await Tesseract.createWorker('spa', 1, {
      logger: m => { if (m.status && m.status !== 'recognizing text') setStatus('Preparando el lector (la primera vez descarga ~2 MB)…'); },
    });
    return worker;
  }

  async function prepImage(blob) {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(2, 1440 / bmp.width) || 1;
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    const ctx = c.getContext('2d');
    ctx.filter = 'grayscale(1) contrast(1.2)';
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    return c;
  }

  // Procesa la cola: varias capturas una tras otra
  async function runQueue() {
    if (busy) return;
    busy = true;
    let done = 0, added = 0, failed = 0;
    const texts = [];
    while (queue.length) {
      const job = queue.shift();
      done++;
      try {
        let text = job.text;
        if (job.blob) {
          const tot = done + queue.length;
          setStatus(tot > 1 ? 'Leyendo captura ' + done + ' de ' + tot + '…' : 'Leyendo la captura…', false, (done - 1) / tot);
          const [w, canvas] = await Promise.all([getWorker(), prepImage(job.blob)]);
          text = (await w.recognize(canvas)).data.text;
        }
        texts.push(text);
        added += addOrders(Parser.parseOrders(text));
      } catch (e) {
        failed++;
      }
    }
    busy = false;
    lastText = texts.join('\n\n-----\n\n');
    localStorage.setItem('domis.lastText', lastText);
    save();
    if (!added && !orders.length) {
      setStatus('No encontré direcciones en ' + (done === 1 ? 'la captura' : 'las capturas') + (failed ? ' (no pude leer ' + failed + ')' : '') + '. Toca ⋯ → "Ver el texto leído", o agrega el pedido a mano.', true);
      return;
    }
    selected = null;
    drawMap(false);
    renderList();
    setStatus((done > 1 ? 'Leí ' + done + ' capturas: ' : '') + added + ' pedidos nuevos.' + (failed ? ' No pude leer ' + failed + '.' : ''));
    geocodeAll();
  }

  function enqueueFiles(files) {
    Array.from(files).forEach(f => queue.push({ blob: f }));
    runQueue();
  }
  function readText(text) { queue.push({ text }); runQueue(); }

  // ---------- entradas ----------
  $('#file').addEventListener('change', e => { if (e.target.files.length) enqueueFiles(e.target.files); e.target.value = ''; });

  $('#paste').addEventListener('click', async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (t && t.trim()) return readText(t);
    } catch (e) { /* sin permiso: abre el cuadro */ }
    $('#textArea').value = '';
    $('#textDlg').showModal();
  });
  $('#textDlg').addEventListener('close', () => { if ($('#textDlg').returnValue === 'ok') readText($('#textArea').value); });

  $('#more').addEventListener('click', () => $('#menu').showModal());
  function clearAll() { orders = []; selected = null; save(); drawMap(false); renderList(); setStatus('Lista vacía. Carga capturas nuevas.'); }
  $('#clear').addEventListener('click', () => { clearAll(); $('#menu').close(); });
  $('#clearTop').addEventListener('click', clearAll);
  $('#showText').addEventListener('click', () => { $('#menu').close(); $('#textArea').value = lastText; $('#textDlg').showModal(); });
  $('#addManual').addEventListener('click', () => { $('#menu').close(); openEdit(null); });
  $('#locate').addEventListener('click', () => { if (me) map.setView([me.lat, me.lng], 16); else startGPS(); });

  $('#handle').addEventListener('click', () => {
    const s = $('#sheet');
    if (s.classList.contains('big')) { s.classList.remove('big'); s.classList.add('small'); }
    else if (s.classList.contains('small')) s.classList.remove('small');
    else s.classList.add('big');
    setTimeout(() => map.invalidateSize(), 250);
  });

  let editing = null;
  function openEdit(id) {
    editing = id;
    const o = orders.find(x => x.id === id);
    const f = $('#editForm');
    f.r.value = o && o.recogida ? o.recogida.texto : '';
    f.e.value = o && o.entrega ? o.entrega.texto : '';
    f.t.value = o && o.tarifa ? Math.round(o.tarifa) : '';
    $('#editTitle').textContent = o ? 'Corregir pedido' : 'Nuevo pedido';
    $('#edit').showModal();
  }
  $('#edit').addEventListener('close', () => {
    if ($('#edit').returnValue !== 'ok') return;
    const f = $('#editForm');
    const mk = s => { s = (s || '').trim(); if (!s) return null; const a = Parser.parseAddress(s) || { nice: s, texto: s, ref: '' }; if (!a.texto) a.texto = s; return a; };
    let o = orders.find(x => x.id === editing);
    if (!o) { o = { id: Date.now().toString(36), t: Date.now() }; orders.push(o); }
    o.recogida = mk(f.r.value); o.entrega = mk(f.e.value);
    o.tarifa = f.t.value ? parseFloat(f.t.value.replace(/\./g, '').replace(',', '.')) : o.tarifa;
    o.geoR = o.geoE = null; o.elevR = o.elevE = null;
    save(); renderList(); geocodeAll();
  });

  // ---------- lo que llega compartido o por enlace ----------
  async function checkShared() {
    const params = new URLSearchParams(location.search);
    if (params.has('text')) { readText(params.get('text')); history.replaceState(null, '', location.pathname); return; }
    if (!params.has('shared') || !('caches' in window)) return;
    history.replaceState(null, '', location.pathname);
    const cache = await caches.open('share-inbox');
    const keys = await cache.keys();
    const imgs = [];
    let txt = null;
    for (const req of keys) {
      const res = await cache.match(req);
      if (/shared-image/.test(req.url)) imgs.push(await res.blob());
      else if (/shared-text/.test(req.url)) txt = await res.text();
      await cache.delete(req);
    }
    if (imgs.length) enqueueFiles(imgs);
    else if (txt) readText(txt);
  }

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  // Pedidos guardados de antes: quitar los viejos
  orders = orders.filter(o => o.t && Date.now() - o.t < MAX_AGE_MIN * 60000);
  save();
  drawMap(true);
  renderList();
  if (orders.length) setStatus(orders.length + ' pedidos de los últimos ' + MAX_AGE_MIN + ' minutos. Carga más capturas para sumarlas.');
  startGPS();
  checkShared();
})();
