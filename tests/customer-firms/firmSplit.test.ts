import { describe, it, expect } from 'vitest';
import { buildInvoiceLedgerModel } from '../../src/utils/invoiceLedger';

(globalThis as unknown as { window: unknown }).window ??= {};

async function loadStore() {
  return (await import('../../src/store/accountingStore')).useAccountingStore;
}

describe('customer firms — split one netted bill into one invoice per firm', () => {
  it('links firms to a parent, rejects cycles, and creates N invoices from a split', async () => {
    let api = (await loadStore()).getState();
    const parent = api.createCustomer({
      customer_name: 'Shree Traders Group', customer_number: 'C-FIRM1', pan: '', gst_number: '24AAAAA0001A1Z5',
      mobile: '', address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
      credit_limit: 0, is_active: true
    }).customer!;
    const firmB = api.createCustomer({
      customer_name: 'Shree Ganesh Jari', customer_number: 'C-FIRM2', pan: '', gst_number: '24BBBBB0002B2Z6',
      mobile: '', address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
      credit_limit: 0, is_active: true, parent_customer_id: parent.id, firm_label: 'Firm B'
    }).customer!;
    expect(firmB.parent_customer_id).toBe(parent.id);

    const cycle = api.updateCustomer(parent.id, { parent_customer_id: firmB.id });
    expect(cycle.success).toBe(false);
    expect(cycle.error).toContain('cycle');

    const product = api.createProduct(
      { product_name: 'Firm Split Widget', hsn_code: 'FS-1', description: '', primary_unit_id: 'uom-pcs', is_active: true },
      10
    );

    const lines = [{ productId: product.id, unitId: 'uom-pcs', unitPrice: 10 }];
    const bad = api.createInvoicesForFirms({
      splits: [
        { customerId: parent.id, items: [{ ...lines[0], quantity: 60 }] },
        { customerId: firmB.id, items: [{ ...lines[0], quantity: 50 }] }
      ],
      billingPeriodStart: '2026-01-01', billingPeriodEnd: '2026-01-31',
      status: 'FINALIZED', expectedQuantity: 100
    });
    expect(bad.success).toBe(false);

    api = (await loadStore()).getState();
    const good = api.createInvoicesForFirms({
      splits: [
        { customerId: parent.id, items: [{ ...lines[0], quantity: 60 }] },
        { customerId: firmB.id, items: [{ ...lines[0], quantity: 40 }] }
      ],
      billingPeriodStart: '2026-01-01', billingPeriodEnd: '2026-01-31',
      status: 'FINALIZED', expectedQuantity: 100
    });
    expect(good.success).toBe(true);
    expect(good.invoiceIds).toHaveLength(2);

    const state = (await loadStore()).getState();
    const invoices = good.invoiceIds.map((id) => state.invoices[id]);
    expect(invoices.map((i) => i.customer_id)).toEqual([parent.id, firmB.id]);
    const quantities = good.invoiceIds.map((id) =>
      Object.values(state.invoiceItems).filter((i) => i.invoice_id === id)[0].quantity
    );
    expect(quantities).toEqual([60, 40]);
    expect(invoices[0].invoice_number).not.toBe(invoices[1].invoice_number);
  });

  it('applies a whole-bill discount to the parent invoice only', async () => {
    let api = (await loadStore()).getState();
    const parent = api.createCustomer({
      customer_name: 'Discount Parent Group', customer_number: 'C-FDISC1', pan: '', gst_number: '24PPPPP0001P1Z5',
      mobile: '', address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
      credit_limit: 0, is_active: true
    }).customer!;
    const child = api.createCustomer({
      customer_name: 'Discount Child Firm', customer_number: 'C-FDISC2', pan: '', gst_number: '24QQQQQ0002Q2Z6',
      mobile: '', address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
      credit_limit: 0, is_active: true, parent_customer_id: parent.id, firm_label: 'Firm B'
    }).customer!;
    const product = api.createProduct(
      { product_name: 'Parent Discount Widget', hsn_code: 'PD-1', description: '', primary_unit_id: 'uom-pcs', is_active: true },
      100
    );
    const created = api.createInvoicesForFirms({
      splits: [
        { customerId: parent.id, items: [{ productId: product.id, unitId: 'uom-pcs', quantity: 6, unitPrice: 100 }] },
        { customerId: child.id, items: [{ productId: product.id, unitId: 'uom-pcs', quantity: 4, unitPrice: 100 }] }
      ],
      billingPeriodStart: '2026-07-01', billingPeriodEnd: '2026-07-31',
      status: 'FINALIZED', discountPercent: 10, discountAmount: 100,
      discountFirmId: parent.id, expectedQuantity: 10
    });
    expect(created.success).toBe(true);

    api = (await loadStore()).getState();
    const parentInvoice = api.invoices[created.invoiceIds[0]];
    const childInvoice = api.invoices[created.invoiceIds[1]];
    expect(parentInvoice.discount_amount).toBe(100);
    expect(childInvoice.discount_amount ?? 0).toBe(0);
    expect(childInvoice.discount_percent ?? 0).toBe(0);
  });

  it('links the netted challans to the parent invoice so its ledger shows movements', async () => {
    let api = (await loadStore()).getState();
    const parent = api.createCustomer({
      customer_name: 'Ledger Parent Group', customer_number: 'C-FLED1', pan: '', gst_number: '24LLLL0001L1Z5',
      mobile: '', address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
      credit_limit: 0, is_active: true
    }).customer!;
    const child = api.createCustomer({
      customer_name: 'Ledger Child Firm', customer_number: 'C-FLED2', pan: '', gst_number: '24MMMM0002M2Z6',
      mobile: '', address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
      credit_limit: 0, is_active: true, parent_customer_id: parent.id, firm_label: 'Firm B'
    }).customer!;
    const product = api.createProduct(
      { product_name: 'Split Ledger Widget', hsn_code: 'SL-1', description: '', primary_unit_id: 'uom-pcs', is_active: true },
      10
    );
    api.createStockReceipt(
      { supplierName: 'Mill', referenceNumber: 'PO-SL', receiptDate: '2026-06-01T06:00:00Z', notes: '' },
      [{ productId: product.id, unitId: 'uom-pcs', quantity: 100, unitCost: 5 }]
    );
    const dispatch = api.dispatchBatchInventoryToCustomer({
      customerId: parent.id, referenceId: 'CH-SPLIT-LEDGER', movementDate: '2026-06-10T06:00:00Z',
      items: [{ productId: product.id, unitId: 'uom-pcs', quantity: 50 }]
    });
    expect(dispatch.success).toBe(true);

    api = (await loadStore()).getState();
    const movements = Object.values(api.customerInventoryMovements).filter((m) => m.customer_id === parent.id);
    expect(movements.length).toBeGreaterThan(0);
    const movementAllocations = movements.map((m) => ({ movementId: m.id, allocatedQuantity: m.quantity }));

    const created = api.createInvoicesForFirms({
      splits: [
        {
          customerId: parent.id,
          items: [{ productId: product.id, unitId: 'uom-pcs', quantity: 30, unitPrice: 10, movementAllocations }]
        },
        {
          customerId: child.id,
          items: [{ productId: product.id, unitId: 'uom-pcs', quantity: 20, unitPrice: 10 }]
        }
      ],
      billingPeriodStart: '2026-06-01', billingPeriodEnd: '2026-06-30',
      status: 'FINALIZED', expectedQuantity: 50
    });
    expect(created.success).toBe(true);

    api = (await loadStore()).getState();
    const parentId = created.invoiceIds[0];
    const childId = created.invoiceIds[1];
    const allocsFor = (invoiceId: string) =>
      Object.values(api.invoiceAllocations).filter((a) => a.invoice_id === invoiceId);
    expect(allocsFor(parentId)).toHaveLength(movements.length);
    expect(allocsFor(childId)).toHaveLength(0);

    const model = buildInvoiceLedgerModel({
      invoice: api.invoices[parentId],
      items: Object.values(api.invoiceItems).filter((i) => i.invoice_id === parentId),
      allocations: allocsFor(parentId),
      movements: api.customerInventoryMovements,
      products: api.products,
      uoms: api.uoms,
      productUnits: api.productUnits,
      getPieceWeightMapping: api.getPieceWeightMapping
    });
    expect(model.rows.length).toBe(movements.length);
    expect(model.rows[0].challanRef).toBe('CH-SPLIT-LEDGER');
  });
});
