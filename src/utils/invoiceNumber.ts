import type { Invoice } from '../types/database';

/**
 * Printed invoice number: <dynamic number>-<customer GSTIN>-<FY last two digits>.
 *
 * The stored `invoice_number` stays the plain dynamic number so numbering,
 * uniqueness, gap reuse and the FY series logic remain unchanged — the suffix
 * is presentation only.
 */
export function invoiceDisplayNumber(invoice: Invoice): string {
  const gst = (invoice.customer_snapshot?.gst_number || '').trim().toLowerCase();
  const fy = invoice.fy || '';
  const shortFy = /^\d{4}-\d{2}$/.test(fy) ? `${fy.slice(2, 4)}/${fy.slice(5, 7)}` : '';
  return [invoice.invoice_number, gst, shortFy].filter(Boolean).join('-');
}
