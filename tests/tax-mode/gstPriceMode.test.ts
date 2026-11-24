import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { calculateLineItemFinancials } from '../../src/utils/calculations';
import { initDatabase, closeDatabase } from '../../electron/database/index.js';
import { getBusinessSettings, updateBusinessSettings } from '../../electron/services/businessService.js';
import type { useAccountingStore as useAccountingStoreType } from '../../src/store/accountingStore';

// Node has no window; the store guards all bridge access, so a bare stub suffices.
(globalThis as unknown as { window: unknown }).window ??= {};

let api: typeof useAccountingStoreType | undefined;
async function loadStore() {
  if (!api) api = (await import('../../src/store/accountingStore')).useAccountingStore;
  return api;
}

function state() {
  return api!.getState();
}

const now = () => new Date().toISOString();
// Mid-day UTC instants — the Kolkata calendar day of these is stable no matter
// which timezone the test machine runs in.
const at = (day: string) => new Date(`${day}T06:00:00.000Z`).toISOString();
// Entity ids derive from Date.now() — space creations out so rows created
// back-to-back never collide on the same millisecond.
const tick = () => new Promise((r) => setTimeout(r, 3));

describe('calculateLineItemFinancials — GST price modes (pure math)', () => {
  it('exclusive mode adds GST on top of the entered price (₹100 @5% intra-state → ₹105)', () => {
    const fin = calculateLineItemFinancials(1, 100, 0, 5, 0, '24', '24', 'exclusive');
    expect(fin.taxableAmount).toBe(100);
    expect(fin.cgst).toBe(2.5);
    expect(fin.sgst).toBe(2.5);
    expect(fin.igst).toBe(0);
    expect(fin.lineTotal).toBe(105);
  });

  it('inclusive mode extracts the GST out of the entered price (₹100 @5% → ₹95.24 + ₹2.38 + ₹2.38, pays ₹100)', () => {
    const fin = calculateLineItemFinancials(1, 100, 0, 5, 0, '24', '24', 'inclusive');
    expect(fin.taxableAmount).toBe(95.24); // 100 ÷ 1.05
    expect(fin.cgst).toBe(2.38);
    expect(fin.sgst).toBe(2.38);
    expect(fin.igst).toBe(0);
    // The line total stays the money the customer hands over.
    expect(fin.lineTotal).toBe(100);
  });

  it('inclusive inter-state bills the whole rate as IGST and still totals the entered price', () => {
    const fin = calculateLineItemFinancials(1, 100, 0, 5, 0, '24', '27', 'inclusive');
    expect(fin.taxableAmount).toBe(95.24);
    expect(fin.igst).toBe(4.76);
    expect(fin.cgst).toBe(0);
    expect(fin.sgst).toBe(0);
    expect(fin.lineTotal).toBe(100);
  });

  it('rate 0: inclusive and exclusive produce identical numbers', () => {
    const incl = calculateLineItemFinancials(3, 40, 0, 0, 0, '24', '24', 'inclusive');
    const excl = calculateLineItemFinancials(3, 40, 0, 0, 0, '24', '24', 'exclusive');
    expect(incl).toEqual(excl);
    expect(incl.taxableAmount).toBe(120);
    expect(incl.lineTotal).toBe(120);
  });

  it('an inclusive discount comes off the price BEFORE the GST is extracted (₹210 − ₹10 → pays ₹200)', () => {
    const fin = calculateLineItemFinancials(1, 210, 10, 5, 0, '24', '24', 'inclusive');
    expect(fin.lineSubtotal).toBe(210);
    expect(fin.discount).toBe(10);
    expect(fin.taxableAmount).toBe(190.48); // 200 ÷ 1.05
    expect(fin.cgst).toBe(4.76);
    expect(fin.sgst).toBe(4.76);
    expect(fin.lineTotal).toBe(200);
  });

  it('the mode parameter defaults to exclusive — legacy callers are unchanged', () => {
    expect(calculateLineItemFinancials(2, 55, 5, 12, 3, '24', '24')).toEqual(
      calculateLineItemFinancials(2, 55, 5, 12, 3, '24', '24', 'exclusive')
    );
  });
});

