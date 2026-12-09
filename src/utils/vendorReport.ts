// Vendor-wise payable report model, cumulative "as of" the To date. Purchases
// are vendor stock receipts by challan date; payments are by payment date.
import type { Vendor, StockReceipt, StockReceiptItem, VendorPayment } from '../types/database';
import { roundCurrency } from './calculations';

export interface VendorReportRow {
  vendorId: string;
  vendorName: string;
  vendorNumber: string;
  purchases: number;
  paid: number;
  outstanding: number;
}

export function buildVendorReportRows(input: {
  vendors: Record<string, Vendor>;
  stockReceipts: Record<string, StockReceipt>;
  stockReceiptItems: Record<string, StockReceiptItem>;
  vendorPayments: Record<string, VendorPayment>;
  to?: string;
}): VendorReportRow[] {
  const asOf = input.to || '';
  const totalsByReceipt = new Map<string, number>();
  for (const item of Object.values(input.stockReceiptItems)) {
    totalsByReceipt.set(
      item.stock_receipt_id,
      roundCurrency((totalsByReceipt.get(item.stock_receipt_id) ?? 0) + item.total_cost)
    );
  }
  const rows: VendorReportRow[] = [];
  for (const vendor of Object.values(input.vendors)) {
    let purchases = 0;
    for (const r of Object.values(input.stockReceipts)) {
      if (r.vendor_id !== vendor.id || r.status !== 'RECEIVED') continue;
      const day = (r.challan_date || r.receipt_date || '').slice(0, 10);
      if (asOf && day > asOf) continue;
      purchases = roundCurrency(purchases + (totalsByReceipt.get(r.id) ?? 0));
    }
    let paid = 0;
    for (const p of Object.values(input.vendorPayments)) {
      if (p.vendor_id !== vendor.id || p.status !== 'ACTIVE') continue;
      if (asOf && p.payment_date.slice(0, 10) > asOf) continue;
      paid = roundCurrency(paid + p.amount);
    }
    if (purchases <= 0 && paid <= 0) continue;
    rows.push({
      vendorId: vendor.id,
      vendorName: vendor.vendor_name,
      vendorNumber: vendor.vendor_number,
      purchases,
      paid,
      outstanding: roundCurrency(Math.max(0, purchases - paid))
    });
  }
  return rows.sort((a, b) => a.vendorName.localeCompare(b.vendorName));
}
