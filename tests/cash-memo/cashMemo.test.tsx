import { describe, it, expect, beforeAll } from 'vitest';
import type { jsPDF } from 'jspdf';
import type { useAccountingStore as useAccountingStoreType } from '../../src/store/accountingStore';
import { buildGstr1Model, buildGstr1Csv } from '../../src/utils/gstr1';
import { buildPartyPaymentRows } from '../../src/utils/partyPayments';
import { buildInvoicePdf } from '../../src/utils/pdfDocuments';
import { buildInvoiceModeDoc, invoiceDocFilename } from '../../src/utils/invoiceDocs';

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
// Mid-day UTC instant — Kolkata calendar day is stable on any test machine.
const at = (day: string) => new Date(`${day}T06:00:00.000Z`).toISOString();
const tick = () => new Promise((r) => setTimeout(r, 3));

// jsPDF's WinAnsi text runs live in the PDF string literals; strip padding and
// unescape \( \) \\ to reconstruct readable text.
const pdfText = (doc: jsPDF) =>
  Buffer.from(doc.output('arraybuffer'))
    .toString('latin1')
    .replace(/\0/g, '')
    .replace(/\\([()\\])/g, '$1');

// The client's cash-sale rule: money collected in cash is a CASH MEMO —
// zero GST, its own per-FY 'CM-<n>' number series (a cash sale NEVER
// consumes a tax invoice number), no GST or bank details on the paper, and
// a lifecycle IDENTICAL to a GST invoice: created in the chosen status, the
// payment is collected afterwards from the Payments tab (in cash).
describe('cash memos — cash sale without burning a GST number', () => {
  let customerId = '';
  let productId = '';
  let cm1 = '';
  let cm2 = '';
  let gst1 = '';

  beforeAll(async () => {
    api = await loadStore();
    const st = state();

    const p = st.createProduct(
      { product_name: 'Cash Widget', gujarati_name: null, hsn_code: 'CSH-A', description: '', primary_unit_id: 'uom-pcs', is_active: true },
      100
    );
    productId = p.id;
    await tick();
    customerId = st.createCustomer({
      customer_name: 'Cash Counter Buyer', customer_number: 'C-CM1', pan: '', gst_number: '24AACCA1234A1Z5', mobile: '',
      address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
      credit_limit: 0, is_active: true
    }).customer!.id;
    await tick();

    // Cash memo #1: 4 × ₹100, finalized at the counter — its payment is
    // collected through the Payments tab later (in cash).
    const r1 = st.createInvoice({
      customerId,
      billingPeriodStart: '2026-01-01', billingPeriodEnd: '2026-01-31',
      items: [{ productId, unitId: 'uom-pcs', quantity: 4, unitPrice: 100 }],
      otherCharges: 0, notes: 'Counter cash', status: 'FINALIZED',
      invoiceDate: at('2026-01-10'), documentType: 'CASH_MEMO'
    });
    expect(r1.success).toBe(true);
    cm1 = r1.invoiceId!;
    await tick();

    // A GST invoice afterwards — its number must NOT have moved.
    const r2 = st.createInvoice({
      customerId,
      billingPeriodStart: '2026-02-01', billingPeriodEnd: '2026-02-28',
      items: [{ productId, unitId: 'uom-pcs', quantity: 10, unitPrice: 100 }],
      otherCharges: 0, notes: '', status: 'FINALIZED',
      invoiceDate: at('2026-02-10')
    });
    expect(r2.success).toBe(true);
    gst1 = r2.invoiceId!;
    await tick();

    // Cash memo #2 — the CM series counts independently.
    const r3 = st.createInvoice({
      customerId,
      billingPeriodStart: '2026-03-01', billingPeriodEnd: '2026-03-31',
      items: [{ productId, unitId: 'uom-pcs', quantity: 2, unitPrice: 100 }],
      otherCharges: 0, notes: '', status: 'FINALIZED',
      invoiceDate: at('2026-03-10'), documentType: 'CASH_MEMO'
    });
    expect(r3.success).toBe(true);
    cm2 = r3.invoiceId!;
  });

  it('numbers CM-1, CM-2 on their own series and leaves the GST series untouched', () => {
    const s = state();
    const fy = s.invoices[cm1].fy;

    expect(s.invoices[cm1].invoice_number).toBe('CM-1');
    expect(s.invoices[cm2].invoice_number).toBe('CM-2');
    expect(s.invoices[gst1].invoice_number).toBe('1'); // first GST number of the FY — the memos burned nothing

    // The CM counter lives in its own 'CM-<fy>' series row, one ahead.
    const cmSeries = Object.values(s.invoiceSeries).find((row) => row.fy === `CM-${fy}`);
    expect(cmSeries).toBeDefined();
    expect(cmSeries!.next_number).toBe(3);
  });

  it('bills zero GST and settles like any invoice — via the Payments tab, not automatically', () => {
    const s = state();
    const memo = s.invoices[cm1];

    expect(memo.document_type).toBe('CASH_MEMO');
    expect(memo.status).toBe('FINALIZED'); // exactly the status the caller chose
    expect(memo.taxable_amount).toBe(400);
    expect(memo.cgst).toBe(0);
    expect(memo.sgst).toBe(0);
    expect(memo.igst).toBe(0);
    expect(memo.grand_total).toBe(400);
    // Items billed at rate 0: taxable = line amount, no tax anywhere.
    const memoItems = Object.values(s.invoiceItems).filter((i) => i.invoice_id === cm1);
    expect(memoItems).toHaveLength(1);
    expect(memoItems[0].gst_rate).toBe(0);
    expect(memoItems[0].taxable_amount).toBe(400);
    expect(memoItems[0].cgst).toBe(0);

    // NO auto payment at creation — the memo sits unsettled like a credit
    // bill until the counter collects via the Payments tab.
    expect(Object.values(s.invoicePayments).filter((p) => p.invoice_id === cm2)).toHaveLength(0);
    expect(s.getInvoiceOutstanding(cm2).outstanding).toBe(200);

    // The counter collects memo #1 in cash: a normal Payments-tab entry.
    const pay = state().createInvoicePayment({
      invoiceId: cm1,
      amount: 400,
      paymentMethod: 'CASH',
      referenceNumber: 'CASH-001',
      paymentDate: at('2026-01-10'),
      notes: 'Collected at counter'
    });
    expect(pay.success).toBe(true);
    expect(s.getInvoiceOutstanding(cm1).outstanding).toBe(0);

    // A DRAFT cash memo keeps its chosen status — no forced finalization.
    const rDraft = state().createInvoice({
      customerId,
      billingPeriodStart: '2026-04-01', billingPeriodEnd: '2026-04-30',
      items: [{ productId, unitId: 'uom-pcs', quantity: 1, unitPrice: 100 }],
      otherCharges: 0, notes: '', status: 'DRAFT',
      invoiceDate: at('2026-04-10'), documentType: 'CASH_MEMO'
    });
    expect(rDraft.success).toBe(true);
    const draft = state().invoices[rDraft.invoiceId!];
    expect(draft.status).toBe('DRAFT');
    // Dated in April — a NEW financial year: the CM counter rolls over and
    // restarts at 1, mirroring the GST series' per-FY behavior.
    expect(draft.fy).toBe('2026-27');
    expect(draft.invoice_number).toBe('CM-1');
    const newFyCm = Object.values(state().invoiceSeries).find((row) => row.fy === 'CM-2026-27');
    expect(newFyCm).toBeDefined();
    expect(newFyCm!.next_number).toBe(2);

    // The GST invoice next to them bills WITH tax and no auto payment.
    const gst = s.invoices[gst1];
    expect(gst.document_type).toBe('GST_INVOICE');
    expect(gst.grand_total).toBe(1000);
    expect(Object.values(s.invoicePayments).filter((p) => p.invoice_id === gst1)).toHaveLength(0);
  });

  it('rides the party report as billed + paid (balance-neutral), all-time and ranged', () => {
    const s = state();
    const args = {
      customers: s.customers, invoices: s.invoices, payments: s.invoicePayments
    };
    const row = buildPartyPaymentRows(args).find((r) => r.customerId === customerId)!;

    // Three FINALIZED bills (2 memos + 1 GST; the DRAFT memo is not yet a
    // receivable). Only memo #1's counter cash has been collected — the
    // balance is the GST bill plus the still-uncollected memo #2.
    expect(row.billCount).toBe(3);
    expect(row.totalBilled).toBe(1600); // 400 + 1000 + 200
    expect(row.totalPaid).toBe(400); // memo #1's CASH-001
    expect(row.balance).toBe(1200); // 1000 (GST) + 200 (memo #2)

    // Ranged (memo window): bills by invoice date, collections by payment
    // date — memo #1 is billed AND collected inside it.
    const ranged = buildPartyPaymentRows({ ...args, from: '2026-01-01', to: '2026-01-31' })
      .find((r) => r.customerId === customerId)!;
    expect(ranged).toMatchObject({ billCount: 1, totalBilled: 400, totalPaid: 400, balance: 0 });
  });

  it('never enters GSTR-1 — the model filters them and the CSV footer declares them', () => {
    const s = state();
    const model = buildGstr1Model({
      invoices: [s.invoices[cm1], s.invoices[cm2], s.invoices[gst1]].sort((a, b) => a.invoice_date.localeCompare(b.invoice_date)),
      invoiceItems: s.invoiceItems
    });

    // Only the GST invoice counts (inclusive mode: taxable + tax = grand).
    expect(model.totals.invoiceCount).toBe(1);
    expect(model.totals.taxable).toBe(s.invoices[gst1].taxable_amount);
    expect(
      model.totals.taxable + model.totals.cgst + model.totals.sgst + model.totals.igst
    ).toBeCloseTo(1000, 2);
    expect(model.b2b).toHaveLength(1);
    expect(model.b2b[0].invoiceNumber).toBe('1-24aacca1234a1z5-25/26');

    const { content } = buildGstr1Csv(model, {
      businessName: 'Maruti Infotech', gstin: '24ABCDE1234F1Z5',
      periodLabel: 'All time',
      cashMemos: { count: 2, total: 600 }
    });
    expect(content).toContain(
      '"CASH MEMOS - NOT PART OF GSTR-1 (2 cash sale(s), Rs. 600.00 collected in cash; no GST charged)"'
    );
    // And no CM row ever leaks into the B2B block.
    expect(content).not.toContain('"CM-1"');
    expect(content).not.toContain('"CM-2"');
  });

  it('prints CASH MEMO with no GST and no bank details anywhere on the paper', () => {
    const s = state();
    // Memo #2: finalized, still unsettled — the Outstanding row must show 200.
    const memo = s.invoices[cm2];
    const memoItems = Object.values(s.invoiceItems).filter((i) => i.invoice_id === cm2);
    const memoPays = Object.values(s.invoicePayments).filter((p) => p.invoice_id === cm2);

    const doc = buildInvoicePdf({
      invoice: memo, items: memoItems, payments: memoPays, allocations: []
    });
    const text = pdfText(doc);
    expect(text).toContain('CASH MEMO');
    expect(text).not.toContain('TAX INVOICE');
    // No GST identity or tax machinery anywhere on the paper.
    expect(text).not.toContain('GSTIN');
    expect(text).not.toContain('PAN:');
    expect(text).not.toContain('GST%'); // column dropped entirely
    expect(text).not.toContain('CGST'); // no tax rows in the totals block
    expect(text).not.toContain('Place of Supply');
    expect(text).not.toContain('Taxable Amount:'); // relabelled Subtotal
    expect(text).toContain('Subtotal:');
    // No bank block — cash at the counter.
    expect(text).not.toContain('BANK REMITTANCE');
    expect(text).not.toContain('IFSC');
    // The allocation-audit annex column is gone from the paper entirely.
    expect(text).not.toContain('AUDIT LINK');
    expect(text).not.toContain('Explicitly allocated');
    // Memo #2 is unsettled: no receipt section, outstanding 200.00.
    expect(text).not.toContain('CASH-SALE'); // the old auto-settle ref is gone
    expect(text).toContain('200.00');
    expect(invoiceDocFilename(memo, 'invoice')).toBe('CashMemo-CM-2-24aacca1234a1z5-25-26.pdf');

    // Payment receipts are no longer printed on the invoice paper — the
    // attached stationery has no such annex; collections live in Payments.
    const cm1Doc = buildInvoicePdf({
      invoice: s.invoices[cm1],
      items: Object.values(s.invoiceItems).filter((i) => i.invoice_id === cm1),
      payments: Object.values(s.invoicePayments).filter((p) => p.invoice_id === cm1),
      allocations: []
    });
    expect(pdfText(cm1Doc)).not.toContain('Payment Receipts Applied Against This Invoice');
    expect(pdfText(cm1Doc)).not.toContain('CASH-001');
  });

  it('its challan ledger carries no GST details — and neither does a GST invoice ledger', () => {
    const s = state();
    const itemsOf = (id: string) => Object.values(s.invoiceItems).filter((i) => i.invoice_id === id);

    // The ledger built through the SAME assembly path the print preview and
    // the download/print actions use (mode 'ledger': ledger pages only).
    const ledgerDoc = buildInvoiceModeDoc(
      s.invoices[cm2], itemsOf(cm2), [], [], 'ledger', s
    );
    const ledgerText = pdfText(ledgerDoc);
    expect(ledgerText).toContain('CASH MEMO LEDGER');
    // The statement header shows the party and its contact details, but no
    // print date / GSTIN / document number.
    expect(ledgerText).toContain('Party Name:-');
    expect(ledgerText).toContain('Mobile:');
    expect(ledgerText).toContain('Address:');
    expect(ledgerText).not.toContain('Memo No:');
    expect(ledgerText).not.toContain('Invoice No:');
    expect(ledgerText).not.toContain('Print Date');
    // No GST identity anywhere: business header, customer line, or labels.
    expect(ledgerText).not.toContain('GSTIN');
    expect(ledgerText).not.toContain('PAN:');
    expect(ledgerText).not.toContain('Taxable'); // 'Amount' / 'Subtotal:' instead
    expect(ledgerText).toContain('Subtotal:');

    // The merged ledger + document names itself correctly for a cash memo.
    const bothDoc = buildInvoiceModeDoc(
      s.invoices[cm2], itemsOf(cm2), [], [], 'both', s
    );
    const bothText = pdfText(bothDoc);
    expect(bothText).toContain('CASH MEMO');
    expect(bothText).not.toContain('Tax Invoice');
    expect(bothText).toContain('Cash Memo Ledger + Cash Memo');

    // The ledger statement is deliberately identity-free for BOTH document
    // types: print date, GSTIN and document number are all omitted.
    const gstLedger = buildInvoiceModeDoc(
      s.invoices[gst1], itemsOf(gst1), [], [], 'ledger', s
    );
    const gstLedgerText = pdfText(gstLedger);
    expect(gstLedgerText).toContain('Mobile:');
    expect(gstLedgerText).not.toContain('GSTIN');
    expect(gstLedgerText).not.toContain('Print Date');

    // The GST invoice PAPER dropped the audit-link column too (both types).
    const gstPaper = buildInvoiceModeDoc(
      s.invoices[gst1], itemsOf(gst1), [], [], 'invoice', s
    );
    const gstText = pdfText(gstPaper);
    expect(gstText).toContain('TAX INVOICE');
    expect(gstText).not.toContain('AUDIT LINK');
    expect(gstText).not.toContain('Explicitly allocated');
  });
});
