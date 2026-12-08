// ---------------------------------------------------------------------------
// Party-wise payment report model (pure over store slices — no store import).
//
// One row per ACTIVE customer WITH a collection in the window: how much was
// billed, how much has been collected, and what is still to settle. Parties
// with zero payments are omitted. This is the single source for BOTH
// the Reports screen's party table and the one-PDF party payment report, so
// the screen and the paper can never disagree.
//
// Two semantics, selected by the optional date range:
// - ALL-TIME (no range): "Total Paid" is clamped per bill, so an overpaid
//   bill can never cancel another bill's balance, and "Balance" is the true
//   outstanding the party still owes.
// - DATE RANGE: bills are counted by invoice_date inside the range and
//   collections by payment_date inside the range (a payment on an older bill
//   still counts — it WAS collected in this period). Balance is then the
//   period net billed − collected, which may legitimately go negative when
//   old dues were settled inside the window.
// ---------------------------------------------------------------------------
import { Customer, Invoice, InvoicePayment } from '../types/database';
import { roundCurrency } from './calculations';
import { invoiceNetPayable } from './invoiceDiscount';

export interface PartyPaymentRow {
  customerId: string;
  customerName: string;
  customerNumber: string;
  mobile: string;
  /** FINALIZED bills of this party. */
  billCount: number;
  /** Σ FINALIZED net payable (grand total − discount) — the billed money. */
  totalBilled: number;
  /** Σ ACTIVE payments on those bills (all-time: clamped per bill). */
  totalPaid: number;
  /** All-time: what the party still owes. Ranged: billed − collected. */
  balance: number;
}

/** Inclusive ISO day bounds ('YYYY-MM-DD'). Either side may be omitted. */
export interface DateRange {
  from?: string;
  to?: string;
}

const dayOf = (iso: string): string => (iso || '').slice(0, 10);

export function inRange(day: string, range: DateRange): boolean {
  const d = dayOf(day);
  if (range.from && d < range.from) return false;
  if (range.to && d > range.to) return false;
  return true;
}

export function buildPartyPaymentRows(input: {
  customers: Record<string, Customer>;
  invoices: Record<string, Invoice>;
  payments: Record<string, InvoicePayment>;
  /** When either bound is set, the report switches to ranged semantics. */
  from?: string;
  to?: string;
}): PartyPaymentRow[] {
  const { customers, invoices, payments } = input;
  const range: DateRange = { from: input.from, to: input.to };
  const ranged = Boolean(range.from || range.to);

  // Payments land on a bill only when the bill is FINALIZED — a DRAFT is not
  // yet a receivable, mirroring the outstanding math everywhere else.
  const paidByInvoice = new Map<string, number>();
  for (const p of Object.values(payments)) {
    if (p.status !== 'ACTIVE') continue;
    paidByInvoice.set(p.invoice_id, roundCurrency((paidByInvoice.get(p.invoice_id) ?? 0) + p.amount));
  }

  // Ranged collections: per customer, by the day the money actually came in.
  const paidByCustomer = new Map<string, number>();
  if (ranged) {
    for (const p of Object.values(payments)) {
      if (p.status !== 'ACTIVE' || !inRange(p.payment_date, range)) continue;
      const inv = invoices[p.invoice_id];
      if (!inv || inv.status !== 'FINALIZED') continue;
      paidByCustomer.set(inv.customer_id, roundCurrency((paidByCustomer.get(inv.customer_id) ?? 0) + p.amount));
    }
  }

  const rows: PartyPaymentRow[] = [];
  for (const cust of Object.values(customers)) {
    if (!cust.is_active) continue;
    let billCount = 0;
    let billed = 0;
    let paid = 0;
    let balance = 0;
    for (const inv of Object.values(invoices)) {
      if (inv.customer_id !== cust.id || inv.status !== 'FINALIZED') continue;
      if (ranged && !inRange(inv.invoice_date, range)) continue;
      billCount++;
      const payable = invoiceNetPayable(inv);
      billed = roundCurrency(billed + payable);
      if (!ranged) {
        const paidHere = Math.min(paidByInvoice.get(inv.id) ?? 0, payable);
        paid = roundCurrency(paid + paidHere);
        balance = roundCurrency(balance + Math.max(0, roundCurrency(payable - paidHere)));
      }
    }
    if (ranged) {
      paid = paidByCustomer.get(cust.id) ?? 0;
      balance = roundCurrency(billed - paid);
    }
    // Only parties that actually paid inside the selected window are reported.
    // A party with bills but no collections (or no bills at all) is left out.
    if (paid <= 0.005) continue;
    rows.push({
      customerId: cust.id,
      customerName: cust.customer_name,
      customerNumber: cust.customer_number,
      mobile: cust.mobile || '',
      billCount,
      totalBilled: billed,
      totalPaid: paid,
      balance
    });
  }
  return rows.sort((a, b) => a.customerName.localeCompare(b.customerName));
}
