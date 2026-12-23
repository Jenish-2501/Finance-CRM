// ---------------------------------------------------------------------------
// Party-wise payment report model (pure over store slices — no store import).
//
// One row per ACTIVE customer who STILL OWES money. The figures are cumulative
// "as of" the report's To date (or all-time when no To is set):
// - Total Billed = every FINALIZED invoice up to that date (net of discount);
// - Total Paid = every ACTIVE receipt up to that date, clamped per bill;
// - Balance = what is still to collect (never the month's billed−collected net).
// The From date is kept in the UI but does not change these cumulative totals.
// This is the single source for BOTH the Reports screen and the PDF, so the
// screen and the paper can never disagree.
// ---------------------------------------------------------------------------
import { Customer, Invoice, InvoicePayment } from '../types/database';
import { roundCurrency } from './calculations';
import { invoiceNetPayable } from './invoiceDiscount';

export interface PartyPaymentRow {
  customerId: string;
  customerName: string;
  customerNumber: string;
  mobile: string;
  /** FINALIZED bills of this party up to the as-of date. */
  billCount: number;
  /** Σ net payable of those bills (grand total − discount). */
  totalBilled: number;
  /** Σ ACTIVE receipts on those bills, clamped per bill. */
  totalPaid: number;
  /** Amount still to collect — what the report is for. */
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
  /** Only `to` bounds the cumulative figures; `from` is informational. */
  from?: string;
  to?: string;
}): PartyPaymentRow[] {
  const { customers, invoices, payments } = input;
  const asOf = input.to || '';

  // ACTIVE receipts landing on a bill only when the bill is FINALIZED — a
  // DRAFT is not yet a receivable, mirroring the outstanding math everywhere.
  const paidByInvoice = new Map<string, number>();
  for (const p of Object.values(payments)) {
    if (p.status !== 'ACTIVE') continue;
    if (asOf && dayOf(p.payment_date) > asOf) continue;
    const inv = invoices[p.invoice_id];
    if (!inv || inv.status !== 'FINALIZED') continue;
    paidByInvoice.set(p.invoice_id, roundCurrency((paidByInvoice.get(p.invoice_id) ?? 0) + p.amount));
  }

  const rows: PartyPaymentRow[] = [];
  for (const cust of Object.values(customers)) {
    // Disabled customers still appear here when money is owed — collections
    // are the one flow that must never forget them.
    let billCount = 0;
    let billed = 0;
    let paid = 0;
    let outstanding = 0;
    for (const inv of Object.values(invoices)) {
      if (inv.customer_id !== cust.id || inv.status !== 'FINALIZED') continue;
      if (asOf && dayOf(inv.invoice_date) > asOf) continue;
      billCount++;
      const payable = invoiceNetPayable(inv);
      const paidHere = Math.min(paidByInvoice.get(inv.id) ?? 0, payable);
      billed = roundCurrency(billed + payable);
      paid = roundCurrency(paid + paidHere);
      outstanding = roundCurrency(outstanding + Math.max(0, roundCurrency(payable - paidHere)));
    }
    // Only parties who still have money to pay are reported.
    if (outstanding <= 0.005) continue;
    rows.push({
      customerId: cust.id,
      customerName: cust.customer_name,
      customerNumber: cust.customer_number,
      mobile: cust.mobile || '',
      billCount,
      totalBilled: billed,
      totalPaid: paid,
      balance: outstanding
    });
  }
  // Ascending by party code, then name as a stable tie-breaker.
  return rows.sort(
    (a, b) =>
      (a.customerNumber || '').localeCompare(b.customerNumber || '', undefined, { numeric: true }) ||
      a.customerName.localeCompare(b.customerName)
  );
}
