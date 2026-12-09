// ---------------------------------------------------------------------------
// Invoice-level concession (whole-bill discount).
//
// The discount is a percentage of the ORIGINAL grand_total (tax included).
// Both the percent and the computed amount are frozen on the invoice so every
// money path — outstanding, ledger, payments, reports and paper — uses the
// SAME net payable. Old rows (pre-v26) have no fields and behave as 0%.
// ---------------------------------------------------------------------------
import type { Invoice } from '../types/database';
import { roundCurrency, type InvoiceTotals } from './calculations';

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

/**
 * Factor to scale line-level taxable/tax values down to the invoice's
 * post-discount basis (used by GSTR-1). Legacy GRAND-basis rows are unchanged.
 */
export function invoiceDiscountFactor(invoice: Invoice): number {
  if (invoice.discount_basis !== 'TAXABLE') return 1;
  const originalTaxable = roundCurrency(invoice.taxable_amount + invoiceDiscountAmount(invoice));
  if (originalTaxable <= 0) return 0;
  return invoice.taxable_amount / originalTaxable;
}

/** Original total before the concession — used for the invoice comparison. */
export function invoiceOriginalAmount(invoice: Invoice): number {
  return invoice.discount_basis === 'TAXABLE'
    ? roundCurrency(invoice.original_grand_total ?? invoice.grand_total)
    : roundCurrency(invoice.grand_total);
}

/** Amount due before the whole-rupee round off. */
export function invoiceRawPayable(invoice: Invoice): number {
  // v27+: grand_total is already the post-discount, GST-recalculated total.
  // Legacy v26 rows still need the concession subtracted from grand_total.
  const payable = invoice.discount_basis === 'TAXABLE'
    ? invoice.grand_total
    : invoice.grand_total - invoiceDiscountAmount(invoice);
  return roundCurrency(Math.max(0, payable));
}

/** The amount the customer actually has to pay — rounded to whole rupees. */
export function invoiceNetPayable(invoice: Invoice): number {
  return Math.round(invoiceRawPayable(invoice));
}

/**
 * Round-off detail for the invoice paper: `+` means the customer pays a little
 * more, `-` means a little less. `amount` is the already-rounded payable.
 */
export function invoiceRoundOff(invoice: Invoice): {
  amount: number;
  adjustment: number;
  direction: '+' | '-' | null;
} {
  const raw = invoiceRawPayable(invoice);
  const amount = Math.round(raw);
  const delta = roundCurrency(amount - raw);
  return {
    amount,
    adjustment: roundCurrency(Math.abs(delta)),
    direction: delta > 0 ? '+' : delta < 0 ? '-' : null
  };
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

/**
 * Apply the concession to the PRE-GST taxable value, then recompute GST on the
 * discounted value. Used by both the store and the billing preview so the two
 * can never disagree.
 */
export function applyInvoiceDiscount(
  totals: Pick<InvoiceTotals, 'taxableAmount' | 'cgst' | 'sgst' | 'igst' | 'otherCharges' | 'grandTotal'>,
  percent: number,
  amount?: number
): {
  discountAmount: number;
  taxableAmount: number;
  cgst: number;
  sgst: number;
  igst: number;
  grandTotal: number;
} {
  const taxable = roundCurrency(totals.taxableAmount);
  const discountAmount = amount === undefined
    ? computeDiscountAmount(taxable, percent)
    : clampDiscountAmount(taxable, amount);
  const taxableAfter = roundCurrency(Math.max(0, taxable - discountAmount));
  const factor = taxable > 0 ? taxableAfter / taxable : 0;
  const cgst = roundCurrency(totals.cgst * factor);
  const sgst = roundCurrency(totals.sgst * factor);
  const igst = roundCurrency(totals.igst * factor);
  const grandTotal = roundCurrency(taxableAfter + cgst + sgst + igst + totals.otherCharges);
  return { discountAmount, taxableAmount: taxableAfter, cgst, sgst, igst, grandTotal };
}
