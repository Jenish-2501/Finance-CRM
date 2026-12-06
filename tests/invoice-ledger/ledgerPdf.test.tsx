import { describe, it, expect, beforeAll } from 'vitest';
import type jsPDF from 'jspdf';
import { buildInvoiceModeDoc, invoiceDocFilename } from '../../src/utils/invoiceDocs';
import { buildInvoiceLedgerModel } from '../../src/utils/invoiceLedger';
import { PRINT_FONT } from '../../src/utils/pdfDocuments';
import { formatINR, roundCurrency } from '../../src/utils/calculations';
import type { useAccountingStore as useAccountingStoreType } from '../../src/store/accountingStore';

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
const at = (day: string) => new Date(`${day}T06:00:00.000Z`).toISOString();
const tick = () => new Promise((r) => setTimeout(r, 3));

// Same money string the PDF prints (rs() is the builder's private ₹ → "Rs. " swap).
const rsOf = (n: number) => formatINR(n).replace(/₹/g, 'Rs. ');

// jsPDF's WinAnsi text runs live in the PDF string literals; NUL bytes appear
// only when a non-WinAnsi char (e.g. "≈") forced a UTF-16-style run. Strip
// padding and unescape \( \) \\ to reconstruct readable text.
const pdfText = (doc: jsPDF) =>
  Buffer.from(doc.output('arraybuffer'))
    .toString('latin1')
    .replace(/\0/g, '')
    .replace(/\\([()\\])/g, '$1');

/** Font size of every text run rendering exactly `needle` (uncompressed stream). */
function textRuns(doc: jsPDF, needle: string): Array<{ size: number }> {
  const runs: Array<{ size: number }> = [];
  const raw = Buffer.from(doc.output('arraybuffer') as ArrayBuffer).toString('latin1');
  // Escaped parentheses inside a run (e.g. a section heading) must not end the
  // Tj literal, so capture escapes before unescaping.
  const re = /\/(F\d+) ([\d.]+) Tf|(-?[\d.]+) (-?[\d.]+) Td|\(((?:[^()\\]|\\.)*)\) Tj/g;
  let size = 0;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    if (m[2] !== undefined) size = Number(m[2]);
    else if (m[5] !== undefined && m[5].replace(/\\([()\\])/g, '$1') === needle) runs.push({ size });
  }
  return runs;
}

let custId = '';
let prodA = ''; // plain PCS (₹100)
let prodB = ''; // piece-mapped, billed in KG (₹200/KG)
let pcsB = '';
let kgB = '';
let invId = '';
let f1Id = ''; // February FINALIZED bill, partly paid
let f2Id = ''; // February FINALIZED bill, unpaid

