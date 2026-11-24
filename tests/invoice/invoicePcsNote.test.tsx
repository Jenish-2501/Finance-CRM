// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { InvoicePrintView } from '../../src/components/invoice/InvoicePrintView';
import { LanguageProvider } from '../../src/i18n';

// The preview IS the PDF now: capture the exact jsPDF document the view hands
// to PdfPreview and assert on its text — the same bytes that Download saves
// and the printer receives. (jsdom has no createObjectURL, so the real viewer
// would render nothing; the mock also keeps that safe.)
const captured = vi.hoisted(() => ({ doc: null as unknown }));
vi.mock('../../src/components/common/PdfPreview', () => ({
  PdfPreview: ({ doc }: { doc: unknown }) => {
    captured.doc = doc;
    return null;
  },
}));

import type { useAccountingStore as useAccountingStoreType } from '../../src/store/accountingStore';

(globalThis as unknown as { window: unknown }).window ??= {};

let api: typeof useAccountingStoreType | undefined;
async function loadStore() {
  if (!api) api = (await import('../../src/store/accountingStore')).useAccountingStore;
  return api;
}

function pdfText(): string {
  const doc = captured.doc as { output: (type: 'arraybuffer') => ArrayBuffer } | null;
  if (!doc) throw new Error('preview never received a jsPDF document');
  // Strip NUL padding and unescape the PDF string literals to reconstruct
  // readable text (same recipe as the other PDF tests).
  return Buffer.from(doc.output('arraybuffer')).toString('latin1')
    .replace(/\0/g, '')
    .replace(/\\([()\\])/g, '$1');
}

afterEach(() => cleanup());

const now = () => new Date().toISOString();

