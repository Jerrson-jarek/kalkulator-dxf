// Parser DXF (ASCII) -> ścieżki 2D w milimetrach.
// Obsługa: LINE, ARC, CIRCLE, LWPOLYLINE, POLYLINE (z łukami/bulge), ELLIPSE, SPLINE (NURBS),
// INSERT (bloki, z obrotem, skalą i tablicami), układ OCS z odwróconą osią Z, jednostki $INSUNITS.
// Bez zależności, działa w przeglądarce i w Node (testy).

export class DxfError extends Error {}

// $INSUNITS -> mnożnik do mm
const UNIT_MM = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 8: 0.0000254, 9: 0.0254, 10: 914.4, 14: 100 };
export const UNIT_NAMES = { 1: 'cale', 2: 'stopy', 4: 'mm', 5: 'cm', 6: 'm', 9: 'mile (mil)', 10: 'jardy', 14: 'dm' };

const IGNORED = new Set(['ATTRIB', 'ATTDEF', 'SEQEND', 'VERTEX', 'VIEWPORT']);
const DEG = Math.PI / 180;
const TAU = Math.PI * 2;

export function tokenize(text) {
  const lines = text.replace(/^﻿/, '').split(/\r\n|\r|\n/);
  // ostatnia pusta linia po EOF jest normalna
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  const out = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i].trim(), 10);
    if (!Number.isFinite(code)) throw new DxfError(`Uszkodzony plik DXF (linia ${i + 1}).`);
    out.push([code, lines[i + 1].trim()]);
  }
  return out;
}

export function parseDxf(text) {
  if (typeof text !== 'string' || text.length < 10) throw new DxfError('Plik jest pusty.');
  if (text.startsWith('AutoCAD Binary DXF')) {
    throw new DxfError('To binarny DXF. Zapisz rysunek jako DXF ASCII (tekstowy) i wgraj ponownie.');
  }
  if (/^AC10\d\d/.test(text)) throw new DxfError('To plik DWG, nie DXF. Wyeksportuj rysunek do formatu DXF.');
  const t = tokenize(text);
  if (!t.some(([c, v]) => c === 0 && v === 'SECTION')) throw new DxfError('To nie wygląda na plik DXF.');

  const header = {};
  const blocks = new Map();
  let entities = [];
  let i = 0;
  while (i < t.length) {
    const [c, v] = t[i];
    if (c === 0 && v === 'SECTION') {
      const name = t[i + 1] && t[i + 1][0] === 2 ? t[i + 1][1] : '';
      i += 2;
      if (name === 'HEADER') i = parseHeader(t, i, header);
      else if (name === 'BLOCKS') i = parseBlocks(t, i, blocks);
      else if (name === 'ENTITIES') ({ list: entities, i } = readEntities(t, i, 'ENDSEC'));
      else i = skipTo(t, i, 'ENDSEC');
    } else if (c === 0 && v === 'EOF') break;
    else i++;
  }
  return { header, blocks, entities };
}

function skipTo(t, i, name) {
  while (i < t.length && !(t[i][0] === 0 && t[i][1] === name)) i++;
  return i + 1;
}

function parseHeader(t, i, header) {
  let variable = null;
  for (; i < t.length; i++) {
    const [c, v] = t[i];
    if (c === 0 && v === 'ENDSEC') return i + 1;
    if (c === 9) variable = v;
    else if (variable === '$INSUNITS' && c === 70) header.insunits = Number(v);
    else if (variable === '$MEASUREMENT' && c === 70) header.measurement = Number(v);
  }
  return i;
}

function readGroups(t, i) {
  const g = [];
  while (i < t.length && t[i][0] !== 0) g.push(t[i++]);
  return { g, i };
}

function readEntities(t, i, endName) {
  const list = [];
  while (i < t.length) {
    const [c, v] = t[i];
    if (c !== 0) { i++; continue; }
    if (v === endName || v === 'ENDSEC' || v === 'EOF') {
      i++;
      if (v === 'ENDBLK') i = readGroups(t, i).i;
      return { list, i };
    }
    i++;
    const r = readGroups(t, i);
    i = r.i;
    const e = makeEntity(v, r.g);
    if (v === 'POLYLINE') {
      e.vertices = [];
      while (i < t.length && t[i][0] === 0 && t[i][1] === 'VERTEX') {
        const rv = readGroups(t, i + 1);
        i = rv.i;
        e.vertices.push(makeEntity('VERTEX', rv.g));
      }
      if (i < t.length && t[i][0] === 0 && t[i][1] === 'SEQEND') i = readGroups(t, i + 1).i;
    }
    list.push(e);
  }
  return { list, i };
}