beforeAll(async () => {
  api = await loadStore();
  const st = state();

  const a = st.createProduct(
    { product_name: 'Ledger PCS Widget', gujarati_name: null, hsn_code: 'LED-A', description: '', primary_unit_id: 'uom-pcs', is_active: true },
    100
  );
  prodA = a.id;
  await tick();

  const b = st.createProduct(
    { product_name: 'Ledger KG Widget', gujarati_name: null, hsn_code: 'LED-B', description: '', primary_unit_id: 'uom-gram', is_active: true },
    0
  );
  prodB = b.id;
  await tick();
  expect(st.savePieceWeightMapping(prodB, 500).success).toBe(true);
  await tick();
  const m = st.getPieceWeightMapping(prodB)!;
  pcsB = m.pcsUnitId;
  kgB = m.kgUnitId;
  st.createProductPrice({
    product_id: prodB, unit_id: kgB, price: 200,
    effective_from: new Date('2026-01-01T00:00:00Z').toISOString(), effective_to: null
  });
  await tick();

  custId = st.createCustomer({
    customer_name: 'Ledger Co', customer_number: 'C-L1', pan: '', gst_number: '24ABCDEF1234A1Z5', mobile: '9876500000',
    address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
    credit_limit: 0, is_active: true
  }).customer!.id;
  await tick();

  st.createStockReceipt(
    { supplierName: 'S', referenceNumber: 'PL1', receiptDate: now(), notes: '' },
    [{ productId: prodA, unitId: 'uom-pcs', quantity: 5000, unitCost: 10 }]
  );
  st.createStockReceipt(
    { supplierName: 'S', referenceNumber: 'PL2', receiptDate: now(), notes: '' },
    [{ productId: prodB, unitId: pcsB, quantity: 5000, unitCost: 50 }]
  );

  // One period, two products, deliveries and returns — the full ledger story:
  // A: 500 out / 200 back → 300 PCS × 100 = 30,000
  // B: 100 PCS (= 50 KG) out / 40 PCS (= 20 KG) back → 30 KG × 200 = 6,000
  // February predecessor bills give the ledger its previous-outstanding
  // section: F1 partly paid, F2 untouched, both FINALIZED.
  expect(
    st.dispatchBatchInventoryToCustomer({
      customerId: custId, referenceId: 'CH-L-F1', movementDate: at('2026-02-05'),
      items: [{ productId: prodA, unitId: 'uom-pcs', quantity: 100 }]
    }).success
  ).toBe(true);
  await tick();
  const f1 = st.createInvoiceFromPeriod({
    customerId: custId, periodStart: '2026-02-01', periodEnd: '2026-02-08',
    status: 'FINALIZED', invoiceDate: at('2026-02-10')
  });
  expect(f1.success).toBe(true);
  f1Id = f1.invoiceId!;
  await tick();
  expect(
    st.createInvoicePayment({
      invoiceId: f1Id, amount: 4000, paymentMethod: 'CASH',
      referenceNumber: '', notes: '', paymentDate: at('2026-02-20')
    }).success
  ).toBe(true);
  await tick();
  expect(
    st.dispatchBatchInventoryToCustomer({
      customerId: custId, referenceId: 'CH-L-F2', movementDate: at('2026-02-15'),
      items: [{ productId: prodA, unitId: 'uom-pcs', quantity: 50 }]
    }).success
  ).toBe(true);
  await tick();
  const f2 = st.createInvoiceFromPeriod({
    customerId: custId, periodStart: '2026-02-09', periodEnd: '2026-02-28',
    status: 'FINALIZED', invoiceDate: at('2026-02-25')
  });
  expect(f2.success).toBe(true);
  f2Id = f2.invoiceId!;
  await tick();

  expect(
    st.dispatchBatchInventoryToCustomer({
      customerId: custId, referenceId: 'CH-L-A1', movementDate: at('2026-03-05'),
      items: [
        { productId: prodA, unitId: 'uom-pcs', quantity: 500 },
        { productId: prodB, unitId: pcsB, quantity: 100 }
      ]
    }).success
  ).toBe(true);
  await tick();
  expect(
    st.returnBatchFromCustomer({
      customerId: custId, referenceId: 'RS-L-A1', movementDate: at('2026-03-10'),
      items: [
        { productId: prodA, unitId: 'uom-pcs', quantity: 200 },
        { productId: prodB, unitId: pcsB, quantity: 40 }
      ]
    }).success
  ).toBe(true);
  await tick();

  const res = st.createInvoiceFromPeriod({
    customerId: custId, periodStart: '2026-03-01', periodEnd: '2026-03-31', status: 'DRAFT',
    // Pinned so the ledger's previous-outstanding anchor month is stable.
    invoiceDate: at('2026-03-31')
  });
  expect(res.success).toBe(true);
  invId = res.invoiceId!;
});

