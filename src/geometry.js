// Analiza geometrii: usuwanie dubli, łączenie odcinków w kontury, otwory vs kontur zewnętrzny,
// długość cięcia, liczba wpaleń, pole i wymiary detali.

import { polylineLength } from './dxf.js';

const r2 = (v) => Math.round(v * 100) / 100;

/** Usuwa identyczne, nałożone na siebie elementy (częste w eksportach z CAD). */
export function dedupe(paths) {
  const seen = new Set();
  const out = [];
  let removed = 0;
  for (const p of paths) {
    const a = p.points[0], z = p.points[p.points.length - 1];
    let key;
    if (p.closed) {
      const b = bboxOf(p.points);
      key = `C|${r2(b.minX)}|${r2(b.minY)}|${r2(b.maxX)}|${r2(b.maxY)}|${r2(p.length)}`;
    } else {
      const ends = [`${r2(a[0])},${r2(a[1])}`, `${r2(z[0])},${r2(z[1])}`].sort();
      const mid = p.points[Math.floor(p.points.length / 2)];
      key = `O|${ends[0]}|${ends[1]}|${r2(p.length)}|${p.points.length > 2 ? `${r2(mid[0])},${r2(mid[1])}` : ''}`;
    }
    if (seen.has(key)) { removed++; continue; }
    seen.add(key);
    out.push(p);
  }
  return { paths: out, removed };
}

export function bboxOf(pts) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

export function signedArea(pts) {
  let s = 0;
  for (let k = 0, n = pts.length; k < n; k++) {
    const [x1, y1] = pts[k];
    const [x2, y2] = pts[(k + 1) % n];
    s += x1 * y2 - x2 * y1;
  }
  return s / 2;
}

function pointInPolygon([x, y], pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Łączy otwarte ścieżki stykające się końcami (tolerancja w mm) w kontury. */
export function chain(paths, tol = 0.05) {
  const contours = [];
  const open = [];
  for (const p of paths) {
    const a = p.points[0], z = p.points[p.points.length - 1];
    if (p.closed) contours.push({ ...p, parts: 1 });
    else if (p.points.length > 2 && dist(a, z) < tol) contours.push({ ...p, points: p.points.slice(0, -1), closed: true, parts: 1 });
    else open.push(p);
  }

  const cell = tol * 2;
  const grid = new Map();
  const keyOf = (pt, dx = 0, dy = 0) => `${Math.floor(pt[0] / cell) + dx},${Math.floor(pt[1] / cell) + dy}`;
  open.forEach((p, idx) => {
    for (const end of [0, 1]) {
      const pt = end === 0 ? p.points[0] : p.points[p.points.length - 1];
      const k = keyOf(pt);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push({ idx, end, pt });
    }
  });
  const used = new Uint8Array(open.length);
  const findMatch = (pt) => {
    let best = null, bestD = tol;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = grid.get(keyOf(pt, dx, dy));
        if (!list) continue;
        for (const m of list) {
          if (used[m.idx]) continue;
          const d = dist(pt, m.pt);
          if (d <= bestD) { best = m; bestD = d; }
        }
      }
    }
    return best;
  };

  for (let i = 0; i < open.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    let pts = open[i].points.slice();
    let length = open[i].length;
    let corr = open[i].corr || 0;
    let parts = 1;
    const layers = new Set([open[i].layer]);
    // do przodu
    for (;;) {
      const m = findMatch(pts[pts.length - 1]);
      if (!m) break;
      used[m.idx] = 1;
      const seg = m.end === 0 ? open[m.idx].points : open[m.idx].points.slice().reverse();
      pts = pts.concat(seg.slice(1));
      length += open[m.idx].length;
      corr += (m.end === 0 ? 1 : -1) * (open[m.idx].corr || 0);
      parts++;
      layers.add(open[m.idx].layer);
    }
    // do tyłu (jeśli kontur się nie zamknął)
    if (dist(pts[0], pts[pts.length - 1]) > tol) {
      for (;;) {
        const m = findMatch(pts[0]);
        if (!m) break;
        used[m.idx] = 1;
        const seg = m.end === 1 ? open[m.idx].points : open[m.idx].points.slice().reverse();
        pts = seg.slice(0, -1).concat(pts);
        length += open[m.idx].length;
        corr += (m.end === 1 ? 1 : -1) * (open[m.idx].corr || 0);
        parts++;
        layers.add(open[m.idx].layer);
      }
    }
    const closed = pts.length > 2 && dist(pts[0], pts[pts.length - 1]) <= tol;
    if (closed) pts = pts.slice(0, -1);
    contours.push({ points: pts, length, closed, parts, corr, layer: [...layers].join(', ') });
  }
  return contours;
}

