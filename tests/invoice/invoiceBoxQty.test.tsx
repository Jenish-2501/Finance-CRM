// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { InvoicePrintView } from '../../src/components/invoice/InvoicePrintView';
import { LanguageProvider } from '../../src/i18n';

// The preview IS the PDF: capture the exact jsPDF document and read its text —
// the same bytes Download saves and the printer receives.
const captured = vi.hoisted(() => ({ doc: null as unknown }));
vi.mock('../../src/components/common/PdfPreview', () => ({
  PdfPreview: ({ doc }: { doc: unknown }) => {
    captured.doc = doc;
    return null;
  },
}));

import type { useAccountingStore as useAccountingStoreType } from '../../src/store/accountingStore';
import { buildInvoiceModeDoc } from '../../src/utils/invoiceDocs';

(globalThis as unknown as { window: unknown }).window ??= {};

let api: typeof useAccountingStoreType | undefined;
async function loadStore() {
  if (!api) api = (await import('../../src/store/accountingStore')).useAccountingStore;
  return api;
}

type PdfDoc = { output: (type: 'arraybuffer') => ArrayBuffer };

function docText(doc: PdfDoc): string {
  return Buffer.from(doc.output('arraybuffer')).toString('latin1')
    .replace(/\0/g, '')
    .replace(/\\([()\\])/g, '$1');
}

function pdfText(): string {
  const doc = captured.doc as PdfDoc | null;
  if (!doc) throw new Error('preview never received a jsPDF document');
  return docText(doc);
}

afterEach(() => cleanup());

const at = (day: string) => new Date(`${day}T06:00:00.000Z`).toISOString();
const tick = () => new Promise((r) => setTimeout(r, 3));

// A period's 50 boxes + 3 loose pieces must print as "50 BOX" / "3 PCS" inside
// the Qty cell — never as the fractional "50.15 BOX" the arithmetic works in.
describe('tax invoice Qty cell splits mixed BOX + PCS quantities', () => {
  it('prints 50 BOX and 3 PCS on separate lines of the same Qty cell', async () => {
    const store = (await loadStore()).getState();
    // 1 BOX = 20 PCS, BOX price ₹200 (PCS derives to ₹10).
    const prod = store.createProduct(
      {
        product_name: 'Polycorn Box', gujarati_name: null, hsn_code: '3923', description: '',
        primary_unit_id: 'uom-pcs', is_active: true
      },
      200,
      20
    );
    const box = store.getBoxMapping(prod.id)!;
    const custId = store.createCustomer({
      customer_name: 'Box Buyer', customer_number: 'C-BQX1', pan: '', gst_number: '', mobile: '',
      address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
      credit_limit: 0, is_active: true
    }).customer!.id;
    await tick();

    store.createStockReceipt(
      { supplierName: 'Supplier', referenceNumber: 'BOX-QTY-R1', receiptDate: at('2026-06-01'), notes: '' },
      [{ productId: prod.id, unitId: box.pcsUnitId, quantity: 5000, unitCost: 5 }]
    );
    expect(
      store.dispatchBatchInventoryToCustomer({
        customerId: custId, referenceId: 'CH-BOX-1', movementDate: at('2026-06-05'),
        items: [{ productId: prod.id, unitId: box.boxUnitId, quantity: 50 }]
      }).success
    ).toBe(true);
    await tick();
    expect(
      store.dispatchBatchInventoryToCustomer({
        customerId: custId, referenceId: 'CH-BOX-2', movementDate: at('2026-06-06'),
        items: [{ productId: prod.id, unitId: box.pcsUnitId, quantity: 3 }]
      }).success
    ).toBe(true);
    await tick();

    const s = (await loadStore()).getState();
    const inv = s.createInvoiceFromPeriod({
      customerId: custId, periodStart: '2026-06-01', periodEnd: '2026-06-30', status: 'DRAFT'
    });
    expect(inv.success).toBe(true);

    const s2 = (await loadStore()).getState();
    const items = Object.values(s2.invoiceItems).filter((i) => i.invoice_id === inv.invoiceId);
    // Stored quantity stays in BOX: 50 boxes + 3 of 20 pieces = 50.15 BOX.
    expect(items).toHaveLength(1);
    expect(items[0].quantity).toBe(50.15);

    render(
      <LanguageProvider>
        <InvoicePrintView
          invoice={s2.invoices[inv.invoiceId!]}
          items={items}
          payments={[]}
          allocations={Object.values(s2.invoiceAllocations).filter((a) => a.invoice_id === inv.invoiceId)}
        />
      </LanguageProvider>
    );

    const text = pdfText();
    expect(text).toContain('50 BOX');
    expect(text).toContain('3 PCS');
    expect(text).not.toContain('50.15 BOX');

    // The ledger document draws from the same model: its Net Quantity table's
    // Delivered/Net cells and the challan trail must split identically.
    const ledgerText = docText(
      buildInvoiceModeDoc(
        s2.invoices[inv.invoiceId!],
        items,
        [],
        Object.values(s2.invoiceAllocations).filter((a) => a.invoice_id === inv.invoiceId),
        'ledger',
        s2
      )
    );
    expect(ledgerText).toContain('50 BOX');
    expect(ledgerText).toContain('3 PCS');
    expect(ledgerText).not.toContain('50.15');
  });
});
