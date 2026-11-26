import { loadDxf, DxfError, auxLayers } from './dxf.js';
import { analyze, piercePoint } from './geometry.js';
import { DEFAULT_CONFIG, cloneConfig, validateConfig, quote } from './pricing.js';

const $ = (s) => document.querySelector(s);
const SVG_NS = 'http://www.w3.org/2000/svg';
const STORE_KEY = 'kalkulator-dxf.cennik.v1';
const MAX_FILE = 25 * 1024 * 1024;

const nf = (d) => new Intl.NumberFormat('pl-PL', { minimumFractionDigits: d, maximumFractionDigits: d });
const fmt = (n, d = 0) => nf(d).format(n);
const zl = (n) => `${fmt(n, 2)} zł`;
const mm = (n) => `${fmt(n, n < 100 ? 1 : 0)} mm`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function minSec(min) {
  const s = Math.round(min * 60);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}
const plural = (n, one, few, many) => {
  const n10 = n % 10, n100 = n % 100;
  if (n === 1) return one;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
  return many;
};
const SKIP_NAMES = { TEXT: 'napisy', MTEXT: 'napisy', DIMENSION: 'wymiary', HATCH: 'kreskowanie', POINT: 'punkty', LEADER: 'odnośniki', MLEADER: 'odnośniki', SOLID: 'wypełnienia', '3DFACE': 'powierzchnie 3D', IMAGE: 'obrazy', WIPEOUT: 'maski', RAY: 'półproste', XLINE: 'linie konstrukcyjne', TOLERANCE: 'tolerancje', POLYLINE: 'siatki 3D' };

// ---------- stan ----------
const state = {
  cfg: loadConfig(),
  text: null,
  fileName: '',
  dxf: null,
  layersOff: new Set(),
  autoOff: [], // warstwy pomocnicze wyłączone automatycznie (gięcie, wymiary, opisy…)
  a: null,
  sel: { materialId: 'S235', t: 3, qty: 1, mode: 'contour', units: 'auto', ownMaterial: false },
  view: null, // viewBox {x,y,w,h}
  fit: null,
};

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return validateConfig(JSON.parse(raw));
  } catch { /* uszkodzony zapis – domyślny cennik */ }
  return cloneConfig(DEFAULT_CONFIG);
}

// ---------- wybór materiału ----------
const matSel = $('#material'), thSel = $('#thickness'), qtyIn = $('#qty'), unitsSel = $('#units');

function fillMaterials() {
  const { cfg, sel } = state;
  if (!cfg.materials.some((m) => m.id === sel.materialId)) sel.materialId = cfg.materials[0].id;
  matSel.innerHTML = cfg.materials.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
  matSel.value = sel.materialId;
  fillThicknesses();
  $('#leadOut').textContent = fmt(cfg.leadInLength, cfg.leadInLength % 1 ? 1 : 0);
}
function fillThicknesses() {
  const m = state.cfg.materials.find((x) => x.id === state.sel.materialId);
  const ts = m.thicknesses.map((x) => x.t);
  // zachowaj najbliższą grubość po zmianie materiału
  const t = ts.reduce((best, v) => (Math.abs(v - state.sel.t) < Math.abs(best - state.sel.t) ? v : best), ts[0]);
  state.sel.t = t;
  thSel.innerHTML = ts.map((v) => `<option value="${v}">${fmt(v, v % 1 ? 1 : 0)} mm</option>`).join('');
  thSel.value = String(t);
}

matSel.addEventListener('change', () => { state.sel.materialId = matSel.value; fillThicknesses(); updateQuote(); });
thSel.addEventListener('change', () => { state.sel.t = Number(thSel.value); updateQuote(); });
qtyIn.addEventListener('input', () => {
  const q = Math.floor(Number(qtyIn.value));
  if (q >= 1) { state.sel.qty = Math.min(q, 100000); updateQuote(); }
});
qtyIn.addEventListener('change', () => { qtyIn.value = state.sel.qty; });
unitsSel.addEventListener('change', () => { state.sel.units = unitsSel.value; if (state.text) parseAndShow(state.text, state.fileName, { keepLayers: true }); });
document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', () => {
  state.sel.mode = r.value;
  renderPierces();
  updateQuote();
}));
$('#ownMaterial').addEventListener('change', (e) => { state.sel.ownMaterial = e.target.checked; updateQuote(); });

// ---------- wczytywanie pliku ----------
function showError(msg) {
  const el = $('#error');
  el.textContent = msg;
  el.hidden = !msg;
  clearTimeout(showError.t);
  // gdy w tle jest już poprzedni rysunek, komunikat znika sam
  if (msg && state.a) showError.t = setTimeout(() => { el.hidden = true; }, 7000);
}