describe('invoice challan ledger documents', () => {
  const pieces = () => {
    const s = state();
    const invoice = s.invoices[invId];
    return {
      invoice,
      items: Object.values(s.invoiceItems).filter((i) => i.invoice_id === invId),
      payments: Object.values(s.invoicePayments).filter((p) => p.invoice_id === invId),
      allocations: Object.values(s.invoiceAllocations).filter((a) => a.invoice_id === invId),
      s
    };
  };

  it('the invoice document stays a pure TAX INVOICE', () => {
    const { invoice, items, payments, allocations, s } = pieces();
    const text = pdfText(buildInvoiceModeDoc(invoice, items, payments, allocations, 'invoice', s));
    expect(text).toContain('TAX INVOICE');
    expect(text).not.toContain('CHALLAN LEDGER');
    expect(invoiceDocFilename(invoice, 'invoice')).toBe(`Invoice-${invoice.invoice_number}.pdf`);
  });

  it('the ledger document lists both challans, both types, and the net', () => {
    const { invoice, items, payments, allocations, s } = pieces();
    const text = pdfText(buildInvoiceModeDoc(invoice, items, payments, allocations, 'ledger', s));
    expect(text).toContain('CHALLAN LEDGER');
    expect(text).toContain('DELIVERY');
    expect(text).toContain('RETURN');
    expect(text).toContain('CH-L-A1');
    expect(text).toContain('RS-L-A1');
    expect(text).toContain('NET QUANTITY BILLED');
    expect(text).toContain(invoice.invoice_number);
    // Piece-mapped rows print their conversion under the product name —
    // the movements rows (LED-B delivery + return) AND the net-billed
    // summary row: 3 notes on the ledger paper.
    expect(text.split('1 Pcs = 500 g').length - 1).toBe(3);
    // Quantities print in the movement's own units, plus KG weights for the
    // piece-mapped PCS rows (100 PCS × 500 g = 50 KG). Return rows lead with
    // a minus — the paper itself shows what came back.
    expect(text).toContain('500');
    expect(text).toContain('-200');
    expect(text).toContain('-40');
    expect(text).toContain('50 KG');
    expect(text).toContain('-20 KG');
    // Merged cells: each challan spans two product rows, so its reference
    // prints exactly ONCE (a repeated ref would mean the rowSpan collapsed).
    expect(text.split('CH-L-A1').length - 1).toBe(1);
    expect(text.split('RS-L-A1').length - 1).toBe(1);
    // Outstanding summary: previous months pending month-wise + this bill's
    // own row, closing with ONE total — everything still to settle till now.
    expect(text).toContain('OUTSTANDING SUMMARY');
    expect(text).toContain('02/2026');
    const febTotal = roundCurrency(
      s.getInvoiceOutstanding(f1Id).outstanding + s.getInvoiceOutstanding(f2Id).outstanding
    );
    expect(text).toContain(rsOf(febTotal));
    expect(text).toContain('03/2026 (This Bill)');
    expect(text).toContain('Total - Previous Months');
    expect(text).toContain('Total Pending Till Now');
    expect(text).toContain(rsOf(roundCurrency(febTotal + invoice.grand_total)));
    // ASCII-only theme: the ≈ glyph never enters the PDF (WinAnsi garbage).
    expect(text).not.toContain('≈');
    expect(invoiceDocFilename(invoice, 'ledger')).toBe(`ChallanLedger-${invoice.invoice_number}.pdf`);
  });

  it('prints the enlarged non-challan type scale', () => {
    const { invoice, items, payments, allocations, s } = pieces();
    const doc = buildInvoiceModeDoc(invoice, items, payments, allocations, 'ledger', s);

    // Movement rows (challan refs) and the per-line summary use the body size.
    const challan = textRuns(doc, 'CH-L-A1');
    expect(challan).toHaveLength(1);
    expect(challan[0].size).toBe(PRINT_FONT.body);

    const product = textRuns(doc, 'Ledger PCS Widget');
    expect(product.length).toBeGreaterThanOrEqual(1);
    for (const run of product) expect(run.size).toBe(PRINT_FONT.body);

    // Section headings follow the same scale.
    const label = textRuns(doc, 'NET QUANTITY BILLED (DELIVERY - RETURN)');
    expect(label).toHaveLength(1);
    expect(label[0].size).toBe(PRINT_FONT.label);
  });

  it('a first-of-history bill shows only its month row and the pending total', () => {
    const s = state();
    // February is the oldest billing month here: F1's ledger has no previous
    // month rows — but the anchor month itself holds TWO unsettled bills
    // (F1 + F2), so one bold "(This Month)" row carries both and the section
    // closes with the grand total.
    const f1 = s.invoices[f1Id];
    const text = pdfText(buildInvoiceModeDoc(
      f1,
      Object.values(s.invoiceItems).filter((i) => i.invoice_id === f1Id),
      Object.values(s.invoicePayments).filter((p) => p.invoice_id === f1Id),
      Object.values(s.invoiceAllocations).filter((a) => a.invoice_id === f1Id),
      'ledger',
      s
    ));
    expect(text).toContain('OUTSTANDING SUMMARY');
    expect(text).toContain('02/2026 (This Month)');
    expect(text).not.toContain('02/2026 (This Bill)'); // 2 unsettled bills share the month
    expect(text).not.toContain('Total - Previous Months'); // nothing older is pending
    expect(text).toContain('Total Pending Till Now');
    const monthDue = roundCurrency(
      s.getInvoiceOutstanding(f1Id).outstanding + s.getInvoiceOutstanding(f2Id).outstanding
    );
    expect(text).toContain(rsOf(monthDue));
  });

  it('the combined document merges ledger pages first, then the invoice', () => {
    const { invoice, items, payments, allocations, s } = pieces();
    const doc = buildInvoiceModeDoc(invoice, items, payments, allocations, 'both', s);
    expect(doc.getNumberOfPages()).toBe(2);
    const text = pdfText(doc);
    expect(text).toContain('CHALLAN LEDGER');
    expect(text).toContain('TAX INVOICE');
    expect(invoiceDocFilename(invoice, 'both')).toBe(`Invoice-Ledger-${invoice.invoice_number}.pdf`);
  });

  it('prints the business order number on the invoice and its challan ledger', () => {
    const { invoice, items, payments, allocations } = pieces();
    // Fixture invoices were billed before the field existed (snapshot order_number
    // is '') — exactly the legacy case the live-settings fallback must cover.
    const orderNo = '+91 98250 99999';
    state().updateBusinessSettings({ order_number: orderNo });
    try {
      // Re-read the state AFTER the settings update — the doc builder takes
      // the live businessSettings slice.
      const s = state();
      const invoiceText = pdfText(buildInvoiceModeDoc(invoice, items, payments, allocations, 'invoice', s));
      expect(invoiceText).toContain(`Order No: ${orderNo}`);
      const ledgerText = pdfText(buildInvoiceModeDoc(invoice, items, payments, allocations, 'ledger', s));
      expect(ledgerText).toContain(`Order No: ${orderNo}`);
    } finally {
      state().updateBusinessSettings({ order_number: '' });
    }
    // Cleared again → the line disappears from both documents.
    const sAfter = state();
    expect(
      pdfText(buildInvoiceModeDoc(invoice, items, payments, allocations, 'invoice', sAfter))
    ).not.toContain('Order No:');
  });

  it('the ledger model reproduces the net from the allocations alone', () => {
    const { invoice, items, allocations, s } = pieces();
    const model = buildInvoiceLedgerModel({
      invoice,
      items,
      allocations,
      movements: s.customerInventoryMovements,
      products: s.products,
      uoms: s.uoms,
      productUnits: s.productUnits,
      getPieceWeightMapping: s.getPieceWeightMapping
    });
    expect(model.customerName).toBe('Ledger Co');
    expect(model.rows).toHaveLength(4); // 2 products × (delivery + return)
    expect(model.rows.every((r) => !r.broughtForward)).toBe(true);
    // Rows sort by date: both deliveries first, then both returns.
    expect(model.rows.map((r) => r.kind)).toEqual(['DELIVERY', 'DELIVERY', 'RETURN', 'RETURN']);
    // Every movement row carries the per-piece weight of its product's
    // mapping (the PDF prints it under the name) — mapped vs plain.
    expect(model.rows.filter((r) => r.hsn === 'LED-B').every((r) => r.gramsPerPiece === 500)).toBe(true);
    expect(model.rows.filter((r) => r.hsn === 'LED-A').every((r) => r.gramsPerPiece === null)).toBe(true);

    const byHsn = new Map(model.summaries.map((sm) => [sm.hsn, sm]));
    const a = byHsn.get('LED-A')!;
    expect(a.deliveredQty).toBe(500);
    expect(a.returnedQty).toBe(200);
    expect(a.netQty).toBe(300);
    // Inclusive mode (the business default): the fixture prices are what the
    // customer pays, so the ledger's taxable value is back-computed out of
    // the gross (30000 ÷ 1.05).
    expect(a.taxableValue).toBe(28571.43);
    expect(a.weightKg).toBeNull(); // PCS product — no weight
    expect(a.gramsPerPiece).toBeNull(); // plain PCS — no conversion note

    const b = byHsn.get('LED-B')!;
    expect(b.deliveredQty).toBe(50); // 100 PCS × 500 g → KG
    expect(b.returnedQty).toBe(20);
    expect(b.netQty).toBe(30);
    expect(b.taxableValue).toBe(5714.29); // 6000 ÷ 1.05
    expect(b.weightKg).toBe(30);
    expect(b.gramsPerPiece).toBe(500); // the conversion the KG math used

    expect(model.totalTaxable).toBe(34285.72);
    // Built without whole-customer slices: no outstanding summary at all.
    expect(model.previousOutstanding).toEqual({ months: [], total: 0, currentMonth: null, totalPending: 0 });
  });
});
