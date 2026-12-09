import { describe, it, expect } from 'vitest';
import { invoiceDisplayNumber } from '../../src/utils/invoiceNumber';
import type { Invoice } from '../../src/types/database';

const invoice = (overrides: Partial<Invoice> = {}): Invoice => ({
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

describe('invoiceDisplayNumber', () => {
  it('appends the static gst segment and short FY to the plain dynamic number', () => {
    expect(invoiceDisplayNumber(invoice())).toBe('1-gst-25/26');
  });

  it('uses the literal gst segment for cash memos too, regardless of GSTIN', () => {
    expect(invoiceDisplayNumber(invoice({ invoice_number: 'CM-2' }))).toBe('CM-2-gst-25/26');
    expect(invoiceDisplayNumber(invoice({
      customer_snapshot: { ...invoice().customer_snapshot, gst_number: '' }
    }))).toBe('1-gst-25/26');
  });
});
