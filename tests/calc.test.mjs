// node --test tests/calc.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadDxf, DxfError, auxLayers } from '../src/dxf.js';
import { analyze, piercePoint } from '../src/geometry.js';
import { quote, DEFAULT_CONFIG, validateConfig, partsPerSheet, sheetLayout } from '../src/pricing.js';

const sample = (n) => readFileSync(new URL(`../samples/${n}`, import.meta.url), 'utf8');
// ścieżki bez warstw pomocniczych (tak jak domyślnie w aplikacji)
const cutPaths = (d) => { const off = new Set(auxLayers(d.layers)); return d.paths.filter((p) => !off.has(p.layer)); };
const near = (a, b, tol = 1e-3) => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b} (±${tol})`);

// minimalny DXF z encjami (grupy jako [kod, wartość])
function dxf(entities, header = '') {
  const ents = entities.map((e) => e.map(([c, v]) => `${c}\n${v}`).join('\n')).join('\n');
  return `0\nSECTION\n2\nHEADER\n${header}0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${ents}\n0\nENDSEC\n0\nEOF\n`;
}
const LINE = (x1, y1, x2, y2, layer = '0') => [[0, 'LINE'], [8, layer], [10, x1], [20, y1], [11, x2], [21, y2]];
const CIRCLE = (x, y, r) => [[0, 'CIRCLE'], [8, '0'], [10, x], [20, y], [40, r]];

test('kołnierz: długość, wpalenia, pole netto, otwory', () => {
  const a = analyze(loadDxf(sample('kolnierz-200.dxf')).paths);
  near(a.cutLength, Math.PI * (200 + 80 + 8 * 14), 1e-6);
  assert.equal(a.pierces, 10);
  assert.equal(a.parts.length, 1);
  assert.equal(a.holes.length, 9);
  near(a.netArea, (Math.PI / 4) * (200 ** 2 - 80 ** 2 - 8 * 14 ** 2), 1e-6);
  near(a.bbox.w, 200, 1e-6);
  assert.ok(a.holes.every((h) => h.isCircle));
});

test('wspornik: linie i łuki łączą się w kontury, dubel usunięty, tekst i linia gięcia pominięte', () => {
  const d = loadDxf(sample('wspornik-w01.dxf'));
  assert.equal(d.skipped.TEXT, 1);
  assert.deepEqual(auxLayers(d.layers), ['GIECIE']);
  assert.equal(analyze(d.paths).open.length, 1); // linia gięcia, gdyby ją liczyć
  const a = analyze(cutPaths(d));
  assert.equal(a.removedDuplicates, 1);
  assert.equal(a.open.length, 0);
  assert.equal(a.parts.length, 1);
  assert.equal(a.holes.length, 6); // fasolka + 4 × Ø8,5 + Ø4
  // obrys: 160×90 z R10, z wycięciem 50×25: 2·(160+90) − 8R + 2πR + 2·25
  const outer = 2 * (160 + 90) - 8 * 10 + 2 * Math.PI * 10 + 2 * 25;
  const slot = 2 * 40 + 2 * Math.PI * 5;
  const holes = 4 * Math.PI * 8.5 + Math.PI * 4;
  near(a.cutLength, outer + slot + holes, 1e-6);
});

test('tabliczka: polilinia z łukami (bulge), bloki INSERT', () => {
  const a = analyze(loadDxf(sample('tabliczka-300.dxf')).paths);
  assert.equal(a.parts.length, 1);
  assert.equal(a.holes.length, 6); // 4 otwory z bloku + gwiazda + okno
  const outer = 2 * (300 + 120) - 8 * 8 + 2 * Math.PI * 8;
  const outerC = a.parts[0];
  near(outerC.length, outer, 1e-3); // bulge w pliku zapisany z 6 miejscami po przecinku
  const blockHoles = a.holes.filter((h) => h.isCircle);
  assert.equal(blockHoles.length, 4);
  near(blockHoles[0].circleD, 6.5, 1e-9);
  const oval = a.holes.find((h) => Math.abs(h.bbox.w - 120) < 0.01);
  near(oval.length, 2 * 90 + Math.PI * 30, 1e-6);
});

test('jednostki: cale przeliczane na mm, ręczne nadpisanie', () => {
  const text = dxf([LINE(0, 0, 1, 0)], '9\n$INSUNITS\n70\n1\n');
  near(loadDxf(text).paths[0].length, 25.4);
  near(loadDxf(text, { units: 1 }).paths[0].length, 1);
});

test('łuk w odwróconym OCS (Z = −1) jest odbity względem osi X', () => {
  const arc = [[0, 'ARC'], [8, '0'], [10, 10], [20, 0], [40, 5], [50, 0], [51, 90], [210, 0], [220, 0], [230, -1]];
  const p = loadDxf(dxf([arc])).paths[0];
  // środek (10, 0) -> (-10, 0), punkt startowy (15, 0) -> (-15, 0)
  near(p.points[0][0], -15, 1e-9);
  near(p.points[0][1], 0, 1e-9);
  near(p.length, Math.PI * 5 / 2, 1e-9);
  assert.ok(p.points.every(([x]) => x <= -9.99));
});

test('LWPOLYLINE z bulge = 1 to okrąg; open chain przez odwrócone odcinki', () => {
  const lw = [[0, 'LWPOLYLINE'], [8, '0'], [90, 2], [70, 1], [10, 0], [20, 0], [42, 1], [10, 10], [20, 0], [42, 1]];
  const a = analyze(loadDxf(dxf([lw])).paths);
  near(a.cutLength, Math.PI * 10, 1e-9);
  near(a.netArea, Math.PI * 25, 1e-9);
  // kwadrat z 4 linii o przypadkowych kierunkach
  const sq = [LINE(0, 0, 10, 0), LINE(10, 10, 10, 0), LINE(10, 10, 0, 10), LINE(0, 0, 0, 10)];
  const b = analyze(loadDxf(dxf(sq)).paths);
  assert.equal(b.contours.length, 1);
  assert.ok(b.contours[0].closed);
  near(b.netArea, 100, 1e-9);
});

test('otwarty kontur i szczelina > tolerancji', () => {
  const a = analyze(loadDxf(dxf([LINE(0, 0, 10, 0), LINE(10, 0, 10, 10), LINE(10, 10, 0, 10), LINE(0, 10, 0, 0.2)])).paths);
  assert.equal(a.open.length, 1);
  assert.equal(a.parts.length, 0);
  assert.equal(a.pierces, 1);
});

test('wyspa w otworze to osobny detal', () => {
  const a = analyze(loadDxf(dxf([CIRCLE(0, 0, 50), CIRCLE(0, 0, 30), CIRCLE(0, 0, 10)])).paths);
  assert.equal(a.parts.length, 2);
  assert.equal(a.holes.length, 1);
  near(a.netArea, Math.PI * (2500 - 900 + 100), 1e-6);
});

test('SPLINE (NURBS) – okrąg wymierny stopnia 2', () => {
  const w = Math.SQRT1_2;
  const ctrl = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
  const weights = [1, w, 1, w, 1, w, 1, w, 1];
  const knots = [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1];
  const e = [[0, 'SPLINE'], [8, '0'], [70, 1], [71, 2], [72, knots.length], [73, ctrl.length],
    ...knots.map((k) => [40, k]), ...weights.map((x) => [41, x]), ...ctrl.flatMap(([x, y]) => [[10, x * 20], [20, y * 20]])];
  const a = analyze(loadDxf(dxf([e])).paths);
  assert.equal(a.parts.length, 1);
  near(a.cutLength, 2 * Math.PI * 20, 0.01);
});

test('ELLIPSE pełna – obwód (Ramanujan)', () => {
  const e = [[0, 'ELLIPSE'], [8, '0'], [10, 0], [20, 0], [11, 50], [21, 0], [40, 0.5], [41, 0], [42, 2 * Math.PI]];
  const a = analyze(loadDxf(dxf([e])).paths);
  const A = 50, B = 25;
  const ram = Math.PI * (3 * (A + B) - Math.sqrt((3 * A + B) * (A + 3 * B)));
  near(a.cutLength, ram, 0.05);
  assert.equal(a.parts.length, 1);
});

test('błędne pliki dają czytelny komunikat', () => {
  assert.throws(() => loadDxf('AC1032 binary dwg bytes'), DxfError);
  assert.throws(() => loadDxf('AutoCAD Binary DXF\r\n...'), /binarny/);
  assert.throws(() => loadDxf('hello world, not a dxf'), DxfError);
});

test('wycena: składniki, rabat, minimum, tryb z dojazdem droższy', () => {
  const a = analyze(loadDxf(sample('kolnierz-200.dxf')).paths);
  const cfg = DEFAULT_CONFIG;
  const q = quote(a, cfg, { materialId: 'S235', t: 4, qty: 10, mode: 'contour' });
  // materiał: (200+3)² mm² × 4 mm × 7,85 g/cm³ × 5,2 zł/kg
  near(q.grossKg, 203 * 203 * 4 * 7.85e-6, 1e-9);
  near(q.materialCost, q.grossKg * 5.2, 1e-9);
  near(q.cutMin, (Math.PI * 392) / 1000 / 4.2, 1e-9);
  near(q.pierceMin, (10 * 0.6) / 60, 1e-12);
  assert.equal(q.discountPct, 5);
  near(q.net, q.unit * 10 * 0.95 + cfg.setupFee, 1e-9);
  near(q.gross, q.net * 1.23, 1e-9);
  const lead = quote(a, cfg, { materialId: 'S235', t: 4, qty: 10, mode: 'lead' });
  assert.ok(lead.unit > q.unit);
  near(lead.cutLengthMm - q.cutLengthMm, 10 * cfg.leadInLength, 1e-9);
  const one = quote(a, cfg, { materialId: 'S235', t: 1, qty: 1, mode: 'contour' });
  assert.ok(one.minApplied);
  near(one.net, cfg.minOrder, 1e-9);
});

test('małe otwory: ostrzeżenie, gdy otwór < grubość', () => {
  const a = analyze(cutPaths(loadDxf(sample('wspornik-w01.dxf'))));
  assert.equal(quote(a, DEFAULT_CONFIG, { materialId: 'S235', t: 4, qty: 1, mode: 'contour' }).smallHoles.length, 0);
  assert.equal(quote(a, DEFAULT_CONFIG, { materialId: 'S235', t: 5, qty: 1, mode: 'contour' }).smallHoles.length, 1);
  assert.equal(quote(a, DEFAULT_CONFIG, { materialId: 'S235', t: 10, qty: 1, mode: 'contour' }).smallHoles.length, 5);
});

test('rozkład na arkuszu i walidacja cennika', () => {
  assert.equal(partsPerSheet(200, 200, { w: 3000, h: 1500 }, 3), 14 * 7);
  assert.equal(partsPerSheet(1600, 100, { w: 3000, h: 1500 }, 0), 15);
  assert.equal(partsPerSheet(3100, 100, { w: 3000, h: 1500 }, 0), 0);
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, machineRatePerHour: -5 }), /stawka|machineRate/i);
  assert.throws(() => validateConfig({ ...DEFAULT_CONFIG, materials: [] }), /materiał/i);
});

test('dojazd: w otworze do środka, przy obrysie na zewnątrz', () => {
  const a = analyze(loadDxf(dxf([CIRCLE(0, 0, 50), CIRCLE(0, 0, 10)])).paths);
  const hole = a.holes[0], outer = a.parts[0];
  const ph = piercePoint(hole, 3), po = piercePoint(outer, 3);
  assert.ok(Math.hypot(...ph.pierce) < 10);
  assert.ok(Math.hypot(...po.pierce) > 50);
  near(Math.hypot(...po.pierce), 53, 0.01);
});

test('tryb „dojazd tylko w otworach”: dłuższe cięcie o dojazdy w otworach, ten sam materiał', () => {
  const a = analyze(loadDxf(sample('kolnierz-200.dxf')).paths);
  const sel = { materialId: 'S235', t: 4, qty: 1 };
  const c = quote(a, DEFAULT_CONFIG, { ...sel, mode: 'contour' });
  const h = quote(a, DEFAULT_CONFIG, { ...sel, mode: 'holes' });
  const l = quote(a, DEFAULT_CONFIG, { ...sel, mode: 'lead' });
  near(h.cutLengthMm - c.cutLengthMm, 9 * DEFAULT_CONFIG.leadInLength, 1e-9); // 9 otworów, obrys bez dojazdu
  assert.equal(h.leadCount, 9);
  assert.equal(h.leads[a.contours.indexOf(a.parts[0])], 0);
  near(h.grossKg, c.grossKg, 1e-12);
  assert.equal(h.spacing, c.spacing);
  assert.ok(l.grossKg > c.grossKg && l.spacing === c.spacing + DEFAULT_CONFIG.leadInLength);
  assert.ok(c.unit < h.unit && h.unit < l.unit);
  // bez dojazdów
  assert.equal(c.leadCount, 0);
});

test('materiał powierzony: wycena samego cięcia', () => {
  const a = analyze(loadDxf(sample('kolnierz-200.dxf')).paths);
  const sel = { materialId: 'S235', t: 4, qty: 5, mode: 'contour' };
  const q = quote(a, DEFAULT_CONFIG, sel);
  const own = quote(a, DEFAULT_CONFIG, { ...sel, ownMaterial: true });
  assert.equal(own.materialCost, 0);
  assert.ok(own.ownMaterial);
  near(own.unit, q.cutCost + q.pierceCost, 1e-9);
  near(q.unit - own.unit, q.materialCost, 1e-9);
});

test('rozkład na arkuszu: obrót o 90°, kolumny × wiersze', () => {
  const s = { w: 3000, h: 1500 };
  const a = sheetLayout(200, 200, s, 3);
  assert.deepEqual([a.cols, a.rows, a.count, a.rotated], [14, 7, 98, false]);
  const b = sheetLayout(100, 1600, s, 0); // pionowy pas wejdzie tylko po obrocie
  assert.equal(b.rotated, true);
  assert.equal(b.count, 15);
  assert.ok(b.cols * (1600) <= s.w && b.rows * 100 <= s.h);
});

test('warstwy pomocnicze: rozpoznanie po nazwie, nie wyłącza wszystkiego', () => {
  const m = (names) => new Map(names.map((n) => [n, 1]));
  assert.deepEqual(auxLayers(m(['0', 'CIECIE', 'WYMIARY', 'Gięcie', 'DIM', 'Defpoints'])).sort(), ['DIM', 'Defpoints', 'Gięcie', 'WYMIARY']);
  assert.deepEqual(auxLayers(m(['0', 'KONTUR', 'Laser'])), []);
  assert.deepEqual(auxLayers(m(['WYMIARY'])), []); // jedyna warstwa: nie wyłączamy
});