async function openFile(file) {
  if (!file) return;
  if (file.size > MAX_FILE) { showError('Plik jest za duży (limit 25 MB).'); return; }
  if (/\.dwg$/i.test(file.name)) { showError('To plik DWG. Zapisz rysunek jako DXF (Plik → Zapisz jako → DXF) i wgraj ponownie.'); return; }
  const text = await file.text();
  setSampleActive(null);
  parseAndShow(text, file.name);
}

async function openSample(name) {
  const res = await fetch(`samples/${name}`);
  if (!res.ok) { showError('Nie udało się pobrać przykładu.'); return; }
  setSampleActive(name);
  parseAndShow(await res.text(), name);
}
function setSampleActive(name) {
  document.querySelectorAll('[data-sample]').forEach((b) => b.setAttribute('aria-current', String(b.dataset.sample === name)));
}

function parseAndShow(text, name, { keepLayers = false } = {}) {
  let dxf;
  try {
    dxf = loadDxf(text, { units: state.sel.units });
  } catch (e) {
    showError(e instanceof DxfError ? e.message : `Nie udało się odczytać pliku: ${e.message}`);
    return;
  }
  if (!dxf.paths.length) {
    showError('W pliku nie ma linii do cięcia (linie, łuki, okręgi, polilinie, splajny).');
    return;
  }
  showError('');
  state.text = text;
  state.fileName = name;
  state.dxf = dxf;
  if (!keepLayers) {
    // warstwy pomocnicze (linie gięcia, wymiary, opisy, ramka) domyślnie nie są liczone jako cięcie
    state.autoOff = auxLayers(dxf.layers);
    state.layersOff = new Set(state.autoOff);
    if (dxf.paths.every((p) => state.layersOff.has(p.layer))) { state.autoOff = []; state.layersOff = new Set(); }
  }
  recompute({ refit: true });
}

function recompute({ refit = false } = {}) {
  const paths = state.dxf.paths.filter((p) => !state.layersOff.has(p.layer));
  state.a = analyze(paths);
  $('#empty').hidden = true;
  $('#toolbar').hidden = false;
  $('#legend').hidden = false;
  $('#result').hidden = false;
  $('#fileName').textContent = state.fileName;
  $('#fileName').title = state.fileName;
  renderLayers();
  renderDrawing(refit);
  updateQuote();
  const hint = $('#hint');
  hint.hidden = false;
  hint.style.opacity = '1';
  clearTimeout(recompute.t);
  recompute.t = setTimeout(() => { hint.style.opacity = '0'; }, 4000);
}

$('#fileInput').addEventListener('change', (e) => { openFile(e.target.files[0]); e.target.value = ''; });
$('#fileInput2').addEventListener('change', (e) => { openFile(e.target.files[0]); e.target.value = ''; });
document.querySelectorAll('[data-sample]').forEach((b) => b.addEventListener('click', () => openSample(b.dataset.sample)));

const viewer = $('#viewer');
let dragDepth = 0;
viewer.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; viewer.classList.add('is-drag'); });
viewer.addEventListener('dragover', (e) => e.preventDefault());
viewer.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; viewer.classList.remove('is-drag'); } });
viewer.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  viewer.classList.remove('is-drag');
  openFile(e.dataTransfer.files[0]);
});

// ---------- rysunek ----------
const svg = $('#view');
const dpath = (pts, closed) => {
  let s = '';
  for (let k = 0; k < pts.length; k++) s += `${k ? 'L' : 'M'}${pts[k][0].toFixed(2)} ${(-pts[k][1]).toFixed(2)}`;
  return closed ? `${s}Z` : s;
};
const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
};

function contourTitle(c) {
  const role = c.role === 'outer' ? 'Kontur zewnętrzny' : c.role === 'hole' ? 'Otwór' : 'Kontur otwarty';
  const size = c.circleD != null ? ` Ø${fmt(c.circleD, 1)} mm` : ` ${fmt(c.bbox.w, 1)} × ${fmt(c.bbox.h, 1)} mm`;
  return `${role}${size} · długość cięcia ${fmt(c.length, 1)} mm · warstwa ${c.layer}`;
}

function renderDrawing(refit) {
  const a = state.a;
  svg.replaceChildren();
  if (!a.bbox) return;
  const span = Math.max(a.bbox.w, a.bbox.h) || 1;
  state.span = span;

  const closed = a.contours.filter((c) => c.closed);
  el('path', { class: 'fill', d: closed.map((c) => dpath(c.points, true)).join('') }, svg);

  const g = el('g', { class: 'contours' }, svg);
  const small = new Set(quoteFor(state.sel.mode).smallHoles);
  for (const c of a.contours) {
    const p = el('path', { class: `c c--${c.role}${small.has(c) ? ' c--warn' : ''}`, d: dpath(c.points, c.closed) }, g);
    el('title', {}, p).textContent = contourTitle(c);
  }

  el('g', { class: 'pierces' }, svg);
  renderPierces();
  renderDims();

  if (refit || !state.view) fitView();
  else applyView();
}

