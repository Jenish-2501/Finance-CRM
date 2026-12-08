import { describe, it, expect } from 'vitest';

(globalThis as unknown as { window: unknown }).window ??= {};

async function loadStore() {
  return (await import('../../src/store/accountingStore')).useAccountingStore;
}

describe('manual invoice number at creation', () => {
  it('uses a typed free number and rejects a duplicate in the same financial year', async () => {
    const store = (await loadStore()).getState();
    const customer = store.createCustomer({
      customer_name: 'Number Test Co', customer_number: 'C-NUM1', pan: '', gst_number: '',
      mobile: '', address: '', city: 'Surat', state: 'Gujarat', country: 'India',
      postal_code: '', credit_limit: 0, is_active: true
    }).customer!;
    const product = store.createProduct(
      { product_name: 'Number Widget', hsn_code: 'N-1', description: '', primary_unit_id: 'uom-pcs', is_active: true },
      100
    );

    const base = {
      customerId: customer.id,
      billingPeriodStart: '2026-01-01',
      billingPeriodEnd: '2026-01-31',
      items: [{ productId: product.id, unitId: 'uom-pcs', quantity: 1, unitPrice: 100 }],
      status: 'FINALIZED' as const,
      invoiceDate: '2026-01-10T06:00:00.000Z'
    };

    const first = (await loadStore()).getState().createInvoice({ ...base, invoiceNumber: '2' });
    expect(first.success).toBe(true);
    expect((await loadStore()).getState().invoices[first.invoiceId!].invoice_number).toBe('2');

    const duplicate = (await loadStore()).getState().createInvoice({ ...base, invoiceNumber: '2' });
    expect(duplicate.success).toBe(false);
    expect(duplicate.error).toContain('already exists');

    // The same number is legal in a different financial year.
    const nextFy = (await loadStore()).getState().createInvoice({
      ...base,
      invoiceDate: '2025-01-10T06:00:00.000Z',
      billingPeriodStart: '2025-01-01',
      billingPeriodEnd: '2025-01-31',
      invoiceNumber: '2'
    });
    expect(nextFy.success).toBe(true);
  });
});
