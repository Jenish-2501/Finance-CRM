import { describe, it, expect, beforeAll } from 'vitest';
import type { jsPDF } from 'jspdf';
import type { Customer, Invoice, InvoicePayment } from '../../src/types/database';
import type { useAccountingStore as useAccountingStoreType } from '../../src/store/accountingStore';
import { buildPartyPaymentRows, type PartyPaymentRow } from '../../src/utils/partyPayments';
import { buildPartyPaymentReportPdf } from '../../src/utils/pdfDocuments';
import { SEED_BUSINESS_SETTINGS } from '../../src/data/seedData';

// Node has no window; the store guards all bridge access, so a bare stub suffices.
(globalThis as unknown as { window: unknown }).window ??= {};

let api: typeof useAccountingStoreType | undefined;
async function loadStore() {
  if (!api) api = (await import('../../src/store/accountingStore')).useAccountingStore;
  return api;
}

function state() {
  return api!.getState();
}

const now = () => new Date().toISOString();
// Mid-day UTC instants — the Kolkata calendar day of these is stable no matter
// which timezone the test machine runs in.
const at = (day: string) => new Date(`${day}T06:00:00.000Z`).toISOString();
const tick = () => new Promise((r) => setTimeout(r, 3));

// jsPDF's WinAnsi text runs live in the PDF string literals; NUL bytes appear
// only when a non-WinAnsi char forced a UTF-16-style run. Strip padding and
// unescape \( \) \\ to reconstruct readable text.
const pdfText = (doc: jsPDF) =>
  Buffer.from(doc.output('arraybuffer'))
    .toString('latin1')
    .replace(/\0/g, '')
    .replace(/\\([()\\])/g, '$1');

describe('buildPartyPaymentRows — the party-wise payment model', () => {
  let alpha = ''; // partially paid
  let beta = ''; // settled in full
  let delta = ''; // no bills at all

  beforeAll(async () => {
    api = await loadStore();
    const st = state();

    const p = st.createProduct(
      { product_name: 'Party Widget', gujarati_name: null, hsn_code: 'PRTY-A', description: '', primary_unit_id: 'uom-pcs', is_active: true },
      100
    );
    const prod = p.id;
    await tick();

    const mk = (name: string, num: string, mobile: string) =>
      st.createCustomer({
        customer_name: name, customer_number: num, pan: '', gst_number: '', mobile,
        address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
        credit_limit: 0, is_active: true
      }).customer!.id;
    alpha = mk('Alpha Traders', 'C-P1', '+91 90000 00001');
    await tick();
    beta = mk('Beta Corp', 'C-P2', '+91 90000 00002');
    await tick();
    delta = mk('Delta No Bills', 'C-P3', '+91 90000 00003');
    await tick();

    st.createStockReceipt(
      { supplierName: 'S', referenceNumber: 'PRTY-P1', receiptDate: now(), notes: '' },
      [{ productId: prod, unitId: 'uom-pcs', quantity: 5000, unitCost: 10 }]
    );

    const bill = (customerId: string, ref: string, qty: number) => {
      expect(
        st.dispatchBatchInventoryToCustomer({
          customerId, referenceId: ref, movementDate: at('2026-03-05'),
          items: [{ productId: prod, unitId: 'uom-pcs', quantity: qty }]
        }).success
      ).toBe(true);
      const res = st.createInvoiceFromPeriod({
        customerId, periodStart: '2026-03-01', periodEnd: '2026-03-31', status: 'FINALIZED'
      });
      expect(res.success).toBe(true);
      return res.invoiceId!;
    };

    // Alpha: one ₹1000 bill (10 × ₹100, inclusive), ₹400 collected.
    const alphaInv = bill(alpha, 'CH-P-1', 10);
    expect(state().invoices[alphaInv].grand_total).toBe(1000);
    expect(
      state().createInvoicePayment({
        invoiceId: alphaInv, amount: 400, paymentMethod: 'CASH',
        referenceNumber: '', notes: '', paymentDate: at('2026-04-05')
      }).success
    ).toBe(true);

    // Beta: one bill, settled to the last paisa.
    const betaInv = bill(beta, 'CH-P-2', 5);
    const betaDue = state().getInvoiceOutstanding(betaInv).outstanding;
    expect(
      state().createInvoicePayment({
        invoiceId: betaInv, amount: betaDue, paymentMethod: 'CASH',
        referenceNumber: '', notes: '', paymentDate: at('2026-04-06')
      }).success
    ).toBe(true);
  });

  it('one row per active party: name, mobile, bills, billed, collected, balance', () => {
    const s = state();
    const rows = buildPartyPaymentRows({ customers: s.customers, invoices: s.invoices, payments: s.invoicePayments });

    const alphaRow = rows.find((r) => r.customerId === alpha)!;
    expect(alphaRow.customerName).toBe('Alpha Traders');
    expect(alphaRow.mobile).toBe('+91 90000 00001');
    expect(alphaRow.billCount).toBe(1);
    expect(alphaRow.totalBilled).toBe(1000);
    expect(alphaRow.totalPaid).toBe(400);
    expect(alphaRow.balance).toBe(600);

    // Beta is fully settled — nothing left to collect, so no row.
    expect(rows.find((r) => r.customerId === beta)).toBeUndefined();

    // A party with no bills and no payments is not reported at all.
    expect(rows.find((r) => r.customerId === delta)).toBeUndefined();
  });

  it('rows come out sorted by party code ascending (the PDF keeps that order)', () => {
    const s = state();
    const rows = buildPartyPaymentRows({ customers: s.customers, invoices: s.invoices, payments: s.invoicePayments });
    const names = rows.map((r) => r.customerName);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    expect(names).toContain('Alpha Traders');
  });

  it('as-of To date: cumulative billed/collected and only remaining dues', () => {
    const s = state();
    const args = { customers: s.customers, invoices: s.invoices, payments: s.invoicePayments };

    // Before the bill existed there is nothing to collect.
    const early = buildPartyPaymentRows({ ...args, to: '2026-03-31' });
    expect(early.find((r) => r.customerId === alpha)).toBeUndefined();

    // As of a date covering both the bill and its ₹400 receipt: cumulative
    // billed 1000, collected 400, still due 600 (not the month's net).
    const asOf = buildPartyPaymentRows({ ...args, from: '2026-01-01', to: '2099-12-31' });
    expect(asOf.find((r) => r.customerId === alpha)).toMatchObject({
      billCount: 1, totalBilled: 1000, totalPaid: 400, balance: 600
    });

    // From is informational — a future From does not change the totals.
    const futureFrom = buildPartyPaymentRows({ ...args, from: '2099-01-01', to: '2099-12-31' });
    expect(futureFrom.find((r) => r.customerId === alpha)).toMatchObject({
      billCount: 1, totalBilled: 1000, totalPaid: 400, balance: 600
    });
  });
});

