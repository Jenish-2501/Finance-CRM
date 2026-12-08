// ---------------------------------------------------------------------------
// Firm split allocation: turn one netted bill into per-firm quantities.
//
// Discrete units (PCS, BOX, …) are allocated as WHOLE units using the
// largest-remainder method, so a 60/40 split of 7 pcs becomes 4 + 3, never
// 4.2 + 2.8. Weight units (KG/GRAM) stay fractional — a decimal kg is real.
// ---------------------------------------------------------------------------
import { roundCurrency } from './calculations';

export interface FirmSplitLine {
  productId: string;
  unitId: string;
  unitCode: string;
  billQty: number;
}

export interface FirmShare {
  firmId: string;
  /** Percentage of the net bill (0–100). */
  share: number;
}

export interface FirmAllocation {
  firmId: string;
  /** One quantity per line, in the same order as the supplied lines. */
  quantities: number[];
}

const WEIGHT_UNITS = new Set(['KG', 'GRAM', 'G']);

export function isWeightUnit(unitCode: string): boolean {
  return WEIGHT_UNITS.has((unitCode || '').trim().toUpperCase());
}

export function allocateFirmQuantities(lines: FirmSplitLine[], firms: FirmShare[]): FirmAllocation[] {
  const active = firms.filter((f) => f.share > 0);
  const totalShare = active.reduce((s, f) => s + f.share, 0) || 100;
  const byFirm = new Map(active.map((f) => [f.firmId, lines.map(() => 0)]));

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fractions = active.map((f) => (line.billQty * f.share) / totalShare);

    if (isWeightUnit(line.unitCode)) {
      let assigned = 0;
      active.forEach((f, idx) => {
        const qty = idx === active.length - 1
          ? roundCurrency(line.billQty - assigned)
          : roundCurrency(fractions[idx]);
        byFirm.get(f.firmId)![i] = Math.max(0, qty);
        assigned = roundCurrency(assigned + byFirm.get(f.firmId)![i]);
      });
      continue;
    }

    // Whole units: floor every share, then hand the leftover pieces to the
    // firms with the largest fractional remainder (tie: higher share, then
    // stable firm order). The total always equals the original whole quantity.
    const total = Math.max(0, Math.round(line.billQty));
    const quantities = fractions.map((f) => Math.floor(f));
    let leftover = total - quantities.reduce((s, n) => s + n, 0);
    const order = active
      .map((f, idx) => ({ idx, fraction: fractions[idx] - quantities[idx], share: f.share }))
      .sort((a, b) => b.fraction - a.fraction || b.share - a.share || a.idx - b.idx);
    for (let k = 0; k < leftover && order.length > 0; k += 1) {
      quantities[order[k % order.length].idx] += 1;
    }
    active.forEach((f, idx) => {
      byFirm.get(f.firmId)![i] = quantities[idx];
    });
  }

  return firms.map((f) => ({
    firmId: f.firmId,
    quantities: byFirm.get(f.firmId) ?? lines.map(() => 0)
  }));
}
