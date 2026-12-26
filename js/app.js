/* Mapa Domis: capturas de pedidos -> mapa con recogida, entrega y tu ubicación. */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const COLORS = ['#e8590c', '#1c7ed6', '#2b8a3e', '#ae3ec9', '#e03131', '#0b7285', '#f08c00', '#5f3dc4', '#c2255c', '#364fc7'];
  const CENTER = [6.2442, -75.5812];
  const CASA = [-75.5965, 6.2525]; // La América, por si no hay GPS (lng, lat)
  const ROAD_FACTOR = 1.35; // calle real vs línea recta, aproximado
  const HILL_M = 40; // metros de subida para avisar "loma"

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

  // ---------- filtro por tipo de pago ----------
  const PAGOS = ['Efectivo', 'En línea', 'Datáfono', 'Pospago', 'Otro'];
  let payFilter = new Set(load('domis.payFilter') || []);
  function normPago(p) {
    const s = String(p || '');
    if (/efectivo/i.test(s)) return 'Efectivo';
    if (/l[ií]nea/i.test(s)) return 'En línea';
    if (/dat[aá]fono|terminal/i.test(s)) return 'Datáfono';
    if (/pospago/i.test(s)) return 'Pospago';
    return 'Otro';
  }
  function visible() { return payFilter.size ? orders.filter(o => payFilter.has(normPago(o.pago))) : orders.slice(); }
  function renderFilter() {
    const box = $('#payFilter');
    if (!orders.length) { box.innerHTML = ''; return; }
    const count = k => orders.filter(o => normPago(o.pago) === k).length;
    box.innerHTML = '<span class="small">Pago:</span>' +
      '<button class="chip' + (payFilter.size ? '' : ' on') + '" data-pay="">Todos ' + orders.length + '</button>' +
      PAGOS.filter(k => count(k)).map(k => '<button class="chip' + (payFilter.has(k) ? ' on' : '') + '" data-pay="' + k + '">' + k + ' ' + count(k) + '</button>').join('');
  }
  $('#payFilter').addEventListener('click', ev => {
    const b = ev.target.closest('[data-pay]');
    if (!b) return;
    const k = b.getAttribute('data-pay');
    if (!k) payFilter.clear();
    else if (payFilter.has(k)) payFilter.delete(k); else payFilter.add(k);
    localStorage.setItem('domis.payFilter', JSON.stringify([...payFilter]));
    selected = null;
    drawMap(true);
    renderList();
  });

  function sorted() {
    const list = visible();
    if (!me) return list;
    return list.sort((a, b) => (d(me, a.geoR) || 1e9) - (d(me, b.geoR) || 1e9));
  }

  function gmaps(dest, way) {
    let u = 'https://www.google.com/maps/dir/?api=1&destination=' + dest.lat + ',' + dest.lng;
    if (way) u += '&waypoints=' + way.lat + ',' + way.lng;
    return u;
  }

  function renderList() {
    const list = $('#list');
    renderFilter();
    if (!orders.length) { list.innerHTML = ''; return; }
    if (!visible().length) { list.innerHTML = '<p class="small" style="padding:6px 14px">Ningún pedido con ese tipo de pago. Toca "Todos".</p>'; return; }
    const manyCaps = orders.some(o => o.cap > 1);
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
      btns.push('<button class="btn sm mu" data-mu="' + o.id + '">📲 Tomar en Mensajeros</button>');
      btns.push('<button class="btn sm" data-edit="' + o.id + '">✎ Corregir</button>');
      btns.push('<button class="btn sm" data-del="' + o.id + '" title="Quitar">✕</button>');
      return '<div class="card' + (selected === o.id ? ' sel' : '') + '" style="--c:' + c + '" data-id="' + o.id + '">' +
        '<div class="head"><div class="fee"><span class="num" style="background:' + c + '">' + (i + 1) + '</span> ' + (o.tarifa ? money(o.tarifa) : 'Pedido') + '</div><div class="pay">' + esc(pago) + '</div></div>' +
        (o.comercio ? '<div class="shop">' + esc(o.comercio) + '</div>' : '') +
        stopHtml(o, 'R', c) + stopHtml(o, 'E', c) +
        (o.pos ? '<div class="where">En Mensajeros: ' + (manyCaps ? 'captura ' + o.cap + ', ' : '') + 'pedido ' + o.pos + ' de arriba abajo' +
          (o.tarifa ? ' · <b>' + esc(moneyExact(o.tarifa)) + '</b>' : '') + '</div>' : '') +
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
    const mu = t.closest('[data-mu]');
    if (mu) {
      const o = orders.find(x => x.id === mu.getAttribute('data-mu'));
      const r = o && o.recogida ? (o.recogida.orig || o.recogida.nice) : '';
      const txt = [r, o && o.tarifa ? moneyExact(o.tarifa) : ''].filter(Boolean).join('  ');
      const go = () => { setStatus('Copié "' + txt + '". En Mensajeros busca el pedido ' + (o.pos || '') + ' con esa tarifa.'); setTimeout(openMU, 400); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(go, go); else go();
      return;
    }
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

  // Quita pedidos repetidos (la misma captura dos veces, o capturas que se montan)
  function dedupe(list) {
    const seen = new Set();
    const full = list.filter(o => o.recogida && o.entrega);
    const half = o => (o.recogida && o.recogida.nice) + '|' + Math.round(o.tarifa || 0);
    return list.filter(o => {
      const k = keyOf(o);
      if (seen.has(k)) return false;
      // Tarjeta cortada al final de una captura que sale completa en otra
      if (!o.entrega && full.some(f => f !== o && half(f) === half(o))) return false;
      seen.add(k); return true;
    });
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

  // ---------- lectura con IA (opcional, con la clave del usuario guardada solo en este celular) ----------
  const AI_PROMPT = 'Esta es una captura de la app de domicilios Mensajeros Urbanos (Medellín, Colombia). ' +
    'Cada tarjeta es un pedido: la PRIMERA dirección es la RECOGIDA y la SEGUNDA es la ENTREGA. ' +
    'Devuelve SOLO un JSON: una lista con un objeto por tarjeta, en el orden de la pantalla, con estas claves: ' +
    '"recogida" y "entrega" (la dirección tal como aparece, sin el municipio del final), "municipio_recogida" y "municipio_entrega" ' +
    '(ej. medellin, envigado; null si no aparece), "tarifa" (número, el valor a la derecha de la primera dirección), ' +
    '"pago" ("Efectivo", "En línea", "Datáfono" u otro texto), "efectivo" (número o null), "extra" (número de Ganancia Extra o null), ' +
    '"comercio" (texto después de "Domicilio - " o null). Los montos usan punto de miles y coma decimal: "$ 8.671,81" es 8671.81. ' +
    'Si una tarjeta está cortada y no se ve la entrega, pon "entrega": null. No inventes datos.';

  function aiConfig() { return load('domis.ai') || null; }

  // Modelos de Gemini que leen imágenes, según la página de precios de Google (revisada el 26 dic 2026).
  // free: true = tiene nivel gratuito. false = solo de pago.
  const GEMINI_MODELS = {
    'gemini-3.5-flash-lite': { free: true, note: 'rápido y liviano, recomendado' },
    'gemini-3.1-flash-lite': { free: true, note: 'liviano' },
    'gemini-3-flash-preview': { free: true, note: 'más preciso, en prueba' },
    'gemini-3.6-flash': { free: true, note: 'más preciso' },
    'gemini-3.8-flash': { free: true, note: 'más preciso' },
    'gemini-helium': { free: true, note: '' },
    'gemini-4-hydrogen': { free: true, note: '' },
    'gemini-2.5-flash-lite': { free: true, note: 'viejo, puede no estar disponible' },
    'gemini-3.1-pro-preview': { free: false, note: 'USD 2 por millón de tokens de entrada' },
    'gemini-4-neon': { free: false, note: 'USD 3 por millón de tokens de entrada' },
    'gemini-4-carbon': { free: false, note: 'USD 4 por millón de tokens de entrada' },
  };
  let listedModels = null;
  const FREE_DEFAULTS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash-lite'];
  function modelInfo(id) {
    const k = GEMINI_MODELS[id];
    if (k) return k;
    return { free: null, note: /pro|neon|carbon|ultra/i.test(id) ? 'probablemente de pago' : 'no sé si es gratis' };
  }
  function modelLabel(id) {
    const i = modelInfo(id);
    return (i.free === true ? '✅ Gratis · ' : i.free === false ? '💲 De pago · ' : '❓ Sin confirmar · ') + id + (i.note ? ' (' + i.note + ')' : '');
  }
  function fillModels(ids, selectedId) {
    const sel = $('#aiModel');
    const list = ids.slice().sort((a, b) => {
      const fa = modelInfo(a).free, fb = modelInfo(b).free;
      const rank = f => (f === true ? 0 : f === null ? 1 : 2);
      const pref = id => (FREE_DEFAULTS.indexOf(id) < 0 ? 99 : FREE_DEFAULTS.indexOf(id));
      return rank(fa) - rank(fb) || pref(a) - pref(b) || a.localeCompare(b);
    });
    sel.innerHTML = list.map(id => '<option value="' + esc(id) + '">' + esc(modelLabel(id)) + '</option>').join('');
    sel.value = list.indexOf(selectedId) >= 0 ? selectedId : FREE_DEFAULTS[0];
  }
  async function listKeyModels(key) {
    const out = [];
    let token = '';
    for (let page = 0; page < 5; page++) {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200' + (token ? '&pageToken=' + encodeURIComponent(token) : ''), { headers: { 'x-goog-api-key': key } });
      const j = await r.json();
      if (!r.ok) throw new Error((j.error && j.error.message) || ('Gemini ' + r.status));
      (j.models || []).forEach(m => {
        const id = String(m.name || '').replace(/^models\//, '');
        const gen = (m.supportedGenerationMethods || []).indexOf('generateContent') >= 0;
        // Solo modelos de texto que entienden imágenes (sin voz, video, embeddings ni generación de imágenes)
        if (gen && /^gemini-/.test(id) && !/(tts|audio|live|embedding|image|veo|omni|robotics|computer-use|thinking-exp)/i.test(id)) out.push(id);
      });
      token = j.nextPageToken;
      if (!token) break;
    }
    return out;
  }

  async function imageToBase64(blob) {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, 900 / bmp.width);
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85).split(',')[1];
  }

  function jsonFrom(text) {
    const m = String(text || '').match(/\[[\s\S]*\]/);
    return m ? JSON.parse(m[0]) : [];
  }

  async function readWithAI(blob, cfg) {
    const b64 = await imageToBase64(blob);
    let text;
    if (cfg.provider === 'claude') {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': cfg.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
        body: JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 1500, messages: [{ role: 'user', content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64 } }, { type: 'text', text: AI_PROMPT }] }] }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error((j.error && j.error.message) || ('Claude ' + r.status));
      text = (j.content || []).map(c => c.text || '').join('');
    } else {
      // Google retira modelos viejos: prueba del más nuevo al más viejo
      const models = [cfg.model].concat(FREE_DEFAULTS).filter((m, i, a) => m && a.indexOf(m) === i);
      let j = null, lastErr = null;
      for (const model of models) {
        const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.key },
          body: JSON.stringify({ contents: [{ parts: [{ inline_data: { mime_type: 'image/jpeg', data: b64 } }, { text: AI_PROMPT }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0 } }),
        });
        const body = await r.json();
        if (r.ok) { j = body; break; }
        lastErr = (body.error && body.error.message) || ('Gemini ' + r.status);
        // Solo sigue con otro modelo si el problema es el modelo (no la clave ni el cupo)
        if (!(r.status === 404 || /no longer available|not found|not supported|deprecated/i.test(lastErr))) break;
      }
      if (!j) throw new Error(lastErr);
      text = (((j.candidates || [])[0] || {}).content || { parts: [] }).parts.map(p => p.text || '').join('');
    }
    const items = jsonFrom(text);
    const mk = (addr, city) => {
      if (!addr) return null;
      const line = addr + (city ? ' - ' + city : '');
      const a = Parser.parseAddress(line) || { nice: addr, texto: line, ref: '' };
      a.ciudad = city ? String(city).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/^ant[_\s-]*/, '') : null;
      return a;
    };
    const num = v => (v == null || v === '' ? null : (typeof v === 'number' ? v : parseFloat(String(v).replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.'))));
    return { text: JSON.stringify(items, null, 1), orders: items.map((it, i) => ({
      id: Date.now().toString(36) + '-ai' + i,
      recogida: mk(it.recogida, it.municipio_recogida), entrega: mk(it.entrega, it.municipio_entrega), otras: [],
      tarifa: num(it.tarifa), pago: it.pago || null, efectivo: num(it.efectivo), extra: num(it.extra), comercio: it.comercio || null,
    })).filter(o => o.recogida || o.entrega) };
  }

  // Recuerda en qué captura y en qué puesto salió cada pedido, para encontrarlo en Mensajeros
  function tag(list, cap) { list.forEach((o, i) => { o.cap = cap; o.pos = i + 1; }); return list; }

  // Abre la app de Mensajeros Urbanos (conductor). Si el navegador no la abre directo, va a su página de Play Store, que tiene el botón Abrir.
  const MU_PKG = 'co.mensajerosurbanos.app.mensajero';
  function openMU() {
    const store = 'https://play.google.com/store/apps/details?id=' + MU_PKG;
    location.href = 'intent://#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;package=' + MU_PKG +
      ';S.browser_fallback_url=' + encodeURIComponent(store) + ';end';
  }
  function moneyExact(v) { return v == null ? '' : '$ ' + Number(v).toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

  // Procesa la cola: todas las capturas de una tanda forman la lista nueva (reemplaza la anterior)
  async function runQueue() {
    if (busy) return;
    busy = true;
    let done = 0, failed = 0, viaAI = 0;
    const texts = [], found = [];
    const cfg = aiConfig();
    let aiError = null;
    while (queue.length) {
      const job = queue.shift();
      done++;
      const tot = done + queue.length;
      try {
        if (job.blob && cfg && cfg.key && !aiError) {
          setStatus(tot > 1 ? 'Leyendo con IA la captura ' + done + ' de ' + tot + '…' : 'Leyendo la captura con IA…', false, (done - 1) / tot);
          try {
            const r = await readWithAI(job.blob, cfg);
            texts.push(r.text); found.push(...tag(r.orders, done)); viaAI++;
            continue;
          } catch (e) { aiError = e.message || String(e); }
        }
        let text = job.text;
        if (job.blob) {
          setStatus(tot > 1 ? 'Leyendo captura ' + done + ' de ' + tot + '…' : 'Leyendo la captura…', false, (done - 1) / tot);
          const [w, canvas] = await Promise.all([getWorker(), prepImage(job.blob)]);
          text = (await w.recognize(canvas)).data.text;
        }
        texts.push(text);
        found.push(...tag(Parser.parseOrders(text), done));
      } catch (e) {
        failed++;
      }
    }
    busy = false;
    lastText = texts.join('\n\n-----\n\n');
    localStorage.setItem('domis.lastText', lastText);
    orders = dedupe(found);
    selected = null;
    save();
    drawMap(false);
    renderList();
    const aiMsg = aiError ? ' La IA falló (' + aiError + ') y usé el lector normal.' : '';
    if (!orders.length) {
      setStatus('No encontré pedidos en ' + (done === 1 ? 'esta captura' : 'estas capturas') + (failed ? ' (no pude leer ' + failed + ')' : '') + '.' + aiMsg + ' Toca ⋯ → "Ver el texto leído", o agrega el pedido a mano.', true);
      return;
    }
    setStatus('Leí ' + orders.length + ' pedidos' + (done > 1 ? ' de ' + done + ' capturas' : '') + (viaAI ? ' con IA' : '') + '.' + (failed ? ' No pude leer ' + failed + '.' : '') + aiMsg);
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

  // ---------- ajustes de IA ----------
  $('#aiBtn').addEventListener('click', () => {
    $('#menu').close();
    const cfg = aiConfig() || {};
    const f = $('#aiForm');
    $('#aiForm [name=provider]').value = cfg.provider || 'gemini';
    $('#aiForm [name=key]').value = cfg.key || '';
    fillModels(cfg.models && cfg.models.length ? cfg.models : Object.keys(GEMINI_MODELS), cfg.model || FREE_DEFAULTS[0]);
    $('#geminiModelBox').style.display = $('#aiForm [name=provider]').value === 'gemini' ? '' : 'none';
    $('#ai').showModal();
  });
  $('#ai').addEventListener('close', () => {
    const v = $('#ai').returnValue;
    const f = $('#aiForm');
    if (v === 'off') { localStorage.removeItem('domis.ai'); setStatus('Lectura con IA apagada. Uso el lector normal.'); }
    else if (v === 'ok' && $('#aiForm [name=key]').value.trim()) {
      const prev = aiConfig() || {};
      let model = $('#aiForm [name=provider]').value === 'gemini' ? $('#aiForm [name=model]').value : null;
      const info = model ? modelInfo(model) : null;
      if (info && info.free !== true) {
        const ok = window.confirm((info.free === false ? model + ' es DE PAGO' : 'No sé si ' + model + ' es gratis') +
          '. Solo funciona si tu proyecto de Google tiene facturación activa, y cada captura se cobra a tu tarjeta. ¿Usarlo de todas formas?');
        if (!ok) model = FREE_DEFAULTS[0];
      }
      localStorage.setItem('domis.ai', JSON.stringify({ provider: $('#aiForm [name=provider]').value, key: $('#aiForm [name=key]').value.trim(), model, models: listedModels || prev.models }));
      setStatus('Listo: las próximas capturas se leen con ' + ($('#aiForm [name=provider]').value === 'claude' ? 'Claude Haiku' : model) +
        (info && info.free === true ? ' (gratis)' : $('#aiForm [name=provider]').value === 'claude' ? ' (de pago)' : '') + '. La clave queda solo en este celular.');
    }
    updateAiLabel();
  });
  $('#aiForm [name=provider]').addEventListener('change', e => { $('#geminiModelBox').style.display = e.target.value === 'gemini' ? '' : 'none'; });
  $('#aiListModels').addEventListener('click', async () => {
    const f = $('#aiForm');
    const key = $('#aiForm [name=key]').value.trim();
    const note = $('#aiModelNote');
    if (!key) { note.textContent = 'Primero pega tu clave.'; return; }
    note.textContent = 'Buscando los modelos de tu clave…';
    try {
      const ids = await listKeyModels(key);
      if (!ids.length) throw new Error('no llegó ningún modelo');
      listedModels = ids;
      fillModels(ids, $('#aiForm [name=model]').value);
      const nFree = ids.filter(id => modelInfo(id).free === true).length;
      note.textContent = 'Tu clave puede usar ' + ids.length + ' modelos que leen imágenes; ' + nFree + ' son gratis (✅). Los 💲 cobran y los ❓ no están en la lista de precios que revisé.';
    } catch (e) {
      note.textContent = 'No pude ver los modelos: ' + (e.message || e);
    }
  });
  function updateAiLabel() { const c = aiConfig(); $('#aiBtn').textContent = '🤖 Leer con IA: ' + (c && c.key ? (c.provider === 'claude' ? 'Claude Haiku' : (c.model || FREE_DEFAULTS[0])) : 'apagado'); }
  updateAiLabel();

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

  drawMap(true);
  renderList();
  if (orders.length) setStatus(orders.length + ' pedidos de tu última captura. Al cargar capturas nuevas, la lista se reemplaza.');
  startGPS();
  checkShared();
})();
