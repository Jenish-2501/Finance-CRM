import { describe, it, expect } from 'vitest';

(globalThis as unknown as { window: unknown }).window ??= {};

import type { Invoice } from '../../src/types/database';
import {
  computeDiscountAmount,
  invoiceDiscountAmount,
  invoiceNetPayable,
  invoiceRawPayable,
  invoiceRoundOff,
  applyInvoiceDiscount,
  normalizeDiscountPercent,
  resolveDiscountInput,
  percentFromAmount,
  clampDiscountAmount
} from '../../src/utils/invoiceDiscount';
import { buildPartyPaymentRows } from '../../src/utils/partyPayments';
import { roundCurrency } from '../../src/utils/calculations';

async function loadStore() {
  return (await import('../../src/store/accountingStore')).useAccountingStore;
}

const base = (overrides: Partial<Invoice> = {}): Invoice => ({
  id: 'i', invoice_number: '1', customer_id: 'c',
  invoice_date: '2026-01-01T06:00:00Z', fy: '2025-26',
  billing_period_start: '2026-01-01', billing_period_end: '2026-01-31',
  status: 'FINALIZED', subtotal: 100, discount: 0, taxable_amount: 100,
  cgst: 0, sgst: 0, igst: 0, other_charges: 0, grand_total: 100,
  customer_snapshot: {
    customer_name: 'C', customer_number: 'C-1', pan: '', gst_number: '24AAACAAGPC3952H',
    email: '', mobile: '', address: '', city: '', state: '', country: '', postal_code: '', state_code: '24'
  },
  business_snapshot: {
    business_name: 'B', legal_name: '', gst_number: '24BBBBBBBBBBBBBB', pan: '', address: '',
    city: '', state: '', country: '', postal_code: '', phone: '', email: '', website: '', state_code: '24'
  },
  bank_snapshot: { bank_name: '', bank_account_number: '', ifsc: '', branch: '' },
  notes: '', created_at: '', updated_at: '',
  ...overrides
});

describe('invoice discount helpers', () => {
  it('computes the concession and the net payable (100 @ 10% → 90)', () => {
    expect(normalizeDiscountPercent(10)).toBe(10);
    expect(computeDiscountAmount(100, 10)).toBe(10);
    const inv = base({ grand_total: 100, discount_percent: 10, discount_amount: 10 });
    expect(invoiceDiscountAmount(inv)).toBe(10);
    expect(invoiceNetPayable(inv)).toBe(90);
  });

  it('treats missing/zero discount as the unchanged original bill', () => {
    expect(invoiceNetPayable(base())).toBe(100);
    expect(invoiceNetPayable(base({ discount_percent: 0, discount_amount: 0 }))).toBe(100);
  });

  it('derives the amount for legacy rows that only carry the percent', () => {
    expect(invoiceNetPayable(base({ discount_percent: 10, discount_amount: undefined }))).toBe(90);
  });

  it('clamps invalid percentages into the 0–100 range', () => {
    expect(normalizeDiscountPercent(-5)).toBe(0);
    expect(normalizeDiscountPercent(150)).toBe(100);
    expect(computeDiscountAmount(200, -1)).toBe(0);
  });

  it('takes the discount before GST and taxes the reduced amount', () => {
    const result = applyInvoiceDiscount({
      taxableAmount: 1000, cgst: 25, sgst: 25, igst: 0, otherCharges: 0, grandTotal: 1050
    }, 10);
    expect(result.discountAmount).toBe(100);
    expect(result.taxableAmount).toBe(900);
    expect(result.cgst).toBe(22.5);
    expect(result.sgst).toBe(22.5);
    expect(result.grandTotal).toBe(945);
  });

  it('rounds the payable to whole rupees and reports the signed adjustment', () => {
    const up = base({ grand_total: 100.6 });
    expect(invoiceRawPayable(up)).toBe(100.6);
    expect(invoiceNetPayable(up)).toBe(101);
    expect(invoiceRoundOff(up)).toEqual({ amount: 101, adjustment: 0.4, direction: '+' });

    const down = base({ grand_total: 100.4 });
    expect(invoiceNetPayable(down)).toBe(100);
    expect(invoiceRoundOff(down)).toEqual({ amount: 100, adjustment: 0.4, direction: '-' });

    expect(invoiceRoundOff(base({ grand_total: 100 })).direction).toBeNull();
  });

  it('converts between rupees and percent from whichever field was edited', () => {
    expect(resolveDiscountInput(10, 'amount', 100)).toEqual({ percent: 10, amount: 10 });
    expect(resolveDiscountInput(10, 'percent', 100)).toEqual({ percent: 10, amount: 10 });
    expect(resolveDiscountInput(15, 'amount', 200)).toEqual({ percent: 7.5, amount: 15 });
    expect(percentFromAmount(200, 15)).toBe(7.5);
    expect(clampDiscountAmount(100, 250)).toBe(100);
    expect(resolveDiscountInput(250, 'amount', 100)).toEqual({ percent: 100, amount: 100 });
  });
});

