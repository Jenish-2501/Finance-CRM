// ---------------------------------------------------------------------------
// Invoice-level concession (whole-bill discount).
//
// The discount is a percentage of the ORIGINAL grand_total (tax included).
// Both the percent and the computed amount are frozen on the invoice so every
// money path — outstanding, ledger, payments, reports and paper — uses the
// SAME net payable. Old rows (pre-v26) have no fields and behave as 0%.
// ---------------------------------------------------------------------------
import type { Invoice } from '../types/database';
import { roundCurrency } from './calculations';

/** Frozen discount amount. For legacy rows derive it from the percentage. */
export function invoiceDiscountAmount(invoice: Invoice): number {
  const stored = invoice.discount_amount;
  if (typeof stored === 'number' && Number.isFinite(stored)) {
    return roundCurrency(Math.max(0, stored));
  }
  const percent = invoice.discount_percent ?? 0;
  if (!Number.isFinite(percent) || percent <= 0) return 0;
  return roundCurrency((invoice.grand_total * Math.min(percent, 100)) / 100);
}

/** The amount the customer actually has to pay (original bill − concession). */
export function invoiceNetPayable(invoice: Invoice): number {
  return roundCurrency(
    Math.max(0, roundCurrency(invoice.grand_total - invoiceDiscountAmount(invoice)))
  );
}

/** Normalize an entered percentage: 0–100, numeric, two decimals. */
export function normalizeDiscountPercent(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return roundCurrency(Math.min(n, 100));
}

/** Compute the frozen discount amount from an original total and a percent. */
export function computeDiscountAmount(grandTotal: number, percent: number): number {
  return roundCurrency((roundCurrency(grandTotal) * normalizeDiscountPercent(percent)) / 100);
}

/** Convert an entered discount amount back into a percentage of the bill. */
export function percentFromAmount(grandTotal: number, amount: number): number {
  const total = roundCurrency(grandTotal);
  const rupees = clampDiscountAmount(total, amount);
  return total > 0 ? roundCurrency((rupees / total) * 100) : 0;
}

/** A discount cannot be negative or larger than the original bill. */
export function clampDiscountAmount(grandTotal: number, amount: number): number {
  const n = typeof amount === 'number' ? amount : Number(amount);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(roundCurrency(n), roundCurrency(grandTotal));
}

/**
 * Resolve the two editable views of one discount. `mode` is the field the user
 * last typed into — the other field is derived, so entering rupees updates the
 * percentage and vice versa without a rounding feedback loop.
 */
export function resolveDiscountInput(
  value: number,
  mode: 'percent' | 'amount',
  grandTotal: number
): { percent: number; amount: number } {
  if (mode === 'amount') {
    const amount = clampDiscountAmount(grandTotal, value);
    return { percent: percentFromAmount(grandTotal, amount), amount };
  }
  const percent = normalizeDiscountPercent(value);
  return { percent, amount: computeDiscountAmount(grandTotal, percent) };
}
