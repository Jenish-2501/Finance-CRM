import { describe, it, expect, beforeAll } from 'vitest';
import type { jsPDF } from 'jspdf';
import type { useAccountingStore as useAccountingStoreType } from '../../src/store/accountingStore';
import { buildInvoicePdf } from '../../src/utils/pdfDocuments';

// HSN replaces the SKU everywhere (migration 0024): the business-level
// default HSN (Settings → Business) prefills new products — still editable
// per product — invoice items freeze hsn_snapshot at billing time, and the
// printed papers carry an HSN column instead of SKU.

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

const pdfText = (doc: jsPDF) =>
  Buffer.from(doc.output('arraybuffer'))
    .toString('latin1')
    .replace(/\0/g, '')
    .replace(/\\([()\\])/g, '$1');

describe('HSN replaces SKU — business default prefills products, papers print HSN', () => {
  let productId = '';
  let explicitId = '';
  let customerId = '';
  let invoiceId = '';

  beforeAll(async () => {
    api = await loadStore();
    const st = state();

    // The business-level default the client sets once in Settings.
    st.updateBusinessSettings({ default_hsn_code: '7318' });
    await tick();

    // Omitted HSN → the business default fills in.
    const auto = st.createProduct(
      { product_name: 'Default HSN Widget', gujarati_name: null, description: '', primary_unit_id: 'uom-pcs', is_active: true },
      100
    );
    productId = auto.id;
    await tick();

    // Explicit HSN wins over the default.
    const explicit = st.createProduct(
      { product_name: 'Custom HSN Widget', gujarati_name: null, hsn_code: '9999', description: '', primary_unit_id: 'uom-pcs', is_active: true },
      100
    );
    explicitId = explicit.id;
    await tick();

    customerId = st.createCustomer({
      customer_name: 'HSN Buyer', customer_number: 'C-HSN1', pan: '', gst_number: '24AACCA1234A1Z5', mobile: '',
      address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
      credit_limit: 0, is_active: true
    }).customer!.id;
    await tick();

    st.createStockReceipt(
      { supplierName: 'S', referenceNumber: 'CH-HSN', receiptDate: now(), notes: '' },
      [{ productId, unitId: 'uom-pcs', quantity: 500, unitCost: 10 }]
    );
    const disp = st.dispatchBatchInventoryToCustomer({
      customerId, referenceId: 'CH-HSN-1', movementDate: now(),
      items: [{ productId, unitId: 'uom-pcs', quantity: 10 }]
    });
    expect(disp.success).toBe(true);
    const mov = Object.values(state().customerInventoryMovements).find((m) => m.reference_id === 'CH-HSN-1')!;

    const inv = st.createInvoice({
      customerId,
      billingPeriodStart: '2026-01-01', billingPeriodEnd: '2026-01-31',
      items: [{ productId, unitId: 'uom-pcs', quantity: 10, unitPrice: 100, movementAllocations: [{ movementId: mov.id, allocatedQuantity: 10 }] }],
      otherCharges: 0, notes: '', status: 'FINALIZED', invoiceDate: at('2026-01-10')
    });
    expect(inv.success).toBe(true);
    invoiceId = inv.invoiceId!;
  });

  it('prefills the business default HSN, lets an explicit code win, snapshots it on items', () => {
    const s = state();
    expect(s.products[productId].hsn_code).toBe('7318');
    expect(s.products[explicitId].hsn_code).toBe('9999');

    // The invoice item froze the product's HSN at billing time.
    const items = Object.values(s.invoiceItems).filter((i) => i.invoice_id === invoiceId);
    expect(items).toHaveLength(1);
    expect(items[0].hsn_snapshot).toBe('7318');

    // Per-product edit path (product detail → save) works.
    state().updateProduct(productId, { hsn_code: '7326' });
    expect(state().products[productId].hsn_code).toBe('7326');
  });

  it('prints an HSN column on the tax invoice — never SKU', () => {
    const s = state();
    const doc = buildInvoicePdf({
      invoice: s.invoices[invoiceId],
      items: Object.values(s.invoiceItems).filter((i) => i.invoice_id === invoiceId),
      payments: [],
      allocations: []
    });
    const text = pdfText(doc);
    expect(text).toContain('HSN');
    expect(text).not.toContain('SKU');
  });
});