function parseBlocks(t, i, blocks) {
  while (i < t.length) {
    const [c, v] = t[i];
    if (c === 0 && v === 'ENDSEC') return i + 1;
    if (c === 0 && v === 'BLOCK') {
      const r = readGroups(t, i + 1);
      const b = makeEntity('BLOCK', r.g);
      const ents = readEntities(t, r.i, 'ENDBLK');
      i = ents.i;
      blocks.set(b.str(2), { base: [b.num(10), b.num(20)], entities: ents.list, flags: b.num(70) });
    } else i++;
  }
  return i;
}

function makeEntity(type, g) {
  return {
    type,
    g,
    layer: (g.find(([c]) => c === 8) || [, '0'])[1],
    num(code, def = 0) {
      const f = g.find(([c]) => c === code);
      if (!f) return def;
      const n = Number(f[1]);
      return Number.isFinite(n) ? n : def;
    },
    str(code, def = '') {
      const f = g.find(([c]) => c === code);
      return f ? f[1] : def;
    },
  };
}

// ---------- macierze 2D: [a, b, c, d, e, f] -> x' = a x + c y + e, y' = b x + d y + f ----------
const I = [1, 0, 0, 1, 0, 0];
const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const translate = (x, y) => [1, 0, 0, 1, x, y];
const scale = (sx, sy = sx) => [sx, 0, 0, sy, 0, 0];
const rotate = (a) => [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];
const MIRROR_X = [-1, 0, 0, 1, 0, 0];
const apply = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// jeśli macierz to podobieństwo (obrót + skala jednolita + odbicie), zwraca współczynnik skali długości
function similarityScale(m) {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  const dot = m[0] * m[2] + m[1] * m[3];
  if (Math.abs(sx - sy) <= 1e-9 * Math.max(sx, sy, 1) && Math.abs(dot) <= 1e-9 * sx * sy) return sx;
  return null;
}

export function polylineLength(pts, closed) {
  let L = 0;
  for (let k = 1; k < pts.length; k++) L += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
  if (closed && pts.length > 1) {
    const a = pts[pts.length - 1];
    L += Math.hypot(pts[0][0] - a[0], pts[0][1] - a[1]);
  }
  return L;
}

// ---------- próbkowanie krzywych ----------
const CHORD_TOL = 0.005; // mm, max odchyłka cięciwy od łuku
function arcSteps(r, sweep) {
  let d = r > CHORD_TOL ? 2 * Math.acos(1 - CHORD_TOL / r) : 5 * DEG;
  d = Math.min(Math.max(d, 0.5 * DEG), 5 * DEG);
  return Math.max(1, Math.ceil(Math.abs(sweep) / d));
}