function renderPierces() {
  const g = svg.querySelector('.pierces');
  if (!g || !state.a) return;
  g.replaceChildren();
  const { mode } = state.sel;
  const r = Math.max(state.span * 0.006, 0.4);
  for (const c of state.a.contours) {
    // ta sama reguła co w wycenie (leadsFor): 'holes' = dojazd tylko w otworach, 'lead' = wszędzie
    const withLead = mode === 'lead' || (mode === 'holes' && c.role === 'hole');
    const p = piercePoint(c, withLead ? state.cfg.leadInLength : 0);
    if (p.lead > 0) el('line', { class: 'lead', x1: p.pierce[0], y1: -p.pierce[1], x2: p.start[0], y2: -p.start[1] }, g);
    el('circle', { class: 'pierce', cx: p.pierce[0], cy: -p.pierce[1], r }, g);
  }
}

function renderDims() {
  const { bbox } = state.a;
  const g = el('g', { class: 'dim' }, svg);
  const s = state.span;
  const off = s * 0.06, fs = s * 0.032, tick = s * 0.012;
  const y = -bbox.minY + off; // pod detalem (oś y odwrócona)
  const x = bbox.maxX + off;
  el('line', { x1: bbox.minX, y1: y, x2: bbox.maxX, y2: y }, g);
  el('line', { x1: bbox.minX, y1: y - tick, x2: bbox.minX, y2: y + tick }, g);
  el('line', { x1: bbox.maxX, y1: y - tick, x2: bbox.maxX, y2: y + tick }, g);
  const tw = el('text', { x: (bbox.minX + bbox.maxX) / 2, y: y + fs * 1.25, 'font-size': fs, 'text-anchor': 'middle' }, g);
  tw.textContent = `${fmt(bbox.w, bbox.w < 100 ? 1 : 0)} mm`;
  el('line', { x1: x, y1: -bbox.maxY, x2: x, y2: -bbox.minY }, g);
  el('line', { x1: x - tick, y1: -bbox.maxY, x2: x + tick, y2: -bbox.maxY }, g);
  el('line', { x1: x - tick, y1: -bbox.minY, x2: x + tick, y2: -bbox.minY }, g);
  const cy = -(bbox.minY + bbox.maxY) / 2;
  const th = el('text', { x: x + fs * 0.6, y: cy, 'font-size': fs, 'dominant-baseline': 'middle', transform: `rotate(90 ${x + fs * 0.6} ${cy})`, 'text-anchor': 'middle' }, g);
  th.textContent = `${fmt(bbox.h, bbox.h < 100 ? 1 : 0)} mm`;
}

