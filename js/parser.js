// Lee el texto de una captura (OCR) o texto pegado y saca los pedidos.
// Funciona en el navegador (window.Parser) y en Node (module.exports).
(function (root) {
  'use strict';

  const TYPE_RE = '(avenida|av\\.?|calle|cll?e?\\.?|carrera|cra\\.?|crr?a?\\.?|kra?\\.?|transversal|trans\\.?|tv\\.?|tr\\.?|diagonal|diag\\.?|dg\\.?|circular|circ?\\.?|cq\\.?)';
  // Tipo de vía + número (ej. "Calle 49B", "Cra 43 A", "Cl. 49 Sur")
  const ADDR_START = new RegExp('(?:^|[^a-z0-9áéíóúñ])' + TYPE_RE + '\\s*(\\d{1,3})\\s?([a-z]{0,3})\\b', 'i');

  const TYPE_MAP = [
    [/^av/i, 'AV'],
    [/^(calle|cl)/i, 'CL'],
    [/^(carrera|cr|kr|k)/i, 'CR'],
    [/^(transversal|trans|tv|tr)/i, 'TV'],
    [/^(diagonal|diag|dg)/i, 'DG'],
    [/^(circular|cir|cq)/i, 'CQ'],
  ];
  // Avenidas de Medellín con número: cuáles son carreras.
  const AV_CARRERAS = new Set(['43A', '46', '48', '52', '65', '70', '76', '80', '81']);
  const AV_NOMBRES = [
    [/oriental/i, 'CR', '46'], [/poblado/i, 'CR', '43A'], [/las vegas/i, 'CR', '48'],
    [/guayabal/i, 'CR', '52'], [/bolivariana/i, 'CR', '66B'], [/nutibara/i, 'CL', '47D'],
    [/san juan/i, 'CL', '44'], [/colombia/i, 'CL', '50'], [/la playa/i, 'CL', '52'],
    [/ferrocarril/i, 'CR', '57'], [/regional/i, 'CR', '63'],
  ];

  function normType(t) {
    for (const [re, v] of TYPE_MAP) if (re.test(t)) return v;
    return null;
  }

  function clean(s) {
    return (s || '')
      .replace(/[–—_]/g, '-')
      .replace(/(\d)€(?=[\s-]|$)/g, '$1C') // 89€ -> 89C
      .replace(/\b(CLL?|CRA?|KRA?|Cll?|Cra?|Kra?)\s?[I|](?=[A-Ha-h]{0,2}\s)/g, '$1 1') // CLIB -> CL 1B
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Convierte una línea con dirección en {tipo, num, gen, metros, sur, label, texto}
  function parseAddress(line) {
    let s = clean(line);
    const m = s.match(ADDR_START);
    if (!m) return null;
    let tipo = normType(m[1].replace('.', ''));
    let num = m[2];
    let letras = (m[3] || '').toUpperCase();
    let rest = s.slice(m.index + m[0].length);
    let sur = false;
    if (letras === 'SUR' || letras === 'S') { sur = true; letras = ''; }
    if (/^(N|NO|NRO)$/.test(letras)) letras = '';
    // "Calle 49 Sur # ..." o "Calle 49 B"
    let mm = rest.match(/^\s*(sur)\b/i);
    if (mm) { sur = true; rest = rest.slice(mm[0].length); }
    mm = rest.match(/^\s([a-h]{1,2})\b(?!\s*-)/i);
    if (!letras && mm && !/^\s(no|n)\b/i.test(rest)) { letras = mm[1].toUpperCase(); rest = rest.slice(mm[0].length); }
    if (letras === 'BIS') letras = '';

    // Separador: #, No, N°, Nro, y lo que el OCR confunde con # (+, +t, H, un 4 suelto)
    let gen = null, metros = null;
    let genSur = false;
    const SEP = '^\\s*[°º.]?\\s*(?:#|n[°º*]|nro\\.?|no\\.?|n\\.|4\\+|[+€*]{1,2}4?t?|4t\\b|h(?=\\s*\\d))?\\s*';
    const hasSep = /^\s*[°º.]?\s*(#|n[°º*]|nro|no\b|n\.|4\+|[+€*]|4t\b|h\s*\d)/i.test(rest);
    // Primero se quita el separador (una sola vez), luego se lee la cuadra y los metros
    const sepLen = rest.match(new RegExp(SEP, 'i'))[0].length;
    const body = rest.slice(sepLen);
    let g = body.match(/^(\d{1,3})\s?([a-z]{0,3})\s*-\s*(\d{1,3})\b/i)   // 45-20, 37d-24
         || body.match(/^(\d{1,3})([a-z]{1,3})(\d{1,3})\b/i)                // 36a34 pegado
         || body.match(/^(\d{1,3})\s?([a-z]{1,3})\s+(\d{1,3})\b/i)        // 104 dd 36
         || body.match(/^(\d{1,3})()\s+(\d{2,3})\b/i)                     // 79 90
         || body.match(/^(\d{1,3})\s?([a-z]{0,3})\b/i);                    // solo la cuadra
    if (g) {
      let gnum = g[1];
      let glet = (g[2] || '').toUpperCase();
      // "4 21" = "# 21" leído mal: un 4 suelto antes de otro número
      const four = rest.match(/^\s*4\s+(\d{1,3})\s?([a-z]{0,3})\b(?:\s*-\s*(\d{1,3}))?/i);
      if (four && !/#|\+|n[°º]|no/i.test(rest.slice(0, 3))) {
        gnum = four[1]; glet = (four[2] || '').toUpperCase(); metros = four[3] || null;
      } else {
        metros = g[3] || null;
        // "#21" pegado y leído como "421"
        // Sin separador, el "#" casi siempre se leyó como "4": "41" es "#1", "421" es "#21"
        if (!hasSep && gnum.length >= 2 && gnum[0] === '4') gnum = gnum.slice(1);
      }
      if (glet === 'SUR' || glet === 'S') { genSur = true; glet = ''; }
      else if (/^\s*\d{1,3}\s?[a-z]{0,2}\s+sur\b/i.test(rest)) genSur = true;
      if (/^(ME|MED|M)$/.test(glet)) glet = '';
      gen = gnum + glet;
      if (metros && parseInt(metros, 10) > 300) metros = null;
    }

    let numero = num + letras;
    if (tipo === 'AV') {
      const byName = AV_NOMBRES.find(([re]) => re.test(s));
      if (byName && !/^\d/.test(rest.trim())) { tipo = byName[1]; numero = byName[2]; }
      else tipo = AV_CARRERAS.has(numero) ? 'CR' : 'CL';
    }
    const label = tipo + ' ' + numero + (sur ? ' SUR' : '');
    const nice = label + (gen ? ' # ' + gen + (genSur ? ' SUR' : '') + (metros ? '-' + metros : '') : '');
    // Lo que hay antes (ej. "SAN DIEGO") sirve de referencia
    let ref = clean(s.slice(0, m.index).replace(/^[^a-záéíóúñ]+/i, '').replace(/^(\S{1,2}\s+)+(?=\S{3})/, ''));
    if (!/[a-záéíóúñ]{3}/i.test(ref)) ref = '';
    // Cómo se ve en Mensajeros Urbanos (para buscarla allá): la palabra original + número limpio
    const orig = (tipo === 'AV' ? '' : m[1].replace(/\.$/, '') + ' ') + nice.replace(/^[A-Z]{2}\s/, '');
    return { tipo, numero, gen, metros: metros ? parseInt(metros, 10) : null, sur, genSur, label, nice, ref, texto: s, orig };
  }

  const MONEY_RE = /\$\s*([\d.]{1,9}(?:,\d{1,2})?)/;
  function parseMoney(s) {
    const m = s.match(MONEY_RE);
    if (!m) return null;
    const v = parseFloat(m[1].replace(/\./g, '').replace(',', '.'));
    return isNaN(v) ? null : v;
  }

  // Quita el municipio y la basura del final para mostrar la dirección
  function cityOf(s) {
    const m = s.match(/(medell[ií]n|envigado|itag[uü][ií]|sabaneta|bello|la estrella|caldas|copacabana|girardota)/i);
    return m ? m[1].toLowerCase().replace('í', 'i').replace('ü', 'u') : null;
  }

  // Texto completo -> lista de pedidos
  function parseOrders(text) {
    const lines = (text || '').split(/\r?\n/).map(clean).filter(Boolean);
    // Une líneas partidas: "... 43 - 66 - |" + "medellin"
    const joined = [];
    for (const l of lines) {
      const prev = joined[joined.length - 1];
      if (prev && /[-|]\s*\|?$/.test(prev) && /^(ant[-\s]?)?(medell|envigado|itag|sabaneta|bello|la estrella|caldas|copacabana)/i.test(l)) {
        joined[joined.length - 1] = prev.replace(/[\s|]+$/, ' ') + l;
      } else joined.push(l);
    }

    const orders = [];
    let cur = null;
    const newOrder = () => ({ direcciones: [], tarifa: null, pago: null, efectivo: null, extra: null, comercio: null });
    for (const l of joined) {
      const addr = parseAddress(l);
      if (addr && addr.gen) {
        const money = parseMoney(l);
        if (!cur || cur.comercio || (cur.direcciones.length >= 2 && (cur.pago || cur.extra)) ||
            (money != null && cur.tarifa != null)) {
          if (cur && cur.direcciones.length) orders.push(cur);
          cur = newOrder();
        }
        addr.ciudad = cityOf(l);
        // La tarifa sale a la derecha de la primera dirección
        if (money != null && cur.tarifa == null) cur.tarifa = money;
        cur.direcciones.push(addr);
        continue;
      }
      if (!cur) continue;
      if (/efectivo/i.test(l)) { cur.pago = 'Efectivo'; cur.efectivo = parseMoney(l); continue; }
      if (/pago en l/i.test(l)) { cur.pago = 'En línea'; continue; }
      if (/dat[aá]fono|terminal/i.test(l)) { cur.pago = 'Datáfono'; continue; }
      if (/^\W{0,3}pospago/i.test(l)) { cur.pago = 'Pospago'; continue; }
      if (/^\W{0,3}mensajer[ií]a\s*$/i.test(l)) { cur.comercio = 'Mensajería'; continue; }
      if (/ganancia/i.test(l)) { cur.extra = parseMoney(l); continue; }
      const dm = l.match(/domicilio\s*-\s*(.+)$/i);
      if (dm) { cur.comercio = dm[1].trim(); continue; }
      if (cur.tarifa == null && /^\$/.test(l) && cur.direcciones.length) cur.tarifa = parseMoney(l);
    }
    if (cur && cur.direcciones.length) orders.push(cur);
    return orders.map((o, i) => ({
      id: Date.now().toString(36) + '-' + i,
      recogida: o.direcciones[0] || null,
      entrega: o.direcciones[1] || null,
      otras: o.direcciones.slice(2),
      tarifa: o.tarifa, pago: o.pago, efectivo: o.efectivo, extra: o.extra, comercio: o.comercio,
    }));
  }

  const api = { parseAddress, parseOrders, parseMoney };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Parser = api;
})(typeof window !== 'undefined' ? window : this);
