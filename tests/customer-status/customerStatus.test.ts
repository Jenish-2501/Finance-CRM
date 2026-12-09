import { describe, it, expect } from 'vitest';
import { isCustomerSelectable, selectableCustomers } from '../../src/utils/customerStatus';
import type {
  Customer, CustomerInventoryMovement, Invoice, InvoiceCustomerInventoryAllocation
} from '../../src/types/database';

const customer = (id: string, active: boolean): Customer => ({
  id, customer_name: id, customer_number: id, pan: '', gst_number: '', mobile: '',
  address: '', city: '', state: '', country: '', postal_code: '', is_active: active,
  created_at: '', updated_at: ''
} as Customer);

const movement = (id: string, customerId: string): CustomerInventoryMovement => ({
  id, customer_id: customerId, reference_id: id, movement_type: 'DISPATCH',
  movement_date: '2026-01-01T06:00:00Z', product_id: 'p1', unit_id: 'uom-pcs', quantity: 1
} as unknown as CustomerInventoryMovement);

const allocation = (id: string, invoiceId: string, movementId: string): InvoiceCustomerInventoryAllocation => ({
  id, invoice_id: invoiceId, customer_inventory_movement_id: movementId,
  allocated_quantity: 1, created_at: ''
} as InvoiceCustomerInventoryAllocation);

const invoice = (id: string, status: 'FINALIZED' | 'CANCELLED'): Invoice => ({
  id, status
} as unknown as Invoice);

describe('soft-disabled customer visibility', () => {
  const movements = { m1: movement('m1', 'c2'), m2: movement('m2', 'c3') };
  const allocations = {
    a1: allocation('a1', 'f1', 'm2'),
    a2: allocation('a2', 'x1', 'm1')
  };
  const invoices = { f1: invoice('f1', 'FINALIZED'), x1: invoice('x1', 'CANCELLED') };

  it('keeps active customers selectable', () => {
    expect(isCustomerSelectable(customer('c1', true), movements, allocations, invoices)).toBe(true);
  });

  it('hides a disabled customer with no movements', () => {
    expect(isCustomerSelectable(customer('c4', false), movements, allocations, invoices)).toBe(false);
  });

  it('keeps a disabled customer visible while it has an unbilled challan', () => {
    // m1's only allocation is on a CANCELLED invoice, so it is still unbilled.
    expect(isCustomerSelectable(customer('c2', false), movements, allocations, invoices)).toBe(true);
  });

  it('hides a disabled customer once its movements are billed', () => {
    expect(isCustomerSelectable(customer('c3', false), movements, allocations, invoices)).toBe(false);
  });

  it('returns only selectable customers for pickers', () => {
    const result = selectableCustomers(
      { c1: customer('c1', true), c2: customer('c2', false), c3: customer('c3', false) },
      movements, allocations, invoices
    );
    expect(Object.keys(result).sort()).toEqual(['c1', 'c2']);
  });
});