// ---------- zoom / przesuwanie ----------
function fitView() {
  const { bbox } = state.a;
  const s = state.span;
  const pad = s * 0.14;
  const rect = svg.getBoundingClientRect();
  let x = bbox.minX - pad, y = -bbox.maxY - pad, w = bbox.w + pad * 2 + s * 0.05, h = bbox.h + pad * 2 + s * 0.05;
  // miejsce na pasek narzędzi i legendę
  const topPx = 56, bottomPx = 52;
  const usable = Math.max(rect.height - topPx - bottomPx, rect.height * 0.5);
  const scale = Math.max(w / rect.width, h / usable);
  const vw = rect.width * scale, vh = rect.height * scale;
  x -= (vw - w) / 2;
  y -= (vh - h) / 2 + ((topPx - bottomPx) / 2) * scale;
  state.view = { x, y, w: vw, h: vh };
  applyView();
}
function applyView() {
  const v = state.view;
  svg.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`);
}
function toWorld(clientX, clientY) {
  const r = svg.getBoundingClientRect();
  const v = state.view;
  return [v.x + ((clientX - r.left) / r.width) * v.w, v.y + ((clientY - r.top) / r.height) * v.h];
}
function zoomAt(clientX, clientY, factor) {
  if (!state.view) return;
  const [wx, wy] = toWorld(clientX, clientY);
  const v = state.view;
  const maxW = state.span * 20, minW = state.span * 0.01;
  const nw = Math.min(Math.max(v.w * factor, minW), maxW);
  const f = nw / v.w;
  state.view = { x: wx - (wx - v.x) * f, y: wy - (wy - v.y) * f, w: v.w * f, h: v.h * f };
  applyView();
}
svg.addEventListener('wheel', (e) => {
  if (!state.view) return;
  e.preventDefault();
  zoomAt(e.clientX, e.clientY, Math.exp(e.deltaY * 0.0015));
}, { passive: false });
const pointers = new Map();
let pinchDist = 0;
svg.addEventListener('pointerdown', (e) => {
  if (!state.view) return;
  svg.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
  if (pointers.size === 2) {
    const [p, q] = [...pointers.values()];
    pinchDist = Math.hypot(p[0] - q[0], p[1] - q[1]);
  }
  svg.classList.add('is-panning');
});
svg.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return;
  const prev = pointers.get(e.pointerId);
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
  if (pointers.size === 2) {
    const [p, q] = [...pointers.values()];
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (pinchDist > 0) zoomAt((p[0] + q[0]) / 2, (p[1] + q[1]) / 2, pinchDist / d);
    pinchDist = d;
    return;
  }
  const r = svg.getBoundingClientRect();
  const v = state.view;
  v.x -= ((e.clientX - prev[0]) / r.width) * v.w;
  v.y -= ((e.clientY - prev[1]) / r.height) * v.h;
  applyView();
});
const endPointer = (e) => {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinchDist = 0;
  if (!pointers.size) svg.classList.remove('is-panning');
};
svg.addEventListener('pointerup', endPointer);
svg.addEventListener('pointercancel', endPointer);
svg.addEventListener('dblclick', () => state.a && fitView());
window.addEventListener('resize', () => state.a && fitView());

const toggle = (btn, cls) => btn.addEventListener('click', () => {
  const on = btn.getAttribute('aria-pressed') !== 'true';
  btn.setAttribute('aria-pressed', String(on));
  svg.classList.toggle(cls, !on);
});
toggle($('#piercesBtn'), 'no-pierces');
toggle($('#dimsBtn'), 'no-dims');
$('#fitBtn').addEventListener('click', () => state.a && fitView());

// ---------- warstwy ----------
function renderLayers() {
  const { dxf } = state;
  const box = $('#layers');
  const rows = [...dxf.layers.entries()].sort((a, b) => a[0].localeCompare(b[0], 'pl'))
    .map(([name, n]) => `<label><input type="checkbox" data-layer="${esc(name)}" ${state.layersOff.has(name) ? '' : 'checked'}> ${esc(name)} <span class="muted">(${n} ${plural(n, 'element', 'elementy', 'elementów')})</span></label>`);
  const skipped = Object.entries(dxf.skipped);
  const skipTxt = skipped.length
    ? `<p class="muted">Pominięte (nie są cięte): ${skipped.map(([t, n]) => `${esc(SKIP_NAMES[t] || t)} ×${n}`).join(', ')}.</p>` : '';
  const units = `<p class="muted">Jednostki: ${esc(dxf.unitLabel)}.</p>`;
  box.innerHTML = `<p class="muted">Odznacz warstwy, których nie wycinamy (np. ramka, opisy, linie gięcia).</p>${rows.join('')}${skipTxt}${units}`;
  box.querySelectorAll('[data-layer]').forEach((cb) => cb.addEventListener('change', () => {
    if (cb.checked) state.layersOff.delete(cb.dataset.layer);
    else state.layersOff.add(cb.dataset.layer);
    if (state.dxf.paths.every((p) => state.layersOff.has(p.layer))) {
      cb.checked = true;
      state.layersOff.delete(cb.dataset.layer);
      return;
    }
    recompute();
  }));
}

// ---------- wycena ----------
function quoteFor(mode) {
  return quote(state.a, state.cfg, { ...state.sel, mode });
}

function updateQuote() {
  const a = state.a;
  if (!a) return;
  const q = quoteFor(state.sel.mode);

  $('#unitPrice').textContent = zl(q.unit);
  $('#qtyLabel').textContent = `(${fmt(q.qty)} szt.)`;
  $('#totalNet').textContent = `${zl(q.net)} netto`;
  $('#totalGross').textContent = `${zl(q.gross)} brutto (VAT ${fmt(q.vat)}%)`;

  const tLabel = `${fmt(q.thickness.t, q.thickness.t % 1 ? 1 : 0)} mm`;
  const rows = [
    q.ownMaterial
      ? ['Materiał powierzony', `blacha klienta: ${q.material.name}, ${tLabel} · ${fmt(q.grossKg, 2)} kg z arkusza / szt.`, 0]
      : ['Materiał', `${q.material.name}, ${tLabel} · ${fmt(q.grossKg, 2)} kg z arkusza / szt.`, q.materialCost * q.qty],
    ['Cięcie', `${fmt(q.cutLengthMm / 1000, 2)} m przy ${fmt(q.thickness.speed, 1)} m/min · ${minSec(q.cutMin)} / szt.`, q.cutCost * q.qty],
    ['Wpalenia', `${a.pierces} × ${fmt(q.thickness.pierce, 2)} s / szt.`, q.pierceCost * q.qty],
  ];
  let html = rows.map(([k, sub, v]) => `<tr><td>${k}<span class="sub">${esc(sub)}</span></td><td>${zl(v)}</td></tr>`).join('');
  if (q.discountPct) html += `<tr class="minus"><td>Rabat ilościowy ${fmt(q.discountPct)}%<span class="sub">od ${fmt(state.cfg.discounts.filter((d) => q.qty >= d.qty).pop().qty)} szt.</span></td><td>−${zl(q.discount)}</td></tr>`;
  html += `<tr><td>Przygotowanie programu<span class="sub">jednorazowo na zamówienie</span></td><td>${zl(q.setupFee)}</td></tr>`;
  if (q.minApplied) html += `<tr><td>Minimalna wartość zamówienia<span class="sub">wycena podniesiona do minimum</span></td><td>${zl(q.minOrder)}</td></tr>`;
  $('#breakdown').innerHTML = html;

  const single = a.parts.length === 1;
  const metrics = [
    [single ? 'Wymiary detalu' : 'Wymiary rysunku', `${fmt(a.bbox.w, 1)} × ${fmt(a.bbox.h, 1)} mm`],
    ['Długość cięcia', `${fmt(q.cutLengthMm / 1000, 3)} m`],
    ['Wpalenia', `${a.pierces} (${a.holes.length} ${plural(a.holes.length, 'otwór', 'otwory', 'otworów')})`],
    ['Masa detalu', `${fmt(q.netKg, q.netKg < 1 ? 3 : 2)} kg`],
    ['Czas cięcia / szt.', minSec(q.timeMin)],
    [single ? `Detali na arkuszu ${fmt(state.cfg.sheet.w)}×${fmt(state.cfg.sheet.h)}` : 'Detali w pliku', single ? (q.perSheet ? `${fmt(q.perSheet)} szt. · ${fmt(q.sheets)} ${plural(q.sheets, 'arkusz', 'arkusze', 'arkuszy')}` : 'nie mieści się') : `${a.parts.length}`],
  ];
  $('#metrics').innerHTML = metrics.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');

  // tryb wpalenia: porównanie z pozostałymi wariantami
  $('#modeNote').textContent = modeNote(q);
  renderSheet(q);

  // uwagi
  const notes = [];
  const autoOff = state.autoOff.filter((n) => state.layersOff.has(n));
  if (autoOff.length) notes.push(['info', `Nie liczę ${autoOff.length === 1 ? 'warstwy pomocniczej' : 'warstw pomocniczych'} ${autoOff.map((n) => `„${n}”`).join(', ')} (gięcie, wymiary, opisy nie są cięte). Można ${autoOff.length === 1 ? 'ją' : 'je'} włączyć w „Warstwy i elementy pliku”.`]);
  if (a.parts.length > 1) notes.push(['info', `Plik zawiera ${a.parts.length} osobne detale. Cena dotyczy kompletu, a ilość to liczba kompletów.`]);
  if (!a.parts.length) notes.push(['err', 'Brak zamkniętego konturu zewnętrznego. Sprawdź, czy obrys detalu się domyka.']);
  if (a.open.length) notes.push(['warn', `${a.open.length} ${plural(a.open.length, 'kontur jest otwarty', 'kontury są otwarte', 'konturów jest otwartych')} (przerwa > 0,05 mm). Zaznaczone na czerwono; policzone jako osobne cięcia.`]);
  if (a.removedDuplicates) notes.push(['warn', `Usunięto ${a.removedDuplicates} ${plural(a.removedDuplicates, 'zdublowany element', 'zdublowane elementy', 'zdublowanych elementów')} (linie nałożone na siebie). Bez tego cięcie byłoby policzone podwójnie.`]);
  if (q.smallHoles.length) {
    const n = q.smallHoles.length;
    const h = q.smallHoles.reduce((m, x) => (x.size < m.size ? x : m));
    const one = n === 1;
    notes.push(['warn', `${n} ${plural(n, 'otwór jest mniejszy', 'otwory są mniejsze', 'otworów jest mniejszych')} niż grubość blachy (${one ? '' : 'najmniejszy '}${h.isCircle ? 'Ø' : ''}${fmt(h.size, 1)} mm przy blasze ${fmt(q.thickness.t, q.thickness.t % 1 ? 1 : 0)} mm). Laser może nie wyciąć ${one ? 'go' : 'ich'} czysto: lepiej ${one ? 'go' : 'je'} wiercić albo wybrać cieńszą blachę. Zaznaczono na rysunku.`]);
  }
  if (q.tooBig) notes.push(['err', `Detal nie mieści się na arkuszu ${fmt(state.cfg.sheet.w)} × ${fmt(state.cfg.sheet.h)} mm.`]);
  const texts = (state.dxf.skipped.TEXT || 0) + (state.dxf.skipped.MTEXT || 0);
  if (texts) notes.push(['info', `W pliku ${texts === 1 ? 'jest napis' : `są napisy (${texts})`}: nie jest liczony. Jeśli litery mają być wycięte, zamień je w CAD na krzywe (rozbij / explode).`]);
  if (state.dxf.paperSpace) notes.push(['info', `Pominięto ${state.dxf.paperSpace} ${plural(state.dxf.paperSpace, 'element', 'elementy', 'elementów')} z arkusza wydruku (ramka, tabelka).`]);
  if (state.dxf.insunits == null && state.sel.units === 'auto' && (a.bbox.w > 4000 || Math.max(a.bbox.w, a.bbox.h) < 3)) notes.push(['warn', 'Plik nie zapisuje jednostek, a wymiary wyglądają nietypowo. Sprawdź „Jednostki rysunku”.']);
  if (state.dxf.unitFactor !== 1 && state.sel.units === 'auto') notes.push(['info', `Rysunek jest w jednostkach: ${state.dxf.unitLabel}. Wymiary przeliczono na mm.`]);
  for (const w of state.dxf.warnings) notes.push(['warn', w]);
  $('#notes').innerHTML = notes.map(([k, t]) => `<li class="${k}">${esc(t)}</li>`).join('');

  // zaznacz małe otwory na rysunku
  const small = new Set(q.smallHoles);
  svg.querySelectorAll('.contours path').forEach((p, i) => p.classList.toggle('c--warn', small.has(a.contours[i])));
}

const MODE_LABEL = {
  contour: () => 'w linii krawędzi, bez dojazdów',
  holes: (L) => `obrys na krawędzi, otwory z dojazdem ${L} mm od środka`,
  lead: (L) => `z dojazdem ${L} mm przy każdym wpaleniu`,
};

function modeNote(q) {
  const L = fmt(state.cfg.leadInLength, state.cfg.leadInLength % 1 ? 1 : 0);
  const base = state.sel.mode === 'contour' ? q : quoteFor('contour');
  const diff = (x) => {
    const d = x.unit - base.unit;
    return `${d >= 0 ? '+' : '−'}${zl(Math.abs(d))} / szt.`;
  };
  const matPct = (x) => (base.grossKg > 0 ? ((x.grossKg - base.grossKg) / base.grossKg) * 100 : 0);
  if (state.sel.mode === 'contour') {
    const h = quoteFor('holes'), l = quoteFor('lead');
    const holesTxt = state.a.holes.length ? `Dojazd tylko w otworach: ${diff(h)}, arkusz bez zmian.` : '';
    return `Wpalenie w linii krawędzi: detale stoją ciaśniej (odstęp ${fmt(q.spacing)} mm). ${holesTxt} Dojazd wszędzie: ${diff(l)}, materiał +${fmt(matPct(l), 1)}%.`.replace(/\s+/g, ' ').trim();
  }
  if (state.sel.mode === 'holes') {
    return `Obrys wpalany na krawędzi, bez dojazdu z zewnątrz. Otwory mają dojazd ${L} mm od środka, w odpadzie, więc arkusz zużywa się tak samo (odstęp ${fmt(q.spacing)} mm). Względem wariantu bez dojazdów: ${diff(q)}`;
  }
  return `Dojazd ${L} mm przy każdym wpaleniu (w otworach od środka, przy obrysie z zewnątrz), więc odstęp między detalami rośnie do ${fmt(q.spacing)} mm. Materiał +${fmt(matPct(q), 1)}%, względem wariantu bez dojazdów: ${diff(q)}`;
}

// ---------- rozkład na arkuszu ----------
function renderSheet(q) {
  const box = $('#sheetBox');
  const a = state.a;
  const lay = q.layout;
  if (!lay || !lay.count || a.parts.length !== 1) { box.hidden = true; return; }
  box.hidden = false;
  const { sheet } = state.cfg;
  const pb = a.partBoxes[0];
  const s = q.spacing;
  const w = lay.rotated ? pb.h : pb.w, h = lay.rotated ? pb.w : pb.h;
  const px = w + s, py = h + s;
  // kształt detalu w komórce siatki (oś y w dół, ewentualnie obrót o 90°)
  const { minX, maxY } = a.parts[0].bbox;
  const map = ([x, y]) => {
    const u = x - minX, v = maxY - y;
    return lay.rotated ? [v, pb.w - u] : [u, v];
  };
  const d = a.contours.filter((c) => c.closed).map((c) => {
    const pts = c.points.map(map);
    return pts.map((p, k) => `${k ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('') + 'Z';
  }).join('');
  const shown = Math.min(q.qty, lay.count);
  const fullRows = Math.floor(shown / lay.cols), rest = shown % lay.cols;
  const pattern = (id, cls) => `<pattern id="${id}" width="${px}" height="${py}" patternUnits="userSpaceOnUse"><path class="${cls}" d="${d}" fill-rule="evenodd"/></pattern>`;
  const v = $('#sheetView');
  v.setAttribute('viewBox', `0 0 ${sheet.w} ${sheet.h}`);
  v.innerHTML = `<defs>${pattern('patFree', 's-part-free')}${pattern('patUsed', 's-part-used')}</defs>
    <rect class="s-sheet" x="0" y="0" width="${sheet.w}" height="${sheet.h}"/>
    <rect fill="url(#patFree)" x="0" y="0" width="${lay.cols * px}" height="${lay.rows * py}"/>
    ${fullRows ? `<rect fill="url(#patUsed)" x="0" y="0" width="${lay.cols * px}" height="${fullRows * py}"/>` : ''}
    ${rest ? `<rect fill="url(#patUsed)" x="0" y="${fullRows * py}" width="${rest * px}" height="${py}"/>` : ''}`;
  const util = (lay.count * Math.max(0, a.netArea)) / (sheet.w * sheet.h) * 100;
  const order = q.qty <= lay.count
    ? `Zamówienie (${fmt(q.qty)} szt.) zaznaczone kolorem.`
    : `Zamówienie ${fmt(q.qty)} szt. = ${fmt(q.sheets)} ${plural(q.sheets, 'arkusz', 'arkusze', 'arkuszy')}.`;
  $('#sheetCap').textContent = `Uproszczony rozkład na arkuszu ${fmt(sheet.w)} × ${fmt(sheet.h)} mm: ${fmt(lay.count)} szt. (${lay.cols} × ${lay.rows}${lay.rotated ? ', detal obrócony o 90°' : ''}), odstęp ${fmt(s)} mm, wykorzystanie arkusza ${fmt(util, 0)}%. ${order} Program do nestingu ułoży detale ciaśniej.`;
}

