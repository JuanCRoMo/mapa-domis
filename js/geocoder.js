// Ubica direcciones de Medellín con el mapa oficial de direcciones de la Alcaldía
// (MapGIS, capa VC_Direccion: placas domiciliarias y ejes de vía por cuadra).
// Si no la encuentra ahí (otro municipio o sitio por nombre), prueba OpenStreetMap.
(function (root) {
  'use strict';

  const BASE = 'https://www.medellin.gov.co/servidormapas/rest/services/mapas_nacionales/VC_Direccion/MapServer/';
  const COMUNAS = {
    '01': 'Popular', '02': 'Santa Cruz', '03': 'Manrique', '04': 'Aranjuez', '05': 'Castilla',
    '06': 'Doce de Octubre', '07': 'Robledo', '08': 'Villa Hermosa', '09': 'Buenos Aires',
    '10': 'La Candelaria (Centro)', '11': 'Laureles - Estadio', '12': 'La América', '13': 'San Javier',
    '14': 'El Poblado', '15': 'Guayabal', '16': 'Belén', '50': 'Palmitas', '60': 'San Cristóbal',
    '70': 'Altavista', '80': 'San Antonio de Prado', '90': 'Santa Elena',
  };

  let useJsonp = false;
  let jsonpN = 0;
  const fetchFn = (typeof fetch !== 'undefined') ? fetch.bind(root) : null;

  function qs(params) {
    return Object.keys(params).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(params[k])).join('&');
  }

  function jsonp(url, timeoutMs) {
    return new Promise((resolve, reject) => {
      const cb = '__mgis' + (++jsonpN) + '_' + Date.now();
      const s = document.createElement('script');
      const t = setTimeout(() => { cleanup(); reject(new Error('timeout')); }, timeoutMs || 12000);
      function cleanup() { clearTimeout(t); delete root[cb]; s.remove(); }
      root[cb] = (data) => { cleanup(); resolve(data); };
      s.onerror = () => { cleanup(); reject(new Error('jsonp error')); };
      s.src = url + '&callback=' + cb;
      document.head.appendChild(s);
    });
  }

  async function arcgis(layer, params) {
    const url = BASE + layer + '/query?' + qs(Object.assign({ f: 'json', outSR: 4326 }, params));
    if (Geocoder._mock) return Geocoder._mock(layer, params);
    if (!useJsonp && fetchFn) {
      try {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const t = ctrl ? setTimeout(() => ctrl.abort(), 12000) : null;
        const r = await fetchFn(url, ctrl ? { signal: ctrl.signal } : {});
        if (t) clearTimeout(t);
        const j = await r.json();
        if (j.error) throw new Error(j.error.message || 'arcgis');
        return j;
      } catch (e) {
        if (typeof document === 'undefined') throw e;
        useJsonp = true; // el servidor no deja leer por CORS: usar JSONP
      }
    }
    const j = await jsonp(url);
    if (j && j.error) throw new Error(j.error.message || 'arcgis');
    return j;
  }

  const esc = s => String(s).replace(/'/g, "''");

  // ---- utilidades de geometría (metros aproximados, sirve para Medellín) ----
  const R = 6371000;
  function dist(a, b) { // a,b = [lng, lat]
    const x = (b[0] - a[0]) * Math.PI / 180 * Math.cos((a[1] + b[1]) / 2 * Math.PI / 180);
    const y = (b[1] - a[1]) * Math.PI / 180;
    return Math.sqrt(x * x + y * y) * R;
  }
  function pathLen(p) { let l = 0; for (let i = 1; i < p.length; i++) l += dist(p[i - 1], p[i]); return l; }
  function along(p, m) {
    let acc = 0;
    for (let i = 1; i < p.length; i++) {
      const d = dist(p[i - 1], p[i]);
      if (acc + d >= m && d > 0) {
        const f = (m - acc) / d;
        return [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * f, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * f];
      }
      acc += d;
    }
    return p[p.length - 1];
  }

  // "CL 14 SUR " -> "14SUR"; "56FE" -> "56FE"
  function normGen(g) {
    return String(g || '').toUpperCase().replace(/^(CL|CR|TV|DG|CQ|KR|AV)\s+/, '').replace(/\s+/g, '');
  }
  function genKey(g) {
    const m = normGen(g).match(/^(\d+)([A-Z]*?)(SUR)?$/);
    if (!m) return null;
    let v = parseInt(m[1], 10);
    const L = m[2] || '';
    if (L) v += (L.charCodeAt(0) - 64) / 30 + (L.length > 1 ? (L.charCodeAt(1) - 64) / 900 : 0);
    return { v, sur: !!m[3] };
  }

  const segCache = {};
  async function segments(label) {
    if (segCache[label]) return segCache[label];
    const j = await arcgis(2, { where: "label='" + esc(label) + "'", outFields: 'via_generadora,comuna,nombre_comun', returnGeometry: true });
    const segs = (j.features || []).filter(f => f.geometry && f.geometry.paths && f.geometry.paths.length).map(f => ({
      gen: normGen(f.attributes.via_generadora),
      key: genKey(f.attributes.via_generadora),
      comuna: f.attributes.comuna,
      nombre: (f.attributes.nombre_comun || '').trim(),
      path: [].concat.apply([], f.geometry.paths),
    }));
    segCache[label] = segs;
    return segs;
  }

  const ends = s => [s.path[0], s.path[s.path.length - 1]];
  function segDist(s, t) {
    let m = Infinity;
    for (const p of ends(s)) for (const q of ends(t)) m = Math.min(m, dist(p, q));
    return m;
  }
  function center(list) {
    let x = 0, y = 0, n = 0;
    list.forEach(s => ends(s).forEach(p => { x += p[0]; y += p[1]; n++; }));
    return [x / n, y / n];
  }

  // Una misma etiqueta (ej. "CR 81") puede existir en varias partes de la ciudad.
  // Agrupa los tramos que están juntos y elige el grupo que de verdad es esa cuadra.
  function pickCluster(segs, cands, tk, hint) {
    const groups = [];
    cands.forEach(c => {
      const g = groups.find(gr => gr.some(o => segDist(o, c) < 120));
      if (g) g.push(c); else groups.push([c]);
    });
    let best = null, bestScore = -Infinity;
    groups.forEach(g => {
      const ctr = center(g);
      // Cuántas cuadras vecinas (número parecido) hay cerca: confirma que es la calle correcta
      const neigh = segs.filter(s => s.key && s.key.sur === tk.sur && Math.abs(s.key.v - tk.v) <= 3 && g.indexOf(s) < 0 &&
        Math.min(dist(ctr, s.path[0]), dist(ctr, s.path[s.path.length - 1])) < 450).length;
      let score = neigh;
      if (hint) score -= dist(ctr, hint) / 1500; // a igualdad, la más cercana al otro punto
      if (score > bestScore) { bestScore = score; best = g; }
    });
    return best;
  }

  // Tramo principal de la cuadra: el más largo y los que siguen en línea (no los de la calzada paralela)
  function mainPath(group) {
    const sorted = group.slice().sort((x, y) => pathLen(y.path) - pathLen(x.path));
    let path = sorted[0].path.slice();
    const rest = sorted.slice(1);
    let added = true;
    while (added) {
      added = false;
      for (let i = 0; i < rest.length; i++) {
        const p = rest[i].path, a0 = path[0], a1 = path[path.length - 1];
        const b0 = p[0], b1 = p[p.length - 1];
        if (dist(a1, b0) < 4) path = path.concat(p.slice(1));
        else if (dist(a1, b1) < 4) path = path.concat(p.slice(0, -1).reverse());
        else if (dist(a0, b1) < 4) path = p.slice(0, -1).concat(path);
        else if (dist(a0, b0) < 4) path = p.slice(1).reverse().concat(path);
        else continue;
        rest.splice(i, 1); added = true; break;
      }
    }
    return path;
  }

  function placeOnBlock(segs, group, metros) {
    const tk = group[0].key;
    const path = mainPath(group);
    const ctr = center(group);
    const near = segs.filter(s => s.key && s.key.sur === tk.sur && group.indexOf(s) < 0 &&
      Math.min(dist(ctr, s.path[0]), dist(ctr, s.path[s.path.length - 1])) < 400);
    const lower = near.filter(s => s.key.v < tk.v), higher = near.filter(s => s.key.v > tk.v);
    const minTo = (pt, list) => Math.min.apply(null, list.map(s => Math.min(dist(pt, s.path[0]), dist(pt, s.path[s.path.length - 1]))).concat([Infinity]));
    const e0 = path[0], e1 = path[path.length - 1];
    // La esquina de la cuadra es el extremo que toca la cuadra anterior (número menor)
    let startAt0 = true;
    if (lower.length) startAt0 = minTo(e0, lower) <= minTo(e1, lower);
    else if (higher.length) startAt0 = minTo(e0, higher) >= minTo(e1, higher);
    const p = startAt0 ? path : path.slice().reverse();
    const len = pathLen(p);
    if (metros == null) return { pt: along(p, len / 2), len };
    return { pt: along(p, Math.min(Math.max(metros, 0), Math.max(len - 2, 0))), len };
  }

  async function geocodeMedellin(a, hint) {
    if (!a || !a.gen) return null;
    let r = await geocodeMedellinGen(a, a.gen + (a.genSur ? 'SUR' : ''), hint);
    if (!r && a.genSur) {
      r = await geocodeMedellinGen(a, a.gen, hint);
      if (r) r.precision = 'cerca (sin el Sur)';
    }
    return r;
  }

  async function geocodeMedellinGen(a, genTarget, hint) {
    // 1) Placa exacta (ej. CL 34 43-66)
    if (a.metros != null) {
      try {
        const placas = [genTarget.replace(/SUR$/, ' SUR') + '-' + a.metros, a.gen + '-' + a.metros];
        const j = await arcgis(0, {
          where: "via='" + esc(a.label) + "' AND placa IN ('" + placas.map(esc).join("','") + "')",
          outFields: 'direccion,cbml', returnGeometry: true,
        });
        const fs = (j.features || []).filter(x => x.geometry);
        if (hint) fs.sort((x, y) => dist([x.geometry.x, x.geometry.y], hint) - dist([y.geometry.x, y.geometry.y], hint));
        const f = fs[0];
        if (f && f.geometry) {
          return {
            lat: f.geometry.y, lng: f.geometry.x, precision: 'exacta', fuente: 'Alcaldía',
            comuna: COMUNAS[String(f.attributes.cbml || '').slice(0, 2)] || null,
            encontrada: f.attributes.direccion,
          };
        }
      } catch (e) { /* sigue con la cuadra */ }
    }
    // 2) Cuadra en el eje de vías
    const labels = [a.label];
    if (a.sur) labels.push(a.label.replace(/ SUR$/, ''));
    if (/[A-Z]$/.test(a.numero)) labels.push(a.tipo + ' ' + a.numero.replace(/[A-Z]+$/, '') + (a.sur ? ' SUR' : ''));
    const tk = genKey(genTarget);
    if (!tk) return null;
    for (let i = 0; i < labels.length; i++) {
      const segs = await segments(labels[i]);
      if (!segs.length) continue;
      const exact = segs.filter(s => s.gen === normGen(genTarget));
      let precision = a.metros != null ? 'cuadra (por metros)' : 'cuadra';
      let group;
      if (exact.length) group = pickCluster(segs, exact, tk, hint);
      else {
        // Cuadra más cercana por número (ej. 49B # 21 cuando el eje dice 49B # 20)
        const cands = segs.filter(s => s.key && s.key.sur === tk.sur && Math.abs(s.key.v - tk.v) <= 2.5);
        if (!cands.length) continue;
        const g = pickCluster(segs, cands, tk, hint);
        const bestKey = g.map(s => s.key.v).sort((x, y) => Math.abs(x - tk.v) - Math.abs(y - tk.v))[0];
        group = g.filter(s => s.key.v === bestKey);
        precision = 'cerca (cuadra vecina)';
      }
      if (i > 0) precision = 'cerca (sin la letra o el Sur)';
      const target = group[0];
      const r = placeOnBlock(segs, group, exact.length ? a.metros : null);
      return {
        lat: r.pt[1], lng: r.pt[0], precision, fuente: 'Alcaldía',
        comuna: COMUNAS[target.comuna] || null,
        encontrada: labels[i] + ' # ' + target.gen + (target.nombre ? ' (' + target.nombre + ')' : ''),
      };
    }
    return null;
  }

  const CIUDADES = { medellin: 'Medellín', envigado: 'Envigado', itagui: 'Itagüí', sabaneta: 'Sabaneta', bello: 'Bello', 'la estrella': 'La Estrella', caldas: 'Caldas', copacabana: 'Copacabana', girardota: 'Girardota' };
  const TIPO_TXT = { CL: 'Calle', CR: 'Carrera', TV: 'Transversal', DG: 'Diagonal', CQ: 'Circular' };

  async function geocodeOSM(a, rawText) {
    if (!fetchFn) return null;
    const ciudad = CIUDADES[a && a.ciudad] || 'Medellín';
    const q = a && a.gen
      ? TIPO_TXT[a.tipo] + ' ' + a.numero + (a.sur ? ' Sur' : '') + ' # ' + a.gen + (a.metros != null ? '-' + a.metros : '') + ', ' + ciudad + ', Antioquia'
      : rawText + ', ' + ciudad;
    const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=co&viewbox=-75.72,6.40,-75.45,6.05&bounded=1&q=' + encodeURIComponent(q);
    try {
      const r = await fetchFn(url, { headers: { 'Accept-Language': 'es' } });
      const j = await r.json();
      if (j && j[0]) {
        return { lat: +j[0].lat, lng: +j[0].lon, precision: 'aproximada', fuente: 'OpenStreetMap', comuna: ciudad === 'Medellín' ? null : ciudad, encontrada: j[0].display_name.split(',').slice(0, 3).join(',') };
      }
    } catch (e) { /* nada */ }
    return null;
  }

  const cache = {};
  async function geocode(a, rawText, hint) {
    const key = a ? a.nice + '|' + (a.ciudad || '') : rawText;
    if (cache[key]) return cache[key];
    let r = null;
    const enMedellin = !a || !a.ciudad || a.ciudad === 'medellin';
    if (a && enMedellin) { try { r = await geocodeMedellin(a, hint); } catch (e) { r = null; } }
    if (!r) r = await geocodeOSM(a, rawText || (a && a.texto));
    if (!r) r = { precision: 'no encontrada' };
    cache[key] = r;
    return r;
  }

  // Alturas (msnm) para ver si hay loma. Open-Meteo, gratis y sin clave.
  async function elevations(points) {
    if (!fetchFn || !points.length) return points.map(() => null);
    const url = 'https://api.open-meteo.com/v1/elevation?latitude=' + points.map(p => p[0].toFixed(5)).join(',') +
      '&longitude=' + points.map(p => p[1].toFixed(5)).join(',');
    try { const j = await (await fetchFn(url)).json(); return j.elevation || points.map(() => null); }
    catch (e) { return points.map(() => null); }
  }

  const Geocoder = { geocode, geocodeMedellin, elevations, dist, genKey, normGen, placeOnBlock, pickCluster, COMUNAS, _mock: null };
  if (typeof module !== 'undefined' && module.exports) module.exports = Geocoder;
  else root.Geocoder = Geocoder;
})(typeof window !== 'undefined' ? window : globalThis);