// punkty łuku od kąta a0 o kąt sweep (dodatni = CCW); bez pierwszego punktu, jeśli skipFirst.
// Łuk dzielony w punktach 0°/90°/180°/270°, żeby wymiary (skrajne punkty) były dokładne.
// corr = dokładna różnica pola między łukiem a łamaną (ze znakiem kierunku), żeby pole i masa były dokładne.
function arcSample(cx, cy, r, a0, sweep, skipFirst = false) {
  const dir = Math.sign(sweep) || 1;
  const a1 = a0 + sweep;
  const cuts = [a0];
  const Q = Math.PI / 2;
  let q = dir > 0 ? Math.floor(a0 / Q + 1e-9) + 1 : Math.ceil(a0 / Q - 1e-9) - 1;
  for (; dir > 0 ? q * Q < a1 - 1e-9 : q * Q > a1 + 1e-9; q += dir) cuts.push(q * Q);
  cuts.push(a1);
  const pts = skipFirst ? [] : [[cx + r * Math.cos(a0), cy + r * Math.sin(a0)]];
  let corr = 0;
  for (let s = 1; s < cuts.length; s++) {
    const u = cuts[s - 1], v = cuts[s];
    const n = arcSteps(r, v - u);
    const d = (v - u) / n;
    corr += n * (r * r / 2) * (d - Math.sin(d));
    for (let k = 1; k <= n; k++) {
      const a = u + d * k;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  }
  return { pts, corr };
}

// segment polilinii z bulge: dopisuje punkty (bez p1), zwraca dokładną długość i poprawkę pola
function bulgeSegment(p1, p2, b, out) {
  const dx = p2[0] - p1[0];
  const dy = p2[1] - p1[1];
  const c = Math.hypot(dx, dy);
  if (c < 1e-12) return { len: 0, corr: 0 };
  if (Math.abs(b) < 1e-9) { out.push(p2); return { len: c, corr: 0 }; }
  const theta = 4 * Math.atan(b);
  const r = c / (2 * Math.abs(Math.sin(theta / 2)));
  const k = (1 - b * b) / (4 * b);
  const cx = (p1[0] + p2[0]) / 2 - dy * k;
  const cy = (p1[1] + p2[1]) / 2 + dx * k;
  const a0 = Math.atan2(p1[1] - cy, p1[0] - cx);
  const { pts, corr } = arcSample(cx, cy, r, a0, theta, true);
  pts[pts.length - 1] = p2; // dokładnie w wierzchołku
  out.push(...pts);
  return { len: Math.abs(theta) * r, corr };
}

function polyPath(verts, closed) {
  // usuń zdublowany ostatni wierzchołek w zamkniętej polilinii
  if (closed && verts.length > 2) {
    const a = verts[0], z = verts[verts.length - 1];
    if (Math.hypot(a.x - z.x, a.y - z.y) < 1e-9 && Math.abs(z.b) < 1e-12) verts = verts.slice(0, -1);
  }
  if (verts.length < 2) return null;
  const pts = [[verts[0].x, verts[0].y]];
  let L = 0, corr = 0;
  const n = verts.length;
  const segs = closed ? n : n - 1;
  for (let k = 0; k < segs; k++) {
    const v1 = verts[k], v2 = verts[(k + 1) % n];
    const s = bulgeSegment([v1.x, v1.y], [v2.x, v2.y], v1.b, pts);
    L += s.len;
    corr += s.corr;
  }
  const a = pts[0], z = pts[pts.length - 1];
  if (closed && pts.length > 1 && Math.hypot(a[0] - z[0], a[1] - z[1]) < 1e-9) pts.pop(); // ostatni == pierwszy
  if (L < 1e-9) return null;
  return { points: pts, length: L, closed, corr };
}

function deBoor(k, x, t, c, p) {
  const d = [];
  for (let j = 0; j <= p; j++) d.push(c[j + k - p].slice());
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const den = t[j + 1 + k - r] - t[j + k - p];
      const alpha = den === 0 ? 0 : (x - t[j + k - p]) / den;
      for (let q = 0; q < 3; q++) d[j][q] = (1 - alpha) * d[j - 1][q] + alpha * d[j][q];
    }
  }
  return d[p];
}

function splinePath(e) {
  const p = e.num(71, 3);
  const flags = e.num(70);
  const knots = [], ctrl = [], weights = [], fit = [];
  let cur = null, curFit = null;
  for (const [c, v] of e.g) {
    const n = Number(v);
    if (c === 40) knots.push(n);
    else if (c === 41) weights.push(n);
    else if (c === 10) { cur = [n, 0]; ctrl.push(cur); }
    else if (c === 20 && cur) cur[1] = n;
    else if (c === 11) { curFit = [n, 0]; fit.push(curFit); }
    else if (c === 21 && curFit) curFit[1] = n;
  }
  let pts;
  if (ctrl.length > p && knots.length === ctrl.length + p + 1) {
    const hw = ctrl.map(([x, y], k) => {
      const w = weights.length === ctrl.length ? weights[k] : 1;
      return [x * w, y * w, w];
    });
    const n = ctrl.length;
    const u0 = knots[p], u1 = knots[n];
    const samples = Math.min(4000, Math.max(64, n * 24));
    pts = [];
    let k = p;
    for (let s = 0; s <= samples; s++) {
      const x = s === samples ? u1 : u0 + ((u1 - u0) * s) / samples;
      while (k < n - 1 && x >= knots[k + 1]) k++;
      const h = deBoor(k, x, knots, hw, p);
      pts.push([h[0] / h[2], h[1] / h[2]]);
    }
  } else if (fit.length >= 2) {
    pts = fit; // przybliżenie łamaną przez punkty dopasowania
  } else return null;
  const a = pts[0], z = pts[pts.length - 1];
  const closed = (flags & 1) === 1 || Math.hypot(a[0] - z[0], a[1] - z[1]) < 1e-6;
  if (closed && pts.length > 2 && Math.hypot(a[0] - z[0], a[1] - z[1]) < 1e-6) pts = pts.slice(0, -1);
  return { points: pts, length: polylineLength(pts, closed), closed, approx: true };
}

