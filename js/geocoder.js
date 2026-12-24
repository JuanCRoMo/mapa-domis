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

  // Une los tramos de una cuadra empezando en la esquina
  function chain(pieces, start) {
    const rest = pieces.map(p => p.slice());
    let out = [start];
    let guard = 0;
    while (rest.length && guard++ < 50) {
      const end = out[out.length - 1];
      let best = -1, rev = false, bd = Infinity;
      rest.forEach((p, i) => {
        const d0 = dist(end, p[0]), d1 = dist(end, p[p.length - 1]);
        if (d0 < bd) { bd = d0; best = i; rev = false; }
        if (d1 < bd) { bd = d1; best = i; rev = true; }
      });
      const p = rest.splice(best, 1)[0];
      out = out.concat(rev ? p.reverse() : p);
    }
    return out;
  }

  function placeOnBlock(segs, target, metros) {
    const same = segs.filter(s => s.gen === target.gen);
    const ends = [];
    same.forEach(s => { ends.push(s.path[0]); ends.push(s.path[s.path.length - 1]); });
    const lower = segs.filter(s => s.key && s.key.sur === target.key.sur && s.key.v < target.key.v);
    const higher = segs.filter(s => s.key && s.key.sur === target.key.sur && s.key.v > target.key.v);
    const minTo = (pt, list) => Math.min.apply(null, list.map(s => Math.min(dist(pt, s.path[0]), dist(pt, s.path[s.path.length - 1]))).concat([Infinity]));
    let corner;
    // En calles Sur la numeración va al revés en el espacio, pero la regla es la misma:
    // la esquina de la cuadra es el extremo que toca la cuadra anterior (número menor).
    if (lower.length) corner = ends.reduce((a, b) => (minTo(b, lower) < minTo(a, lower) ? b : a));
    else if (higher.length) corner = ends.reduce((a, b) => (minTo(b, higher) > minTo(a, higher) ? b : a));
    else corner = ends[0];
    const path = chain(same.map(s => s.path), corner);
    const len = pathLen(path);
    if (metros == null) return { pt: along(path, len / 2), len };
    return { pt: along(path, Math.min(Math.max(metros, 0), Math.max(len - 2, 0))), len };
  }

  async function geocodeMedellin(a) {
    if (!a || !a.gen) return null;
    let r = await geocodeMedellinGen(a, a.gen + (a.genSur ? 'SUR' : ''));
    if (!r && a.genSur) {
      r = await geocodeMedellinGen(a, a.gen);
      if (r) r.precision = 'cerca (sin el Sur)';
    }
    return r;
  }

  async function geocodeMedellinGen(a, genTarget) {
    // 1) Placa exacta (ej. CL 34 43-66)
    if (a.metros != null) {
      try {
        const placas = [genTarget.replace(/SUR$/, ' SUR') + '-' + a.metros, a.gen + '-' + a.metros];
        const j = await arcgis(0, {
          where: "via='" + esc(a.label) + "' AND placa IN ('" + placas.map(esc).join("','") + "')",
          outFields: 'direccion,cbml', returnGeometry: true,
        });
        const f = (j.features || [])[0];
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
      let target = segs.find(s => s.gen === normGen(genTarget));
      let precision = a.metros != null ? 'cuadra (por metros)' : 'cuadra';
      if (!target) {
        // Cuadra más cercana por número (ej. 49B # 21 cuando el eje dice 49B # 20)
        const cands = segs.filter(s => s.key && s.key.sur === tk.sur)
          .map(s => ({ s, d: Math.abs(s.key.v - tk.v) + (s.key.v > tk.v ? 0.01 : 0) }))
          .sort((x, y) => x.d - y.d);
        if (!cands.length || cands[0].d > 2.5) continue;
        target = cands[0].s;
        precision = 'cerca (cuadra vecina)';
      }
      if (i > 0) precision = 'cerca (sin la letra o el Sur)';
      const r = placeOnBlock(segs, target, target.gen === normGen(genTarget) ? a.metros : null);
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
  async function geocode(a, rawText) {
    const key = a ? a.nice + '|' + (a.ciudad || '') : rawText;
    if (cache[key]) return cache[key];
    let r = null;
    const enMedellin = !a || !a.ciudad || a.ciudad === 'medellin';
    if (a && enMedellin) { try { r = await geocodeMedellin(a); } catch (e) { r = null; } }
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

  const Geocoder = { geocode, geocodeMedellin, elevations, dist, genKey, normGen, placeOnBlock, COMUNAS, _mock: null };
  if (typeof module !== 'undefined' && module.exports) module.exports = Geocoder;
  else root.Geocoder = Geocoder;
})(typeof window !== 'undefined' ? window : globalThis);