// Piece-mapped products print their conversion on the tax invoice lines: a
// second line under the product name — "1 Pcs = 250 g" — so the Qty column
// reads as one statement with the weight, exactly like the challan and the
// per-invoice challan ledger already do.
describe('tax invoice lines print the per-piece conversion', () => {
  it('KG-billed line of a piece-mapped product carries "1 Pcs = 250 g"', async () => {
    const store = (await loadStore()).getState();
    const prod = store.createProduct(
      { product_name: 'Washer 250g', hsn_code: 'W-250', description: '', primary_unit_id: 'uom-gram', is_active: true }, 0
    );
    expect(store.savePieceWeightMapping(prod.id, 250).success).toBe(true);
    const mapping = store.getPieceWeightMapping(prod.id)!;
    store.createProductPrice({
      product_id: prod.id, unit_id: mapping.kgUnitId, price: 120,
      effective_from: new Date('2026-01-01T00:00:00Z').toISOString(), effective_to: null,
    });
    const cust = store.createCustomer({
      customer_name: 'B', customer_number: 'C-9101', pan: '', gst_number: '', mobile: '',
      address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
      credit_limit: 0, is_active: true,
    });
    const custId = cust.customer!.id;
    store.createStockReceipt(
      { supplierName: 'M', referenceNumber: 'P', receiptDate: now(), notes: '' },
      [{ productId: prod.id, unitId: mapping.pcsUnitId, quantity: 20, unitCost: 25 }]
    );
    store.dispatchBatchInventoryToCustomer({
      customerId: custId, referenceId: 'CH-NOTE-1',
      items: [{ productId: prod.id, unitId: mapping.pcsUnitId, quantity: 4 }],
    });
    const s = (await loadStore()).getState();
    const mov = Object.values(s.customerInventoryMovements).find((m) => m.reference_id === 'CH-NOTE-1')!;
    const inv = s.createInvoice({
      customerId: custId, billingPeriodStart: '2026-01-01', billingPeriodEnd: '2026-01-31',
      items: [{
        productId: prod.id, unitId: mapping.kgUnitId, quantity: 1, unitPrice: 120, discount: 0,
        movementAllocations: [{ movementId: mov.id, allocatedQuantity: 4 }],
      }],
      otherCharges: 0, notes: '', status: 'DRAFT', invoiceDate: now(),
    });
    expect(inv.success).toBe(true);
    const s2 = (await loadStore()).getState();
    render(
      <LanguageProvider>
        <InvoicePrintView
          invoice={s2.invoices[inv.invoiceId!]}
          items={Object.values(s2.invoiceItems).filter((i) => i.invoice_id === inv.invoiceId)}
          payments={[]}
          allocations={Object.values(s2.invoiceAllocations).filter((a) => a.invoice_id === inv.invoiceId)}
        />
      </LanguageProvider>
    );
    const text = pdfText();
    // The conversion sits under the product name, and the ≈ glyph stays banned.
    expect(text).toContain('1 Pcs = 250 g');
    expect(text).not.toContain('≈');
  });

  it('PCS-billed line of a piece-mapped product carries "1 Pcs = 250 g" too', async () => {
    const store = (await loadStore()).getState();
    const prod = store.createProduct(
      { product_name: 'Washer 250g PCS', hsn_code: 'W-250-P', description: '', primary_unit_id: 'uom-gram', is_active: true }, 0
    );
    expect(store.savePieceWeightMapping(prod.id, 250).success).toBe(true);
    const mapping = store.getPieceWeightMapping(prod.id)!;
    const cust = store.createCustomer({
      customer_name: 'C', customer_number: 'C-9102', pan: '', gst_number: '', mobile: '',
      address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
      credit_limit: 0, is_active: true,
    });
    const custId = cust.customer!.id;
    store.createStockReceipt(
      { supplierName: 'M', referenceNumber: 'P2', receiptDate: now(), notes: '' },
      [{ productId: prod.id, unitId: mapping.pcsUnitId, quantity: 50, unitCost: 10 }]
    );
    store.dispatchBatchInventoryToCustomer({
      customerId: custId, referenceId: 'CH-NOTE-2',
      items: [{ productId: prod.id, unitId: mapping.pcsUnitId, quantity: 4 }],
    });
    const s = (await loadStore()).getState();
    const mov = Object.values(s.customerInventoryMovements).find((m) => m.reference_id === 'CH-NOTE-2')!;
    const inv = s.createInvoice({
      customerId: custId, billingPeriodStart: '2026-01-01', billingPeriodEnd: '2026-01-31',
      items: [{
        productId: prod.id, unitId: mapping.pcsUnitId, quantity: 4, unitPrice: 30, discount: 0,
        movementAllocations: [{ movementId: mov.id, allocatedQuantity: 4 }],
      }],
      otherCharges: 0, notes: '', status: 'DRAFT', invoiceDate: now(),
    });
    expect(inv.success).toBe(true);
    const s2 = (await loadStore()).getState();
    render(
      <LanguageProvider>
        <InvoicePrintView
          invoice={s2.invoices[inv.invoiceId!]}
          items={Object.values(s2.invoiceItems).filter((i) => i.invoice_id === inv.invoiceId)}
          payments={[]}
          allocations={Object.values(s2.invoiceAllocations).filter((a) => a.invoice_id === inv.invoiceId)}
        />
      </LanguageProvider>
    );
    expect(pdfText()).toContain('1 Pcs = 250 g');
  });

  it('unmapped products print no conversion note', async () => {
    const store = (await loadStore()).getState();
    const prod = store.createProduct(
      { product_name: 'Plain Powder', hsn_code: 'POW-2', description: '', primary_unit_id: 'uom-gram', is_active: true }, 5
    );
    const cust = store.createCustomer({
      customer_name: 'D', customer_number: 'C-9103', pan: '', gst_number: '', mobile: '',
      address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
      credit_limit: 0, is_active: true,
    });
    const custId = cust.customer!.id;
    store.createStockReceipt(
      { supplierName: 'M', referenceNumber: 'P3', receiptDate: now(), notes: '' },
      [{ productId: prod.id, unitId: 'uom-gram', quantity: 5000, unitCost: 2 }]
    );
    store.dispatchBatchInventoryToCustomer({
      customerId: custId, referenceId: 'CH-NOTE-3',
      items: [{ productId: prod.id, unitId: 'uom-gram', quantity: 1000 }],
    });
    const s = (await loadStore()).getState();
    const mov = Object.values(s.customerInventoryMovements).find((m) => m.reference_id === 'CH-NOTE-3')!;
    const inv = s.createInvoice({
      customerId: custId, billingPeriodStart: '2026-01-01', billingPeriodEnd: '2026-01-31',
      items: [{
        productId: prod.id, unitId: 'uom-gram', quantity: 1000, unitPrice: 5, discount: 0,
        movementAllocations: [{ movementId: mov.id, allocatedQuantity: 1000 }],
      }],
      otherCharges: 0, notes: '', status: 'DRAFT', invoiceDate: now(),
    });
    expect(inv.success).toBe(true);
    const s2 = (await loadStore()).getState();
    render(
      <LanguageProvider>
        <InvoicePrintView
          invoice={s2.invoices[inv.invoiceId!]}
          items={Object.values(s2.invoiceItems).filter((i) => i.invoice_id === inv.invoiceId)}
          payments={[]}
          allocations={Object.values(s2.invoiceAllocations).filter((a) => a.invoice_id === inv.invoiceId)}
        />
      </LanguageProvider>
    );
    expect(pdfText()).not.toContain('Pcs =');
  });
});
