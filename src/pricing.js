// Wycena cięcia laserowego. Wszystkie stawki są PRZYKŁADOWE i do edycji w panelu firmy.
// Model: czas maszyny (długość / prędkość + wpalenia × czas wpalenia) × stawka godzinowa
//        + materiał (prostokąt opisany na detalu z odstępem) × cena za kg
//        + przygotowanie programu (jednorazowo), rabat ilościowy, minimalna wartość zamówienia.
// Tryby wpalenia: 'contour' – na krawędzi, bez dojazdów; 'holes' – obrys na krawędzi, otwory z dojazdem
// od środka (w odpadzie, nie zabiera arkusza); 'lead' – dojazd wszędzie (obrys z zewnątrz, więc większy odstęp).

import { piercePoint } from './geometry.js';

export const DEFAULT_CONFIG = {
  version: 1,
  machineRatePerHour: 300, // zł netto / h pracy lasera
  setupFee: 50, // zł netto, przygotowanie programu (raz na zamówienie)
  minOrder: 100, // zł netto
  vat: 23, // %
  partSpacing: 3, // mm odstępu między detalami na arkuszu
  leadInLength: 3, // mm, długość dojazdu w trybie „z dojazdem”
  sheet: { w: 3000, h: 1500 }, // mm, format arkusza
  discounts: [
    { qty: 10, pct: 5 },
    { qty: 50, pct: 10 },
    { qty: 200, pct: 15 },
  ],
  materials: [
    {
      id: 'S235', name: 'Stal czarna S235', density: 7.85, pricePerKg: 5.2, minHoleFactor: 1,
      thicknesses: [
        { t: 1, speed: 22, pierce: 0.1 }, { t: 1.5, speed: 16, pierce: 0.15 }, { t: 2, speed: 11, pierce: 0.2 },
        { t: 3, speed: 5.5, pierce: 0.4 }, { t: 4, speed: 4.2, pierce: 0.6 }, { t: 5, speed: 3.4, pierce: 0.8 },
        { t: 6, speed: 2.8, pierce: 1 }, { t: 8, speed: 2.1, pierce: 1.5 }, { t: 10, speed: 1.6, pierce: 2 },
        { t: 12, speed: 1.2, pierce: 2.8 }, { t: 15, speed: 0.9, pierce: 3.5 },
      ],
    },
    {
      id: 'INOX', name: 'Stal nierdzewna 1.4301', density: 7.9, pricePerKg: 17, minHoleFactor: 1,
      thicknesses: [
        { t: 1, speed: 24, pierce: 0.1 }, { t: 1.5, speed: 16, pierce: 0.15 }, { t: 2, speed: 11, pierce: 0.2 },
        { t: 3, speed: 5, pierce: 0.4 }, { t: 4, speed: 3, pierce: 0.6 }, { t: 5, speed: 2, pierce: 0.9 },
        { t: 6, speed: 1.4, pierce: 1.2 }, { t: 8, speed: 0.8, pierce: 1.8 },
      ],
    },
    {
      id: 'ALU', name: 'Aluminium PA11 (5754)', density: 2.68, pricePerKg: 21, minHoleFactor: 1,
      thicknesses: [
        { t: 1, speed: 22, pierce: 0.1 }, { t: 1.5, speed: 16, pierce: 0.15 }, { t: 2, speed: 10, pierce: 0.2 },
        { t: 3, speed: 6, pierce: 0.35 }, { t: 4, speed: 3.5, pierce: 0.5 }, { t: 5, speed: 2.4, pierce: 0.8 },
        { t: 6, speed: 1.6, pierce: 1 }, { t: 8, speed: 0.9, pierce: 1.6 },
      ],
    },
  ],
};

export const cloneConfig = (c) => JSON.parse(JSON.stringify(c));

/** Sprawdza i uzupełnia konfigurację (np. po imporcie JSON). Rzuca Error z opisem. */
export function validateConfig(cfg) {
  const c = cloneConfig(cfg);
  const pos = (v, name) => {
    if (!(Number.isFinite(+v) && +v >= 0)) throw new Error(`Nieprawidłowa wartość: ${name}`);
    return +v;
  };
  for (const k of ['machineRatePerHour', 'setupFee', 'minOrder', 'vat', 'partSpacing', 'leadInLength']) {
    c[k] = pos(c[k] ?? DEFAULT_CONFIG[k], k);
  }
  c.sheet = { w: pos(c.sheet?.w ?? 3000, 'arkusz szer.'), h: pos(c.sheet?.h ?? 1500, 'arkusz wys.') };
  c.discounts = (c.discounts || []).map((d) => ({ qty: pos(d.qty, 'rabat: ilość'), pct: pos(d.pct, 'rabat: %') }))
    .sort((a, b) => a.qty - b.qty);
  if (!Array.isArray(c.materials) || !c.materials.length) throw new Error('Brak materiałów w cenniku.');
  c.materials = c.materials.map((m, i) => {
    const th = (m.thicknesses || []).map((t) => ({ t: pos(t.t, 'grubość'), speed: pos(t.speed, 'prędkość'), pierce: pos(t.pierce, 'czas wpalenia') }))
      .filter((t) => t.t > 0 && t.speed > 0).sort((a, b) => a.t - b.t);
    if (!th.length) throw new Error(`Materiał „${m.name || i + 1}” nie ma żadnej grubości.`);
    return {
      id: String(m.id || `M${i + 1}`), name: String(m.name || `Materiał ${i + 1}`),
      density: pos(m.density, 'gęstość'), pricePerKg: pos(m.pricePerKg, 'cena/kg'),
      minHoleFactor: pos(m.minHoleFactor ?? 1, 'min. otwór'), thicknesses: th,
    };
  });
  return c;
}

