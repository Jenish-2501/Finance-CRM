import { describe, it, expect } from 'vitest';
import { buildProfitabilityModel } from '../../src/utils/profitability';
import type { Invoice, InvoiceItem, InvoicePayment, VendorPayment, Customer } from '../../src/types/database';

const invoice = (): Invoice => ({
  id: 'inv1', invoice_number: '1', customer_id: 'c1',
  invoice_date: '2026-01-10T06:00:00Z', fy: '2025-26',
  billing_period_start: '2026-01-01', billing_period_end: '2026-01-31',
  status: 'FINALIZED', subtotal: 1000, discount: 0, taxable_amount: 1000,
  cgst: 25, sgst: 25, igst: 0, other_charges: 0, grand_total: 1050,
  customer_snapshot: {} as Invoice['customer_snapshot'],
  business_snapshot: {} as Invoice['business_snapshot'],
  bank_snapshot: {} as Invoice['bank_snapshot'],
  notes: '', created_at: '', updated_at: ''
});
const item = (): InvoiceItem => ({
  id: 'it1', invoice_id: 'inv1', product_id: 'p1', product_name_snapshot: 'Widget',
  hsn_snapshot: '', unit_id: 'uom-pcs', uom_snapshot: 'PCS', quantity: 10,
  unit_price: 100, discount: 0, taxable_amount: 1000, gst_rate: 5,
  cgst: 25, sgst: 25, igst: 0, extra_charges: 0, line_total: 1050,
  cost_price_snapshot: 60, created_at: ''
});
const customerPayment = (): InvoicePayment => ({
  id: 'cp1', invoice_id: 'inv1', payment_date: '2026-01-15T06:00:00Z', amount: 900,
  payment_method: 'CASH', reference_number: '', notes: '', status: 'ACTIVE',
  created_at: '', updated_at: ''
});
const vendorPayment = (): VendorPayment => ({
  id: 'vp1', vendor_id: 'v1', payment_date: '2026-01-20T06:00:00Z', amount: 200,
  payment_method: 'CASH', reference_number: '', notes: '', status: 'ACTIVE',
  created_at: '', updated_at: ''
});

describe('profitability model', () => {
  it('computes cash income/expense and accrual margin from frozen cost', () => {
    const model = buildProfitabilityModel({
      invoices: { inv1: invoice() }, invoiceItems: { it1: item() },
      invoicePayments: { cp1: customerPayment() }, vendorPayments: { vp1: vendorPayment() },
      customers: { c1: { customer_name: 'Test Customer' } as Customer },
      from: '2026-01-01', to: '2026-01-31'
    });
    expect(model.cash).toEqual({ income: 900, expense: 200, net: 700 });
    expect(model.accrual).toMatchObject({ sales: 1000, cogs: 600, grossMargin: 400, gst: 50 });
    expect(model.byProduct[0]).toMatchObject({ productName: 'Widget', revenue: 1000, cost: 600, margin: 400 });
    expect(model.byCustomer[0]).toMatchObject({ customerName: 'Test Customer', margin: 400, collected: 900 });
  });
});
