/* Mapa Domis: captura de pedidos -> mapa con recogida, entrega y tu ubicación. */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const COLORS = ['#e8590c', '#1c7ed6', '#2b8a3e', '#ae3ec9', '#e03131', '#0b7285', '#f08c00', '#5f3dc4', '#c2255c', '#364fc7'];
  const CENTER = [6.2442, -75.5812];
  const ROAD_FACTOR = 1.35; // calle real vs línea recta, aproximado
  const HILL_M = 40; // metros de subida para avisar "loma"

  let orders = load('domis.orders') || [];
  let lastText = localStorage.getItem('domis.lastText') || '';
  let me = null; // {lat,lng,acc}
  let meElev = null;
  let selected = null;

  function load(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
  function save() { localStorage.setItem('domis.orders', JSON.stringify(orders)); }

  // ---------- mapa ----------
  const map = L.map('map', { zoomControl: false }).setView(CENTER, 13);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; OpenStreetMap',
  }).addTo(map);
  const layer = L.layerGroup().addTo(map);
  let meMarker = null, meCircle = null;

  function icon(txt, color, entrega) {
    return L.divIcon({
      className: '', iconSize: [30, 30], iconAnchor: [15, 15],
      html: '<div class="mk' + (entrega ? ' e' : '') + '" style="' + (entrega ? 'border-color:' + color + ';color:' + color : 'background:' + color) + '">' + txt + '</div>',
    });
  }

  function drawMap(fit) {
    layer.clearLayers();
    const pts = [];
    orders.forEach((o, i) => {
      const c = COLORS[i % COLORS.length];
      const r = o.geoR, e = o.geoE;
      if (r && r.lat) { pts.push([r.lat, r.lng]); L.marker([r.lat, r.lng], { icon: icon((i + 1) + 'R', c) }).on('click', () => select(o.id)).addTo(layer); }
      if (e && e.lat) { pts.push([e.lat, e.lng]); L.marker([e.lat, e.lng], { icon: icon((i + 1) + 'E', c, true) }).on('click', () => select(o.id)).addTo(layer); }
      if (r && r.lat && e && e.lat) {
        L.polyline([[r.lat, r.lng], [e.lat, e.lng]], { color: c, weight: selected === o.id ? 5 : 3, opacity: selected && selected !== o.id ? 0.35 : 0.9, dashArray: '6 6' }).addTo(layer);
      }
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
      if (first) { if (!orders.length) map.setView(ll, 15); updateElevations(); }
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
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  function stopHtml(o, which, c) {
    const a = which === 'R' ? o.recogida : o.entrega;
    const g = which === 'R' ? o.geoR : o.geoE;
    if (!a) return '';
    const zona = g && g.comuna ? '<span class="zona">' + esc(g.comuna) + '</span> · ' : '';
    const prec = g ? '<span class="prec ' + precClass(g.precision) + '">' + esc(g.precision) + '</span>' : '<span class="prec">buscando…</span>';
    return '<div class="stop"><div class="pin ' + (which === 'E' ? 'e' : '') + '" style="--c:' + c + '">' + which + '</div><div>' + zona +
      '<span class="addr">' + esc(a.ref ? a.ref + ' ' : '') + esc(a.nice) + '</span>' + prec + '</div></div>';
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
    list.innerHTML = sorted().map(o => {
      const i = orders.indexOf(o);
      const c = COLORS[i % COLORS.length];
      const m = metricsOf(o);
      const pago = [o.pago === 'Efectivo' ? 'Efectivo ' + money(o.efectivo) : o.pago, o.extra ? '+' + money(o.extra) + ' extra' : ''].filter(Boolean).join(' · ');
      const met = [];
      if (me && o.geoR && o.geoR.lat) met.push('Tú→R <b>' + km(m.toR) + '</b>');
      if (o.geoR && o.geoR.lat && o.geoE && o.geoE.lat) met.push('R→E <b>' + km(m.rToE) + '</b>');
      if (m.perKm) met.push('<b>' + money(m.perKm) + '</b>/km');
      if (m.climb != null) met.push(m.climb >= HILL_M ? '<span class="hill">⛰️ subes ' + Math.round(m.climb) + ' m</span>' : 'plano (+' + Math.round(m.climb) + ' m)');
      const btns = [];
      if (o.geoR && o.geoR.lat) btns.push('<a class="btn sm primary" target="_blank" rel="noopener" href="' + gmaps(o.geoR) + '">🧭 Ir a recoger</a>');
      if (o.geoR && o.geoR.lat && o.geoE && o.geoE.lat) btns.push('<a class="btn sm" target="_blank" rel="noopener" href="' + gmaps(o.geoE, o.geoR) + '">Ruta R→E</a>');
      else if (o.geoE && o.geoE.lat) btns.push('<a class="btn sm" target="_blank" rel="noopener" href="' + gmaps(o.geoE) + '">Ir a entregar</a>');
      btns.push('<button class="btn sm" data-edit="' + o.id + '">✎ Corregir</button>');
      btns.push('<button class="btn sm" data-del="' + o.id + '">✕</button>');
      return '<div class="card' + (selected === o.id ? ' sel' : '') + '" style="--c:' + c + '" data-id="' + o.id + '">' +
        '<div class="head"><div class="fee">' + (i + 1) + '. ' + (o.tarifa ? money(o.tarifa) : 'Pedido') + '</div><div class="pay">' + esc(pago) + '</div></div>' +
        (o.comercio ? '<div class="shop">' + esc(o.comercio) + '</div>' : '') +
        stopHtml(o, 'R', c) + stopHtml(o, 'E', c) +
        (met.length ? '<div class="metrics">' + met.join('<span>·</span>') + '</div>' : '') +
        '<div class="btns">' + btns.join('') + '</div></div>';
    }).join('') + '<p class="small" style="padding:0 14px 14px">Distancias aproximadas por calle. ⛰️ = subida total desde donde estás hasta la entrega.</p>';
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
    }
  }

  $('#list').addEventListener('click', ev => {
    const t = ev.target;
    if (t.closest('a')) return;
    const edit = t.closest('[data-edit]'), del = t.closest('[data-del]');
    if (edit) return openEdit(edit.getAttribute('data-edit'));
    if (del) { orders = orders.filter(o => o.id !== del.getAttribute('data-del')); save(); drawMap(false); renderList(); return; }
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
    const total = orders.reduce((s, o) => s + (o.recogida ? 1 : 0) + (o.entrega ? 1 : 0), 0);
    for (const o of orders) {
      if (o.recogida && !o.geoR) { o.geoR = await Geocoder.geocode(o.recogida, o.recogida.texto); n++; setStatus('Ubicando direcciones… ' + n + '/' + total, false, n / total); drawMap(false); renderList(); }
      else if (o.recogida) n++;
      if (o.entrega && !o.geoE) { o.geoE = await Geocoder.geocode(o.entrega, o.entrega.texto); n++; setStatus('Ubicando direcciones… ' + n + '/' + total, false, n / total); drawMap(false); renderList(); }
      else if (o.entrega) n++;
    }
    save();
    await updateElevations();
    const bad = orders.filter(o => (o.geoR && !o.geoR.lat) || (o.geoE && !o.geoE.lat)).length;
    setStatus(orders.length + (orders.length === 1 ? ' pedido' : ' pedidos') + (me ? ', ordenados por cercanía a ti' : '') + '.' +
      (bad ? ' ' + bad + ' con alguna dirección sin ubicar: toca ✎ Corregir.' : ' Toca uno para verlo en el mapa.'), !!bad);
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

  function setOrders(newOrders, text) {
    if (text != null) { lastText = text; localStorage.setItem('domis.lastText', text); }
    if (!newOrders.length) {
      setStatus('No encontré direcciones en eso. Toca ⋯ → "Ver el texto leído" para revisar, o agrega el pedido a mano.', true);
      return;
    }
    orders = newOrders;
    selected = null;
    save();
    drawMap(false);
    renderList();
    geocodeAll();
  }

  // ---------- leer captura (OCR en el celular) ----------
  let worker = null;
  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  async function getWorker() {
    if (worker) return worker;
    if (!window.Tesseract) await loadScript('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
    worker = await Tesseract.createWorker('spa', 1, {
      logger: m => { if (m.status === 'recognizing text') setStatus('Leyendo la captura…', false, m.progress); else if (m.status) setStatus('Preparando el lector (la primera vez descarga ~2 MB)…'); },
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

  async function readImage(blob) {
    try {
      setStatus('Abriendo la captura…', false, 0);
      const [w, canvas] = await Promise.all([getWorker(), prepImage(blob)]);
      const { data } = await w.recognize(canvas);
      setOrders(Parser.parseOrders(data.text), data.text);
    } catch (e) {
      setStatus('No pude leer la captura: ' + (e && e.message ? e.message : e) + '. Revisa tu conexión e inténtalo otra vez.', true);
    }
  }

  function readText(text) { setOrders(Parser.parseOrders(text), text); }

  // ---------- entradas ----------
  $('#file').addEventListener('change', e => { const f = e.target.files[0]; if (f) readImage(f); e.target.value = ''; });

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
  $('#clear').addEventListener('click', () => { orders = []; save(); drawMap(false); renderList(); setStatus('Lista vacía.'); $('#menu').close(); });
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
    if (!o) { o = { id: Date.now().toString(36) }; orders.push(o); }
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
    const img = await cache.match('shared-image');
    const txt = await cache.match('shared-text');
    if (img) { await cache.delete('shared-image'); readImage(await img.blob()); }
    else if (txt) { await cache.delete('shared-text'); readText(await txt.text()); }
  }

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  drawMap(true);
  renderList();
  if (orders.length) setStatus(orders.length + ' pedidos de la última captura. Comparte una nueva para actualizar.');
  startGPS();
  checkShared();
})();