/** Uproszczony rozkład prostokątów w×h na arkuszu (siatka, detal obrócony o 90° albo nie). */
export function sheetLayout(w, h, sheet, spacing) {
  const grid = (a, b) => {
    const cols = Math.max(0, Math.floor((sheet.w + spacing) / (a + spacing)));
    const rows = Math.max(0, Math.floor((sheet.h + spacing) / (b + spacing)));
    return { cols, rows, count: cols * rows };
  };
  const straight = grid(w, h), rotated = grid(h, w);
  return rotated.count > straight.count ? { ...rotated, rotated: true } : { ...straight, rotated: false };
}

/** Ile prostokątów w×h zmieści się na arkuszu (siatka, z obrotem o 90°). */
export function partsPerSheet(w, h, sheet, spacing) {
  return sheetLayout(w, h, sheet, spacing).count;
}

/** Dojazdy dla trybu: lista długości (0 = wpalenie na krawędzi). */
export function leadsFor(a, mode, leadLen) {
  return a.contours.map((c) => {
    if (mode === 'lead' || (mode === 'holes' && c.role === 'hole')) return piercePoint(c, leadLen).lead;
    return 0;
  });
}

/**
 * @param {object} a wynik analyze()
 * @param {object} cfg konfiguracja cennika
 * @param {{materialId:string, t:number, qty:number, mode:'contour'|'holes'|'lead', ownMaterial?:boolean}} sel
 */
export function quote(a, cfg, sel) {
  const mat = cfg.materials.find((m) => m.id === sel.materialId) || cfg.materials[0];
  const th = mat.thicknesses.find((x) => x.t === Number(sel.t)) || mat.thicknesses[0];
  const qty = Math.max(1, Math.floor(Number(sel.qty) || 1));
  const leads = leadsFor(a, sel.mode, cfg.leadInLength);
  const leadSum = leads.reduce((s, x) => s + x, 0);

  const cutLengthMm = a.cutLength + leadSum;
  const cutMin = cutLengthMm / 1000 / th.speed;
  const pierceMin = (a.pierces * th.pierce) / 60;
  const ratePerMin = cfg.machineRatePerHour / 60;
  const cutCost = cutMin * ratePerMin;
  const pierceCost = pierceMin * ratePerMin;

  // dojazd z zewnątrz obrysu wymaga miejsca między detalami; dojazd w otworze leży w odpadzie
  const spacing = cfg.partSpacing + (sel.mode === 'lead' ? cfg.leadInLength : 0);
  const grossAreaMm2 = a.partBoxes.reduce((s, b) => s + (b.w + spacing) * (b.h + spacing), 0);
  const kgPerMm3 = (mat.density * 1e-3) / 1000; // g/cm³ -> kg/mm³
  const grossKg = grossAreaMm2 * th.t * kgPerMm3;
  const netKg = Math.max(0, a.netArea) * th.t * kgPerMm3;
  const materialCost = sel.ownMaterial ? 0 : grossKg * mat.pricePerKg;

  const unit = materialCost + cutCost + pierceCost;
  const subtotal = unit * qty;
  const tier = cfg.discounts.filter((d) => qty >= d.qty).pop();
  const discountPct = tier ? tier.pct : 0;
  const discount = (subtotal * discountPct) / 100;
  let net = subtotal - discount + cfg.setupFee;
  const minApplied = net < cfg.minOrder;
  if (minApplied) net = cfg.minOrder;
  const gross = net * (1 + cfg.vat / 100);

  // rozkład na arkuszu i ostrzeżenia technologiczne
  const single = a.partBoxes.length === 1 ? a.partBoxes[0] : null;
  const layout = single ? sheetLayout(single.w, single.h, cfg.sheet, spacing) : null;
  const perSheet = layout ? layout.count : null;
  const sheets = perSheet ? Math.ceil(qty / perSheet) : null;
  const tooBig = a.partBoxes.some((b) => partsPerSheet(b.w, b.h, cfg.sheet, 0) === 0);
  const minHole = th.t * mat.minHoleFactor;
  const smallHoles = a.holes.filter((h) => h.size < minHole);

  return {
    material: mat, thickness: th, qty, mode: sel.mode, ownMaterial: !!sel.ownMaterial,
    cutLengthMm, cutMin, pierceMin, timeMin: cutMin + pierceMin,
    cutCost, pierceCost, materialCost, grossKg, netKg,
    unit, subtotal, discountPct, discount, setupFee: cfg.setupFee,
    net, gross, vat: cfg.vat, minApplied, minOrder: cfg.minOrder,
    perSheet, sheets, layout, spacing, tooBig, minHole, smallHoles,
    leads, leadCount: leads.filter((x) => x > 0).length,
  };
}