function summaryText() {
  const a = state.a;
  const q = quoteFor(state.sel.mode);
  const L = fmt(state.cfg.leadInLength, state.cfg.leadInLength % 1 ? 1 : 0);
  return [
    `Plik: ${state.fileName}`,
    `Materiał: ${q.material.name}, grubość ${fmt(q.thickness.t, 1)} mm${q.ownMaterial ? ' (materiał powierzony, wycena samego cięcia)' : ''}`,
    `Wymiary: ${fmt(a.bbox.w, 1)} × ${fmt(a.bbox.h, 1)} mm, detali w pliku: ${a.parts.length}`,
    `Długość cięcia: ${fmt(q.cutLengthMm / 1000, 3)} m, wpalenia: ${a.pierces}, czas: ${minSec(q.timeMin)} / szt.`,
    `Wpalenie: ${MODE_LABEL[state.sel.mode](L)}`,
    `Ilość: ${q.qty} szt.`,
    `Cena: ${zl(q.unit)} netto / szt., razem ${zl(q.net)} netto (${zl(q.gross)} brutto)`,
    'Wycena orientacyjna, ostateczna po weryfikacji pliku.',
  ].join('\n');
}

$('#copyBtn').addEventListener('click', async () => {
  const btn = $('#copyBtn');
  try {
    await navigator.clipboard.writeText(summaryText());
    btn.textContent = 'Skopiowano ✓';
  } catch {
    btn.textContent = 'Nie udało się skopiować';
  }
  setTimeout(() => { btn.textContent = 'Kopiuj wycenę'; }, 1800);
});