describe('buildPartyPaymentRows — pure edge cases (crafted slices)', () => {
  const cust = (id: string, name: string, active = true): Customer => ({
    id, customer_name: name, customer_number: id, pan: '', gst_number: '', mobile: '99',
    address: '', city: '', state: '', country: 'India', postal_code: '',
    credit_limit: 0, is_active: active, created_at: '', updated_at: ''
  });
  const inv = (id: string, customerId: string, total: number, status: 'DRAFT' | 'FINALIZED'): Invoice => ({
    id, invoice_number: id, customer_id: customerId, invoice_date: '2026-03-05T06:00:00.000Z',
    subtotal: total, discount: 0, taxable_amount: total, cgst: 0, sgst: 0, igst: 0,
    other_charges: 0, grand_total: total, status, notes: '', fy: '2026-27',
    billing_period_start: '2026-03-01', billing_period_end: '2026-03-31',
    customer_snapshot: {} as Invoice['customer_snapshot'], business_snapshot: {} as Invoice['business_snapshot'],
    bank_snapshot: {} as Invoice['bank_snapshot'], created_at: '', updated_at: ''
  });
  const pay = (id: string, invoiceId: string, amount: number, status: 'ACTIVE' | 'CANCELLED' = 'ACTIVE'): InvoicePayment => ({
    id, invoice_id: invoiceId, amount, status, payment_method: 'CASH', reference_number: '',
    notes: '', payment_date: '2026-04-01', created_at: '', updated_at: ''
  });

  it('DRAFT bills and non-ACTIVE payments never reach the report', () => {
    const rows = buildPartyPaymentRows({
      customers: { c1: cust('c1', 'Craft & Co') },
      invoices: {
        d1: inv('d1', 'c1', 500, 'DRAFT'),
        f1: inv('f1', 'c1', 1000, 'FINALIZED')
      },
      payments: { p1: pay('p1', 'd1', 500), p2: pay('p2', 'f1', 250, 'CANCELLED'), p3: pay('p3', 'f1', 300) }
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ billCount: 1, totalBilled: 1000, totalPaid: 300, balance: 700 });
  });

  it('an overpaid bill is clamped per invoice — it cannot swallow another bill’s balance', () => {
    const rows = buildPartyPaymentRows({
      customers: { c1: cust('c1', 'Overpay Ltd') },
      invoices: {
        a: inv('a', 'c1', 1000, 'FINALIZED'),
        b: inv('b', 'c1', 500, 'FINALIZED')
      },
      payments: { p1: pay('p1', 'a', 9999) }
    });
    // Bill A overpaid → balance 0, paid capped at 1000; bill B untouched.
    expect(rows[0]).toMatchObject({ billCount: 2, totalBilled: 1500, totalPaid: 1000, balance: 500 });
  });

  it('sorts ascending by party code, not name', () => {
    const rows = buildPartyPaymentRows({
      customers: {
        c2: cust('c2', 'Aardvark Traders'),
        c1: cust('c1', 'Zebra Traders')
      },
      invoices: {
        a: inv('a', 'c2', 500, 'FINALIZED'),
        b: inv('b', 'c1', 500, 'FINALIZED')
      },
      payments: {}
    });
    expect(rows.map((r) => r.customerNumber)).toEqual(['c1', 'c2']);
  });

  it('excludes a fully settled party with no collection in the range', () => {
    const rows = buildPartyPaymentRows({
      customers: { c1: cust('c1', 'Settled Ltd') },
      invoices: { a: inv('a', 'c1', 1000, 'FINALIZED') },
      payments: { p1: pay('p1', 'a', 1000) },
      from: '2026-03-01', to: '2026-04-30'
    });
    expect(rows).toEqual([]);
  });

  it('keeps a disabled party in the report while it still owes money', () => {
    const rows = buildPartyPaymentRows({
      customers: { c1: cust('c1', 'Active Traders'), c2: cust('c2', 'Retired Traders', false) },
      invoices: { a: inv('a', 'c2', 800, 'FINALIZED') },
      payments: {}
    });
    expect(rows.map((r) => r.customerName)).toEqual(['Retired Traders']);
    expect(rows[0].balance).toBe(800);
  });
});