describe('store flow — the business setting drives the invoice math', () => {
  let prod = '';
  let custIncl = '';
  let custExcl = '';

  beforeAll(async () => {
    api = await loadStore();
    const st = state();
    // The shipped business defaults: 5% GST, prices INCLUSIVE of GST.
    expect(st.businessSettings.gst_price_mode).toBe('inclusive');
    expect(st.businessSettings.default_gst_rate).toBe(5);

    const p = st.createProduct(
      { product_name: 'Tax Widget', gujarati_name: null, hsn_code: 'TAX-A', description: '', primary_unit_id: 'uom-pcs', is_active: true },
      100
    );
    prod = p.id;
    await tick();

    const mk = (name: string, num: string) =>
      st.createCustomer({
        customer_name: name, customer_number: num, pan: '', gst_number: '', mobile: '',
        address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
        credit_limit: 0, is_active: true
      }).customer!.id;
    custIncl = mk('Tax Co Incl', 'C-T1');
    await tick();
    custExcl = mk('Tax Co Excl', 'C-T2');
    await tick();

    // Deep warehouse stock so dispatch validation never blocks a scenario.
    st.createStockReceipt(
      { supplierName: 'S', referenceNumber: 'TAX-P1', receiptDate: now(), notes: '' },
      [{ productId: prod, unitId: 'uom-pcs', quantity: 5000, unitCost: 10 }]
    );
  });

  it('default inclusive: the grand total is the entered price; GST is back-computed out of it', async () => {
    const st = state();
    expect(
      st.dispatchBatchInventoryToCustomer({
        customerId: custIncl, referenceId: 'CH-T-1', movementDate: at('2026-03-05'),
        items: [{ productId: prod, unitId: 'uom-pcs', quantity: 10 }]
      }).success
    ).toBe(true);
    await tick();

    const res = st.createInvoiceFromPeriod({
      customerId: custIncl, periodStart: '2026-03-01', periodEnd: '2026-03-31', status: 'DRAFT'
    });
    expect(res.success).toBe(true);

    const s2 = state();
    const inv = s2.invoices[res.invoiceId!];
    // 10 × ₹100 = ₹1000 — the customer pays exactly the entered prices.
    expect(inv.grand_total).toBe(1000);
    // Taxable = 1000 ÷ 1.05 = 952.38; CGST = SGST = 2.5% of that = 23.81.
    const items = Object.values(s2.invoiceItems).filter((i) => i.invoice_id === inv.id);
    expect(items).toHaveLength(1);
    expect(items[0].unit_price).toBe(100);
    expect(items[0].taxable_amount).toBe(952.38);
    expect(items[0].cgst).toBe(23.81);
    expect(items[0].sgst).toBe(23.81);
    // The mode in force at billing time is frozen into the snapshot.
    expect(inv.business_snapshot.gst_price_mode).toBe('inclusive');
  });

  it('flipping to exclusive adds GST on top; the snapshot records the mode actually used', async () => {
    const st = state();
    st.updateBusinessSettings({ gst_price_mode: 'exclusive' });
    // Re-read AFTER the update — the pre-update snapshot is a stale-object trap.
    const s2 = state();
    expect(s2.businessSettings.gst_price_mode).toBe('exclusive');

    expect(
      s2.dispatchBatchInventoryToCustomer({
        customerId: custExcl, referenceId: 'CH-T-2', movementDate: at('2026-03-06'),
        items: [{ productId: prod, unitId: 'uom-pcs', quantity: 10 }]
      }).success
    ).toBe(true);
    await tick();

    const res = s2.createInvoiceFromPeriod({
      customerId: custExcl, periodStart: '2026-03-01', periodEnd: '2026-03-31', status: 'DRAFT'
    });
    expect(res.success).toBe(true);

    const s3 = state();
    const inv = s3.invoices[res.invoiceId!];
    // Exclusive: ₹1000 + 5% GST = ₹1050 on top.
    expect(inv.grand_total).toBe(1050);
    const items = Object.values(s3.invoiceItems).filter((i) => i.invoice_id === inv.id);
    expect(items).toHaveLength(1);
    expect(items[0].taxable_amount).toBe(1000);
    expect(items[0].cgst).toBe(25);
    expect(items[0].sgst).toBe(25);
    expect(inv.business_snapshot.gst_price_mode).toBe('exclusive');
  });
});

describe('businessService — gst_price_mode validation and the DB default', () => {
  afterEach(() => {
    try {
      closeDatabase();
    } catch {
      // already closed
    }
  });

  function tempDir(prefix: string): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  }

  it('a fresh database adopts the inclusive default after migration v22', () => {
    delete process.env.VITE_DEV_SERVER_URL;
    initDatabase(tempDir('acculedger-taxmode-'));
    expect(getBusinessSettings().gst_price_mode).toBe('inclusive');
  });

  it('rejects an unknown mode with INVALID_GST_PRICE_MODE; accepts the two known values', () => {
    delete process.env.VITE_DEV_SERVER_URL;
    initDatabase(tempDir('acculedger-taxmode-'));

    const bad = updateBusinessSettings({ gst_price_mode: 'bogus' });
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe('INVALID_GST_PRICE_MODE');
    // A rejected write leaves the stored mode untouched.
    expect(getBusinessSettings().gst_price_mode).toBe('inclusive');

    const good = updateBusinessSettings({ gst_price_mode: 'exclusive' });
    expect(good.ok).toBe(true);
    expect(getBusinessSettings().gst_price_mode).toBe('exclusive');
  });
});