// ---------- zapytanie ----------
const inq = $('#inquiry');
$('#askBtn').addEventListener('click', () => {
  $('#inqSummary').textContent = summaryText();
  $('#inqOk').hidden = true;
  inq.showModal();
});
$('#inqClose').addEventListener('click', () => inq.close());
$('#inqForm').addEventListener('submit', (e) => {
  e.preventDefault();
  $('#inqOk').hidden = false;
});

// ---------- panel cennika ----------
const admin = $('#admin');
let draft = null;

function numField(label, path, value, step = 'any') {
  return `<div class="field"><label>${label}</label><input type="number" min="0" step="${step}" data-path="${path}" value="${value}"></div>`;
}

function renderAdmin() {
  const c = draft;
  let html = `<div class="cfg-grid">
    ${numField('Stawka lasera (zł/h)', 'machineRatePerHour', c.machineRatePerHour)}
    ${numField('Przygotowanie (zł)', 'setupFee', c.setupFee)}
    ${numField('Min. zamówienie (zł)', 'minOrder', c.minOrder)}
    ${numField('VAT (%)', 'vat', c.vat)}
    ${numField('Odstęp detali (mm)', 'partSpacing', c.partSpacing)}
    ${numField('Dojazd (mm)', 'leadInLength', c.leadInLength)}
    ${numField('Arkusz – długość (mm)', 'sheet.w', c.sheet.w)}
    ${numField('Arkusz – szerokość (mm)', 'sheet.h', c.sheet.h)}
  </div>`;
  html += `<div class="cfg-section"><h3>Rabaty ilościowe</h3><table class="cfg-table"><tr><th>od sztuk</th><th>rabat %</th><th></th></tr>
    ${c.discounts.map((d, i) => `<tr><td><input type="number" min="1" step="1" data-path="discounts.${i}.qty" value="${d.qty}"></td><td><input type="number" min="0" max="90" step="any" data-path="discounts.${i}.pct" value="${d.pct}"></td><td><button type="button" class="icon-btn" data-del="discounts.${i}" aria-label="Usuń rabat">×</button></td></tr>`).join('')}
    </table><button type="button" class="add-btn" data-add="discount">+ próg rabatu</button></div>`;
  c.materials.forEach((m, mi) => {
    html += `<div class="cfg-section"><h3>${esc(m.name)} ${c.materials.length > 1 ? `<button type="button" class="icon-btn" data-del="materials.${mi}" aria-label="Usuń materiał">×</button>` : ''}</h3>
      <div class="cfg-mat">
        <div class="field"><label>Nazwa</label><input data-path="materials.${mi}.name" data-type="text" value="${esc(m.name)}"></div>
        ${numField('Cena (zł/kg)', `materials.${mi}.pricePerKg`, m.pricePerKg)}
        ${numField('Gęstość (g/cm³)', `materials.${mi}.density`, m.density)}
        ${numField('Min. otwór (× grubość)', `materials.${mi}.minHoleFactor`, m.minHoleFactor)}
      </div>
      <table class="cfg-table"><tr><th>grubość (mm)</th><th>prędkość cięcia (m/min)</th><th>czas wpalenia (s)</th><th></th></tr>
      ${m.thicknesses.map((t, ti) => `<tr>
        <td><input type="number" min="0.1" step="any" data-path="materials.${mi}.thicknesses.${ti}.t" value="${t.t}"></td>
        <td><input type="number" min="0.01" step="any" data-path="materials.${mi}.thicknesses.${ti}.speed" value="${t.speed}"></td>
        <td><input type="number" min="0" step="any" data-path="materials.${mi}.thicknesses.${ti}.pierce" value="${t.pierce}"></td>
        <td>${m.thicknesses.length > 1 ? `<button type="button" class="icon-btn" data-del="materials.${mi}.thicknesses.${ti}" aria-label="Usuń grubość">×</button>` : ''}</td></tr>`).join('')}
      </table><button type="button" class="add-btn" data-add="thickness" data-mi="${mi}">+ grubość</button></div>`;
  });
  html += '<div class="cfg-section"><button type="button" class="add-btn" data-add="material">+ materiał</button></div>';
  $('#adminBody').innerHTML = html;
}

