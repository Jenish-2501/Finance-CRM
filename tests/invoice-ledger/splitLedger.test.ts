import { describe, it, expect } from 'vitest';
import { buildInvoiceLedgerModel } from '../../src/utils/invoiceLedger';
import type {
  Invoice, InvoiceItem, CustomerInventoryMovement, Product, UnitOfMeasure
} from '../../src/types/database';

const invoice = (customerId: string): Invoice => ({
  id: 'inv-1', invoice_number: '1', customer_id: customerId,
  invoice_date: '2026-01-20T06:00:00Z', fy: '2025-26',
  billing_period_start: '2026-01-01', billing_period_end: '2026-01-31',
  status: 'FINALIZED', subtotal: 100, discount: 0, taxable_amount: 100,
  cgst: 0, sgst: 0, igst: 0, other_charges: 0, grand_total: 100,
  customer_snapshot: {
    customer_name: 'Parent Firm', customer_number: 'C-1', pan: '', gst_number: '',
    email: '', mobile: '', address: '', city: '', state: '', country: '', postal_code: '', state_code: '24'
  },
  business_snapshot: {
    business_name: 'B', legal_name: '', gst_number: '', pan: '', address: '', city: '', state: '',
    country: '', postal_code: '', phone: '', email: '', website: '', state_code: '24'
  },
  bank_snapshot: { bank_name: '', bank_account_number: '', ifsc: '', branch: '' },
  notes: '', created_at: '', updated_at: ''
} as Invoice);

const item = {
  id: 'it-1', invoice_id: 'inv-1', product_id: 'p1', product_name_snapshot: 'Widget',
  hsn_snapshot: 'H', unit_id: 'u1', uom_snapshot: 'PCS', quantity: 10,
  unit_price: 10, taxable_amount: 100
} as unknown as InvoiceItem;

const movement = (customerId: string): CustomerInventoryMovement => ({
  id: 'm-1', customer_id: customerId, movement_type: 'DISPATCH',
  movement_date: '2026-01-10T06:00:00Z', reference_id: 'CH-1',
  product_id: 'p1', quantity: 10, unit_id: 'u1'
} as unknown as CustomerInventoryMovement);

function modelFor(customerId: string) {
  return buildInvoiceLedgerModel({
    invoice: invoice(customerId),
    items: [item],
    allocations: [], // the old split-bill case: no stored links at all
    movements: { 'm-1': movement(customerId) },
    products: { p1: { id: 'p1', product_name: 'Widget', hsn_code: 'H', primary_unit_id: 'u1' } as Product },
    uoms: { u1: { id: 'u1', code: 'PCS' } as UnitOfMeasure },
    productUnits: {},
    getPieceWeightMapping: () => null
  });
}

describe('split-bill ledger', () => {
  it('falls back to the parent firm’s challans when the bill has no allocations', () => {
    const model = modelFor('parent');
    expect(model.rows).toHaveLength(1);
    expect(model.rows[0].challanRef).toBe('CH-1');
    expect(model.summaries[0].netQty).toBe(10);
  });

  it('does not borrow another firm’s movements', () => {
    const model = modelFor('child');
    expect(model.rows).toHaveLength(1); // a child's own challans are still its own
    const parentBill = buildInvoiceLedgerModel({
      invoice: invoice('parent'), items: [item], allocations: [],
      movements: { 'm-1': movement('child') },
      products: { p1: { id: 'p1', product_name: 'Widget', hsn_code: 'H', primary_unit_id: 'u1' } as Product },
      uoms: { u1: { id: 'u1', code: 'PCS' } as UnitOfMeasure },
      productUnits: {}, getPieceWeightMapping: () => null
    });
    expect(parentBill.rows).toHaveLength(0);
  });
});