function ellipsePath(e) {
  const cx = e.num(10), cy = e.num(20);
  const mx = e.num(11), my = e.num(21);
  const ratio = e.num(40, 1);
  let u0 = e.num(41, 0), u1 = e.num(42, TAU);
  const sgn = e.num(230, 1) < 0 ? -1 : 1;
  const nx = -my * ratio * sgn, ny = mx * ratio * sgn;
  while (u1 <= u0) u1 += TAU;
  const sweep = u1 - u0;
  const closed = Math.abs(sweep - TAU) < 1e-6;
  const n = Math.max(32, Math.ceil(sweep / (1 * DEG)));
  const pts = [];
  for (let k = 0; k <= (closed ? n - 1 : n); k++) {
    const u = u0 + (sweep * k) / n;
    pts.push([cx + mx * Math.cos(u) + nx * Math.sin(u), cy + my * Math.cos(u) + ny * Math.sin(u)]);
  }
  return { points: pts, length: polylineLength(pts, closed), closed, approx: true };
}

function verticesOf(groups) {
  const verts = [];
  for (const [c, v] of groups) {
    if (c === 10) verts.push({ x: Number(v), y: 0, b: 0 });
    else if (c === 20 && verts.length) verts[verts.length - 1].y = Number(v);
    else if (c === 42 && verts.length) verts[verts.length - 1].b = Number(v);
  }
  return verts;
}

// zamiana encji na ścieżki w lokalnym układzie (przed transformacją)
function localPaths(e) {
  switch (e.type) {
    case 'LINE': {
      const a = [e.num(10), e.num(20)], b = [e.num(11), e.num(21)];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return L > 1e-9 ? [{ points: [a, b], length: L, closed: false }] : [];
    }
    case 'CIRCLE': {
      const r = e.num(40);
      if (!(r > 0)) return [];
      const { pts, corr } = arcSample(e.num(10), e.num(20), r, 0, TAU);
      return [{ points: pts.slice(0, -1), length: TAU * r, closed: true, circleR: r, corr }];
    }
    case 'ARC': {
      const r = e.num(40);
      if (!(r > 0)) return [];
      const a0 = e.num(50) * DEG;
      let a1 = e.num(51) * DEG;
      while (a1 <= a0) a1 += TAU;
      const sweep = a1 - a0;
      const { pts, corr } = arcSample(e.num(10), e.num(20), r, a0, sweep);
      return [{ points: pts, length: r * sweep, closed: false, corr }];
    }
    case 'LWPOLYLINE': {
      const p = polyPath(verticesOf(e.g), (e.num(70) & 1) === 1);
      return p ? [p] : [];
    }
    case 'POLYLINE': {
      const flags = e.num(70);
      if (flags & (16 | 64)) return null; // siatka 3D / polyface – nieobsługiwane
      const verts = (e.vertices || [])
        .filter((v) => !(v.num(70) & 16)) // pomiń punkty kontrolne ramki splajnu
        .map((v) => ({ x: v.num(10), y: v.num(20), b: v.num(42) }));
      const p = polyPath(verts, (flags & 1) === 1);
      return p ? [p] : [];
    }
    case 'ELLIPSE': return [ellipsePath(e)];
    case 'SPLINE': {
      const p = splinePath(e);
      return p ? [p] : [];
    }
    default: return null;
  }
}

const OCS_TYPES = new Set(['CIRCLE', 'ARC', 'LWPOLYLINE', 'POLYLINE', 'INSERT']);