$('#adminBody').addEventListener('input', (e) => {
  const p = e.target.dataset.path;
  if (!p) return;
  const keys = p.split('.');
  const last = keys.pop();
  const parent = keys.reduce((o, k) => o[k], draft);
  parent[last] = e.target.dataset.type === 'text' ? e.target.value : Number(e.target.value);
});
$('#adminBody').addEventListener('click', (e) => {
  const del = e.target.dataset.del;
  const add = e.target.dataset.add;
  if (del) {
    const keys = del.split('.');
    const idx = Number(keys.pop());
    keys.reduce((o, k) => o[k], draft).splice(idx, 1);
    renderAdmin();
  } else if (add === 'discount') {
    const last = draft.discounts[draft.discounts.length - 1];
    draft.discounts.push({ qty: last ? last.qty * 2 : 10, pct: last ? last.pct + 5 : 5 });
    renderAdmin();
  } else if (add === 'thickness') {
    const ts = draft.materials[Number(e.target.dataset.mi)].thicknesses;
    const last = ts[ts.length - 1];
    ts.push({ t: last.t + 2, speed: +(last.speed * 0.7).toFixed(2), pierce: +(last.pierce * 1.4).toFixed(2) });
    renderAdmin();
  } else if (add === 'material') {
    draft.materials.push({ id: `M${Date.now().toString(36)}`, name: 'Nowy materiał', density: 7.85, pricePerKg: 6, minHoleFactor: 1, thicknesses: [{ t: 2, speed: 10, pierce: 0.2 }] });
    renderAdmin();
  }
});