describe('discount on the money path', () => {
  it('freezes the discount on create and collects only the net payable', async () => {
    let api = (await loadStore()).getState();
    const cust = api.createCustomer({
      customer_name: 'Discount Traders', customer_number: 'C-DISC1', pan: '', gst_number: '24DDDDD0001D1Z5',
      mobile: '', address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
      credit_limit: 0, is_active: true
    }).customer!;
    const product = api.createProduct(
      { product_name: 'Discount Widget', hsn_code: 'D-1', description: '', primary_unit_id: 'uom-pcs', is_active: true },
      100
    );
    const created = api.createInvoice({
      customerId: cust.id,
      billingPeriodStart: '2026-01-01', billingPeriodEnd: '2026-01-31',
      items: [{ productId: product.id, unitId: 'uom-pcs', quantity: 1, unitPrice: 100 }],
      status: 'FINALIZED',
      discountPercent: 10
    });
    expect(created.success).toBe(true);

    api = (await loadStore()).getState();
    const invoice = api.invoices[created.invoiceId!];
    const originalTaxable = roundCurrency(invoice.taxable_amount + (invoice.discount_amount ?? 0));
    expect(invoice.discount_basis).toBe('TAXABLE');
    expect(invoice.original_grand_total).toBeGreaterThan(invoice.grand_total);
    expect(invoice.discount_percent).toBe(10);
    // The concession is taken on the PRE-GST taxable amount, and GST is
    // recalculated on what remains — so grand_total is already net of it.
    expect(invoice.discount_amount).toBeCloseTo(originalTaxable * 0.1, 2);
    expect(invoice.taxable_amount).toBeCloseTo(originalTaxable - (invoice.discount_amount ?? 0), 2);
    expect(invoiceNetPayable(invoice)).toBe(Math.round(invoice.grand_total));

    // Outstanding and the customer ledger both follow the discounted payable.
    expect(api.getInvoiceOutstanding(invoice.id).outstanding).toBeCloseTo(invoiceNetPayable(invoice), 2);
    expect(api.getCustomerOutstanding(cust.id)).toBeCloseTo(invoiceNetPayable(invoice), 2);
    const debit = api.getCustomerLedger(cust.id).find((e) => e.referenceId === invoice.id)?.debit ?? 0;
    expect(debit).toBeCloseTo(invoiceNetPayable(invoice), 2);

    // Reports list only parties with an actual collection.
    const paid = api.createInvoicePayment({
      invoiceId: invoice.id, amount: 10, paymentMethod: 'CASH',
      referenceNumber: '', notes: '', paymentDate: '2026-01-15T06:00:00Z'
    });
    expect(paid.success).toBe(true);
    api = (await loadStore()).getState();
    const rows = buildPartyPaymentRows({
      customers: api.customers, invoices: api.invoices, payments: api.invoicePayments
    });
    const row = rows.find((r) => r.customerId === cust.id)!;
    expect(row.totalBilled).toBeCloseTo(invoiceNetPayable(invoice), 2);
    expect(row.totalPaid).toBeCloseTo(10, 2);
    expect(row.balance).toBeCloseTo(invoiceNetPayable(invoice) - 10, 2);
  });

  it('honours amount-first entry and derives the percentage', async () => {
    let api = (await loadStore()).getState();
    const cust = api.createCustomer({
      customer_name: 'Amount Discount Traders', customer_number: 'C-DISC3', pan: '', gst_number: '24FFFFF0003F3Z7',
      mobile: '', address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
      credit_limit: 0, is_active: true
    }).customer!;
    const product = api.createProduct(
      { product_name: 'Amount Discount Widget', hsn_code: 'D-3', description: '', primary_unit_id: 'uom-pcs', is_active: true },
      100
    );
    const created = api.createInvoice({
      customerId: cust.id,
      billingPeriodStart: '2026-03-01', billingPeriodEnd: '2026-03-31',
      items: [{ productId: product.id, unitId: 'uom-pcs', quantity: 1, unitPrice: 100 }],
      status: 'FINALIZED',
      discountAmount: 10
    });
    api = (await loadStore()).getState();
    const invoice = api.invoices[created.invoiceId!];
    const originalTaxable = roundCurrency(invoice.taxable_amount + (invoice.discount_amount ?? 0));
    expect(invoice.discount_amount).toBe(10);
    expect(invoice.discount_percent).toBeCloseTo((10 / originalTaxable) * 100, 2);
    expect(api.getInvoiceOutstanding(invoice.id).outstanding).toBeCloseTo(invoiceNetPayable(invoice), 2);

    const edited = api.updateInvoice(invoice.id, { discountAmount: 5 });
    expect(edited.success).toBe(true);
    api = (await loadStore()).getState();
    const updated = api.invoices[invoice.id];
    const updatedBase = roundCurrency(updated.taxable_amount + (updated.discount_amount ?? 0));
    expect(updated.discount_amount).toBe(5);
    expect(updated.discount_percent).toBeCloseTo((5 / updatedBase) * 100, 2);
  });

  it('lets the discount be edited on an existing invoice', async () => {
    let api = (await loadStore()).getState();
    const cust = api.createCustomer({
      customer_name: 'Discount Edit Traders', customer_number: 'C-DISC2', pan: '', gst_number: '24EEEEE0002E2Z6',
      mobile: '', address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
      credit_limit: 0, is_active: true
    }).customer!;
    const product = api.createProduct(
      { product_name: 'Discount Edit Widget', hsn_code: 'D-2', description: '', primary_unit_id: 'uom-pcs', is_active: true },
      100
    );
    const created = api.createInvoice({
      customerId: cust.id,
      billingPeriodStart: '2026-02-01', billingPeriodEnd: '2026-02-28',
      items: [{ productId: product.id, unitId: 'uom-pcs', quantity: 1, unitPrice: 100 }],
      status: 'FINALIZED'
    });
    api = (await loadStore()).getState();
    expect(api.invoices[created.invoiceId!].discount_percent ?? 0).toBe(0);

    const edited = api.updateInvoice(created.invoiceId!, { discountPercent: 25 });
    expect(edited.success).toBe(true);
    api = (await loadStore()).getState();
    const invoice = api.invoices[created.invoiceId!];
    expect(invoice.discount_percent).toBe(25);
    const editBase = roundCurrency(invoice.taxable_amount + (invoice.discount_amount ?? 0));
    expect(invoice.discount_amount).toBeCloseTo(editBase * 0.25, 2);
    expect(api.getInvoiceOutstanding(invoice.id).outstanding).toBeCloseTo(invoiceNetPayable(invoice), 2);
  });
});
