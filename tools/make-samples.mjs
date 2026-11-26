// Generuje przykładowe pliki DXF (ASCII DXF, format R12): node tools/make-samples.mjs
import { writeFile, mkdir } from 'node:fs/promises';

const BULGE_90 = Math.tan(Math.PI / 8); // łuk 90°
const f = (n) => (Math.abs(n) < 1e-12 ? 0 : +n.toFixed(6));

class Dxf {
  constructor() { this.ents = []; this.blocks = []; }
  _e(target, type, layer, pairs) {
    target.push(`0\n${type}\n8\n${layer}\n` + pairs.map(([c, v]) => `${c}\n${typeof v === 'number' ? f(v) : v}`).join('\n'));
  }
  line(a, b, layer = 'CIECIE', t = this.ents) { this._e(t, 'LINE', layer, [[10, a[0]], [20, a[1]], [30, 0], [11, b[0]], [21, b[1]], [31, 0]]); }
  circle(c, r, layer = 'CIECIE', t = this.ents) { this._e(t, 'CIRCLE', layer, [[10, c[0]], [20, c[1]], [30, 0], [40, r]]); }
  arc(c, r, a0, a1, layer = 'CIECIE', t = this.ents) { this._e(t, 'ARC', layer, [[10, c[0]], [20, c[1]], [30, 0], [40, r], [50, a0], [51, a1]]); }
  text(p, h, s, layer = 'OPISY') { this._e(this.ents, 'TEXT', layer, [[10, p[0]], [20, p[1]], [30, 0], [40, h], [1, s]]); }
  // verts: [[x, y, bulge?], ...]
  polyline(verts, closed, layer = 'CIECIE', t = this.ents) {
    this._e(t, 'POLYLINE', layer, [[66, 1], [10, 0], [20, 0], [30, 0], [70, closed ? 1 : 0]]);
    for (const [x, y, b = 0] of verts) {
      const pairs = [[10, x], [20, y], [30, 0]];
      if (b) pairs.push([42, b]);
      this._e(t, 'VERTEX', layer, pairs);
    }
    t.push('0\nSEQEND\n8\n' + layer);
  }
  block(name, build) {
    const list = [];
    build(list);
    this.blocks.push(`0\nBLOCK\n8\n0\n2\n${name}\n70\n0\n10\n0\n20\n0\n30\n0\n3\n${name}\n${list.join('\n')}\n0\nENDBLK\n8\n0`);
  }
  insert(name, p, rot = 0, layer = 'CIECIE') { this._e(this.ents, 'INSERT', layer, [[2, name], [10, p[0]], [20, p[1]], [30, 0], [50, rot]]); }
  toString() {
    const head = '0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n9\n$INSUNITS\n70\n4\n0\nENDSEC';
    const blocks = this.blocks.length ? `\n0\nSECTION\n2\nBLOCKS\n${this.blocks.join('\n')}\n0\nENDSEC` : '';
    return `${head}${blocks}\n0\nSECTION\n2\nENTITIES\n${this.ents.join('\n')}\n0\nENDSEC\n0\nEOF\n`;
  }
}

// 1. Kołnierz Ø200: otwór Ø80, 8 otworów Ø14 na średnicy 150
function kolnierz() {
  const d = new Dxf();
  d.circle([0, 0], 100);
  d.circle([0, 0], 40);
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4 + Math.PI / 8;
    d.circle([75 * Math.cos(a), 75 * Math.sin(a)], 7);
  }
  return d;
}

// 2. Wspornik 160×90: obrys z osobnych linii i łuków (jak z typowego eksportu), fasolka 40×10,
//    4 otwory Ø8,5, otwór Ø4, jedna linia zdublowana, linia gięcia i opis tekstowy na osobnych warstwach
function wspornik() {
  const d = new Dxf();
  const W = 160, H = 90, R = 10;
  d.line([R, 0], [W - R, 0]);
  d.line([R, 0], [W - R, 0]); // dubel
  d.arc([W - R, R], R, 270, 360);
  d.line([W, R], [W, H - R]);
  d.arc([W - R, H - R], R, 0, 90);
  // wycięcie od góry 50×25
  d.line([W - R, H], [105, H]);
  d.line([105, H], [105, H - 25]);
  d.line([105, H - 25], [55, H - 25]);
  d.line([55, H - 25], [55, H]);
  d.line([55, H], [R, H]);
  d.arc([R, H - R], R, 90, 180);
  d.line([0, H - R], [0, R]);
  d.arc([R, R], R, 180, 270);
  // fasolka (owalny otwór) 40×10
  d.line([60, 25], [100, 25]);
  d.arc([100, 30], 5, 270, 90);
  d.line([100, 35], [60, 35]);
  d.arc([60, 30], 5, 90, 270);
  for (const [x, y] of [[15, 15], [145, 15], [15, 75], [145, 75]]) d.circle([x, y], 4.25);
  d.circle([130, 45], 2);
  d.line([0, 50], [W, 50], 'GIECIE'); // linia gięcia: nie jest cięta, warstwa domyślnie wyłączona
  d.text([0, -12], 5, 'WSPORNIK W-01  S235  t=4');
  return d;
}

// 3. Tabliczka 300×120 z zaokrąglonymi narożnikami (polilinia z łukami), otwory montażowe
//    jako blok wstawiony 4 razy, gwiazda i owalne okno (polilinia z półokręgami)
function tabliczka() {
  const d = new Dxf();
  const W = 300, H = 120, R = 8, b = BULGE_90;
  d.polyline([
    [R, 0], [W - R, 0, b], [W, R], [W, H - R, b], [W - R, H], [R, H, b], [0, H - R], [0, R, b],
  ], true);
  d.block('OTWOR_M6', (t) => d.circle([0, 0], 3.25, 'CIECIE', t));
  for (const p of [[15, 15], [W - 15, 15], [W - 15, H - 15], [15, H - 15]]) d.insert('OTWOR_M6', p);
  // gwiazda 5-ramienna
  const star = [];
  for (let k = 0; k < 10; k++) {
    const r = k % 2 === 0 ? 35 : 14;
    const a = Math.PI / 2 + (k * Math.PI) / 5;
    star.push([70 + r * Math.cos(a), 60 + r * Math.sin(a)]);
  }
  d.polyline(star, true);
  // owalne okno 120×30 (dwa półokręgi: bulge = 1)
  d.polyline([[150, 45, 0], [240, 45, 1], [240, 75, 0], [150, 75, 1]], true);
  return d;
}

await mkdir(new URL('../samples/', import.meta.url), { recursive: true });
for (const [name, d] of [['kolnierz-200.dxf', kolnierz()], ['wspornik-w01.dxf', wspornik()], ['tabliczka-300.dxf', tabliczka()]]) {
  await writeFile(new URL(`../samples/${name}`, import.meta.url), d.toString().replace(/\n/g, '\r\n'));
  console.log('zapisano samples/' + name);
}