function applyConfig(cfg) {
  state.cfg = cfg;
  localStorage.setItem(STORE_KEY, JSON.stringify(cfg));
  fillMaterials();
  if (state.a) { renderPierces(); updateQuote(); }
}

$('#adminBtn').addEventListener('click', () => {
  draft = cloneConfig(state.cfg);
  $('#adminError').hidden = true;
  renderAdmin();
  admin.showModal();
});
$('#cfgSave').addEventListener('click', () => {
  try {
    applyConfig(validateConfig(draft));
    admin.close();
  } catch (err) {
    $('#adminError').textContent = err.message;
    $('#adminError').hidden = false;
  }
});
$('#cfgReset').addEventListener('click', () => {
  draft = cloneConfig(DEFAULT_CONFIG);
  renderAdmin();
});
$('#cfgExport').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'cennik-laser.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('#cfgImport').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    draft = validateConfig(JSON.parse(await f.text()));
    $('#adminError').hidden = true;
    renderAdmin();
  } catch (err) {
    $('#adminError').textContent = `Nie udało się wczytać cennika: ${err.message}`;
    $('#adminError').hidden = false;
  }
});

// ---------- start ----------
fillMaterials();
const params = new URLSearchParams(location.search);
if (/^[\w-]+\.dxf$/.test(params.get('sample') || '')) openSample(params.get('sample'));