/**
 * Pełna analiza: kontury, hierarchia (zewnętrzny / otwór / wyspa), detale, pole netto.
 * @param {Array} paths ścieżki z loadDxf (mm)
 */
export function analyze(paths, { tol = 0.05 } = {}) {
  const { paths: clean, removed } = dedupe(paths);
  const contours = chain(clean, tol);

  for (const c of contours) {
    c.bbox = bboxOf(c.points);
    // pole łamanej + dokładna poprawka za łuki (cięciwy „ścinają” łuk)
    const sa = c.closed ? signedArea(c.points) + (c.corr || 0) : 0;
    c.area = Math.abs(sa);
    c.ccw = sa >= 0;
    c.depth = 0;
    c.parent = null;
  }

  // hierarchia: od największych; rodzic = najmniejszy zamknięty kontur zawierający dany
  const closed = contours.filter((c) => c.closed).sort((a, b) => b.area - a.area);
  for (let i = 0; i < closed.length; i++) {
    const c = closed[i];
    for (let j = i - 1; j >= 0; j--) {
      const p = closed[j];
      if (p.area <= c.area) continue;
      const pb = p.bbox, cb = c.bbox;
      if (cb.minX < pb.minX || cb.maxX > pb.maxX || cb.minY < pb.minY || cb.maxY > pb.maxY) continue;
      if (pointInPolygon(c.points[0], p.points)) {
        c.parent = p;
        c.depth = p.depth + 1;
        break;
      }
    }
  }
  for (const c of contours) {
    if (!c.closed) c.role = 'open';
    else c.role = c.depth % 2 === 0 ? 'outer' : 'hole';
  }
  // otwarte kontury przypisz do detalu, w którym leżą (np. linie gięcia / grawer)
  for (const c of contours) {
    if (c.closed) continue;
    const host = closed.filter((p) => p.role === 'outer' && pointInPolygon(c.points[0], p.points)).sort((a, b) => a.area - b.area)[0];
    c.parent = host || null;
  }

  const parts = contours.filter((c) => c.role === 'outer');
  const holes = contours.filter((c) => c.role === 'hole');
  const openC = contours.filter((c) => c.role === 'open');
  const netArea = contours.reduce((s, c) => s + (c.role === 'outer' ? c.area : c.role === 'hole' ? -c.area : 0), 0);
  const all = contours.flatMap((c) => [[c.bbox.minX, c.bbox.minY], [c.bbox.maxX, c.bbox.maxY]]);
  const bbox = all.length ? bboxOf(all) : null;
  const cutLength = contours.reduce((s, c) => s + c.length, 0);

  // średnica / najmniejszy wymiar otworu (do ostrzeżeń o małych otworach)
  for (const h of holes) {
    h.size = h.circleD ?? Math.min(h.bbox.w, h.bbox.h);
    h.isCircle = h.circleD != null;
  }

  return {
    contours,
    parts,
    holes,
    open: openC,
    removedDuplicates: removed,
    cutLength,
    pierces: contours.length,
    netArea,
    bbox,
    // prostokąty opisane na detalach (do wyceny materiału i rozkładu na arkuszu)
    partBoxes: parts.map((p) => ({ w: p.bbox.w, h: p.bbox.h })),
  };
}

/**
 * Punkt wpalenia i (opcjonalnie) dojazd. Dla otworu dojazd idzie do środka otworu (odpad),
 * dla konturu zewnętrznego na zewnątrz detalu.
 * @returns {{pierce:number[], start:number[], lead:number}}
 */
export function piercePoint(c, leadLen = 0) {
  const p0 = c.points[0];
  if (!leadLen || !c.closed) return { pierce: p0, start: p0, lead: 0 };
  // kierunek wzdłuż konturu: pierwszy punkt odległy o > 1e-6
  let p1 = c.points[1];
  for (let k = 1; k < c.points.length && dist(p0, c.points[k]) < 1e-6; k++) p1 = c.points[k + 1] || p1;
  const L = dist(p0, p1) || 1;
  const tx = (p1[0] - p0[0]) / L, ty = (p1[1] - p0[1]) / L;
  // normalna do wnętrza konturu (lewa dla CCW)
  let nx = -ty, ny = tx;
  if (!c.ccw) { nx = -nx; ny = -ny; }
  const toScrap = c.role === 'hole' ? 1 : -1;
  const lead = c.role === 'hole' ? Math.min(leadLen, 0.35 * Math.min(c.bbox.w, c.bbox.h)) : leadLen;
  return { pierce: [p0[0] + nx * lead * toScrap, p0[1] + ny * lead * toScrap], start: p0, lead };
}

export { polylineLength };
