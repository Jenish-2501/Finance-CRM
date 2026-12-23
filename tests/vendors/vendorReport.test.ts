import { describe, it, expect } from 'vitest';
import { buildVendorReportRows } from '../../src/utils/vendorReport';
import type { Vendor, StockReceipt, StockReceiptItem, VendorPayment } from '../../src/types/database';

const vendor = (): Vendor => ({
  id: 'v1', vendor_name: 'Metro Suppliers', vendor_number: 'V-1', gst_number: '', pan: '',
  mobile: '', address: '', city: '', state: '', country: '', postal_code: '',
  is_active: true, created_at: '', updated_at: ''
});
const receipt = (id: string, date: string): StockReceipt => ({
  id, receipt_number: id, receipt_date: date, supplier_name: 'Metro Suppliers', reference_number: id,
  vendor_id: 'v1', challan_number: id, challan_date: date, source: 'VENDOR',
  notes: '', status: 'RECEIVED', created_at: '', updated_at: ''
});
const item = (id: string, receiptId: string, cost: number): StockReceiptItem => ({
  id, stock_receipt_id: receiptId, product_id: 'p1', unit_id: 'uom-pcs',
  quantity: 10, unit_cost: cost / 10, total_cost: cost, created_at: ''
});
const payment = (id: string, date: string, amount: number): VendorPayment => ({
  id, vendor_id: 'v1', payment_date: date, amount, payment_method: 'CASH',
  reference_number: '', notes: '', status: 'ACTIVE', created_at: '', updated_at: ''
});

describe('vendor report', () => {
  it('shows cumulative purchases, payments and remaining payable as of To', () => {
    const rows = buildVendorReportRows({
      vendors: { v1: vendor() },
      stockReceipts: { r1: receipt('r1', '2026-01-05'), r2: receipt('r2', '2026-03-05') },
      stockReceiptItems: { i1: item('i1', 'r1', 400), i2: item('i2', 'r2', 200) },
      vendorPayments: { p1: payment('p1', '2026-02-01', 100) },
      to: '2026-02-28'
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ purchases: 400, paid: 100, outstanding: 300 });
  });

  it('sorts ascending by vendor code, not name', () => {
    const other: Vendor = { ...vendor(), id: 'v2', vendor_number: 'V-2', vendor_name: 'Aardvark' };
    const first: Vendor = { ...vendor(), id: 'v1', vendor_number: 'V-1', vendor_name: 'Zebra' };
    const rows = buildVendorReportRows({
      vendors: { v2: other, v1: first },
      stockReceipts: { r1: receipt('r1', '2026-01-05'), r2: { ...receipt('r2', '2026-01-06'), vendor_id: 'v2' } },
      stockReceiptItems: { i1: item('i1', 'r1', 400), i2: { ...item('i2', 'r2', 200) } },
      vendorPayments: {}
    });
    expect(rows.map((r) => r.vendorNumber)).toEqual(['V-1', 'V-2']);
  });

  it('deducts vendor returns from purchases and payable', () => {
    const rows = buildVendorReportRows({
      vendors: { v1: vendor() },
      stockReceipts: { r1: receipt('r1', '2026-01-05') },
      stockReceiptItems: { i1: item('i1', 'r1', 400) },
      vendorPayments: {},
      vendorReturns: {
        vr1: {
          id: 'vr1', vendor_id: 'v1', return_number: 'RET-1', return_date: '2026-01-12',
          notes: '', status: 'ACTIVE', created_at: '', updated_at: ''
        }
      },
      vendorReturnItems: {
        vri1: {
          id: 'vri1', vendor_return_id: 'vr1', product_id: 'p1', unit_id: 'uom-pcs',
          quantity: 2, unit_cost: 20, total_cost: 40, created_at: ''
        }
      }
    });
    expect(rows[0]).toMatchObject({ purchases: 360, paid: 0, outstanding: 360 });
  });

  it('omits vendors with no activity in range', () => {
    const rows = buildVendorReportRows({
      vendors: { v1: vendor() }, stockReceipts: {}, stockReceiptItems: {},
      vendorPayments: {}, to: '2026-02-28'
    });
    expect(rows).toEqual([]);
  });
});