describe('buildPartyPaymentReportPdf — the one-PDF collections sheet', () => {
  const rows: PartyPaymentRow[] = [
    {
      customerId: 'c2', customerName: 'Beta Corp', customerNumber: 'C-P2', mobile: '+91 90000 00002',
      billCount: 3, totalBilled: 24600, totalPaid: 24600, balance: 0
    },
    {
      customerId: 'c1', customerName: 'Alpha Traders', customerNumber: 'C-P1', mobile: '+91 90000 00001',
      billCount: 2, totalBilled: 15000, totalPaid: 9000, balance: 6000
    }
  ];

  it('prints every party with mobile, billed, paid and balance, closing with totals', () => {
    const doc = buildPartyPaymentReportPdf({
      business: SEED_BUSINESS_SETTINGS,
      reportDate: '02-11-2026',
      rows
    });
    const text = pdfText(doc);
    expect(text).toContain('PARTY PAYMENT REPORT');
    expect(text).toContain('02-11-2026');
    // jsPDF emits the header's right-aligned label and value as two separate
    // text runs — `(Parties:)` at one x, `(2)` at the next — so only the
    // individual runs can be asserted.
    expect(text).toContain('(Parties:)');
    expect(text).toContain('(2)');
    // Every party appears with its mobile (names/numbers are single runs).
    expect(text).toContain('Alpha Traders');
    expect(text).toContain('Beta Corp');
    expect(text).toContain('+91 90000 00001');
    expect(text).toContain('+91 90000 00002');
    // Bold right-aligned money cells split into two runs — `(Rs.)` then
    // `(amount)` — whenever the styled text wraps, so assert the amount
    // fragments (one cell, `Rs. 9,000.00`, does fit as a single run).
    expect(text).toContain('15,000.00'); // Alpha billed
    expect(text).toContain('Rs. 9,000.00'); // Alpha paid — single run
    expect(text).toContain('6,000.00'); // Alpha balance
    expect(text).toContain('24,600.00'); // Beta billed and paid
    // Totals row closes the sheet.
    expect(text).toContain('TOTAL');
    expect(text).toContain('39,600.00'); // Σ billed
    expect(text).toContain('33,600.00'); // Σ paid
    expect(text).toContain('6,000.00'); // Σ balance
  });
});
