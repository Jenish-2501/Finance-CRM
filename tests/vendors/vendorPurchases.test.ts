import { describe, it, expect } from 'vitest';

(globalThis as unknown as { window: unknown }).window ??= {};

async function store() {
  return (await import('../../src/store/accountingStore')).useAccountingStore;
}

describe('vendor purchases and payments', () => {
  it('creates a vendor, prices a product, books a purchase challan and tracks payable', async () => {
    let api = (await store()).getState();
    const vendor = api.createVendor({
      vendor_name: 'Metro Suppliers', vendor_number: 'V-9001', gst_number: '24VEND0001V1Z5',
      pan: '', mobile: '', address: '', city: 'Surat', state: 'Gujarat', country: 'India',
      postal_code: '', is_active: true
    }).vendor!;
    const product = api.createProduct(
      { product_name: 'Purchase Widget', hsn_code: 'PW-1', description: '', primary_unit_id: 'uom-pcs', is_active: true },
      100
    );

    // No price set — purchase must be refused.
    const missing = api.createVendorStockReceipt({
      vendorId: vendor.id, receiptDate: '2026-01-05T06:00:00Z',
      lines: [{ productId: product.id, unitId: 'uom-pcs', quantity: 10 }]
    });
    expect(missing.success).toBe(false);

    expect(api.setVendorProductPrice({
      vendorId: vendor.id, productId: product.id, unitId: 'uom-pcs', price: 40
    }).success).toBe(true);

    const receipt = api.createVendorStockReceipt({
      vendorId: vendor.id, receiptDate: '2026-01-05T06:00:00Z',
      lines: [{ productId: product.id, unitId: 'uom-pcs', quantity: 10 }]
    });
    expect(receipt.success).toBe(true);
    expect(receipt.receiptId).toBeTruthy();

    api = (await store()).getState();
    const booked = api.stockReceipts[receipt.receiptId!];
    expect(booked.source).toBe('VENDOR');
    expect(booked.vendor_id).toBe(vendor.id);
    expect(booked.challan_number).toBe(`CH-${vendor.vendor_number}-1`);
    const item = Object.values(api.stockReceiptItems).find((i) => i.stock_receipt_id === receipt.receiptId)!;
    expect(item.unit_cost).toBe(40);
    expect(item.total_cost).toBe(400);
    expect(api.getWeightedAverageCost(product.id, 'uom-pcs')).toBe(40);
    expect(api.getVendorOutstanding(vendor.id)).toBe(400);
    expect(api.getVendorLedger(vendor.id).filter((e) => e.type === 'PURCHASE')).toHaveLength(1);

    const payment = api.recordVendorPayment({
      vendorId: vendor.id, amount: 150, paymentDate: '2026-01-10T06:00:00Z',
      paymentMethod: 'CASH'
    });
    expect(payment.success).toBe(true);
    api = (await store()).getState();
    expect(api.getVendorOutstanding(vendor.id)).toBe(250);
    expect(api.getVendorLedger(vendor.id).some((e) => e.type === 'PAYMENT' && e.credit === 150)).toBe(true);

    // Cancelling the payment puts the ₹150 back into the vendor's payable.
    const cancelled = api.cancelVendorPayment(payment.paymentId!, 'Wrong account');
    expect(cancelled.success).toBe(true);
    api = (await store()).getState();
    expect(api.vendorPayments[payment.paymentId!].status).toBe('CANCELLED');
    expect(api.getVendorOutstanding(vendor.id)).toBe(400);
    expect(api.getVendorLedger(vendor.id).some((e) => e.type === 'PAYMENT')).toBe(false);
    expect(api.cancelVendorPayment(payment.paymentId!, 'again').success).toBe(false);
  });
});