function collect(entities, M, doc, ctx, depth) {
  for (const e of entities) {
    if (e.num(67) === 1) { ctx.paperSpace++; continue; } // obszar papieru (ramka, tabelka)
    if (IGNORED.has(e.type)) continue;
    let m = M;
    if (OCS_TYPES.has(e.type) && e.num(230, 1) < 0) m = mul(M, MIRROR_X);

    if (e.type === 'INSERT') {
      const name = e.str(2);
      const block = doc.blocks.get(name);
      if (!block) { ctx.warnings.add(`Brak definicji bloku „${name}”.`); continue; }
      if (depth > 8) { ctx.warnings.add('Zbyt głęboko zagnieżdżone bloki – część pominięto.'); continue; }
      const sx = e.num(41, 1), sy = e.num(42, 1), rot = e.num(50) * DEG;
      const cols = Math.max(1, e.num(70, 1)), rows = Math.max(1, e.num(71, 1));
      const cs = e.num(44), rs = e.num(45);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          let bm = mul(translate(e.num(10), e.num(20)), rotate(rot));
          bm = mul(bm, translate(c * cs, r * rs));
          bm = mul(bm, scale(sx, sy));
          bm = mul(bm, translate(-block.base[0], -block.base[1]));
          collect(block.entities, mul(m, bm), doc, ctx, depth + 1);
        }
      }
      continue;
    }

    const local = localPaths(e);
    if (local === null) {
      ctx.skipped[e.type] = (ctx.skipped[e.type] || 0) + 1;
      continue;
    }
    const s = similarityScale(m);
    for (const p of local) {
      const points = p.points.map((pt) => apply(m, pt));
      const length = s !== null ? p.length * s : polylineLength(points, p.closed);
      const det = m[0] * m[3] - m[1] * m[2]; // pole skaluje się o wyznacznik (odbicie zmienia znak)
      const out = { points, length, closed: p.closed, layer: e.layer, type: e.type, corr: (p.corr || 0) * det };
      if (p.circleR && s !== null) out.circleD = 2 * p.circleR * s;
      if (p.approx) out.approx = true;
      ctx.paths.push(out);
      ctx.layers.set(e.layer, (ctx.layers.get(e.layer) || 0) + 1);
    }
  }
}

// Warstwy, które zwykle nie są cięte (linie gięcia, wymiary, ramki, osie). Domyślnie wyłączane w kalkulatorze.
const AUX_LAYER = /(bend|gi[eę]ci|dim|wymiar|text|tekst|opis|ramk|frame|border|title|tabelk|hidden|ukryt|center|axis|defpoints)/i;
/** Nazwy warstw pomocniczych; pusta lista, gdy wyłączenie ich zostawiłoby pusty rysunek. */
export function auxLayers(layers) {
  const names = [...layers.keys()].filter((n) => AUX_LAYER.test(n));
  return names.length === layers.size ? [] : names;
}

/**
 * Wczytuje DXF i zwraca ścieżki w mm.
 * @param {string} text treść pliku
 * @param {{units?: 'auto'|number}} opts units: 'auto' albo mnożnik do mm (1 = mm, 25.4 = cale)
 */
export function loadDxf(text, opts = {}) {
  const doc = parseDxf(text);
  const code = doc.header.insunits;
  let unitFactor = 1;
  let unitLabel = 'mm (domyślnie)';
  if (opts.units && opts.units !== 'auto') {
    unitFactor = Number(opts.units);
    unitLabel = 'wybrane ręcznie';
  } else if (code && UNIT_MM[code]) {
    unitFactor = UNIT_MM[code];
    unitLabel = UNIT_NAMES[code] || 'z pliku';
  } else if (!code && doc.header.measurement === 0) {
    unitLabel = 'mm (plik ma ustawienia calowe – sprawdź wymiary)';
  }
  const ctx = { paths: [], layers: new Map(), skipped: {}, warnings: new Set(), paperSpace: 0 };
  collect(doc.entities, scale(unitFactor), doc, ctx, 0);
  return {
    paths: ctx.paths,
    layers: ctx.layers,
    skipped: ctx.skipped,
    warnings: [...ctx.warnings],
    paperSpace: ctx.paperSpace,
    unitFactor,
    unitLabel,
    insunits: code ?? null,
  };
}
