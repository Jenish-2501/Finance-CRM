// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ReportsView } from '../../src/views/ReportsView';
import { LanguageProvider } from '../../src/i18n';
import type { useAccountingStore as useAccountingStoreType } from '../../src/store/accountingStore';

// The GST tab must show the client the SAME GSTR-1 details the CSV export
// carries — B2B Table-4 rows (one per invoice and rate) and the B2C Table-7
// rate-wise summary — right in the app, with cash memos and drafts excluded.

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
// Mid-day UTC instant — Kolkata calendar day is stable on any test machine.
const at = (day: string) => new Date(`${day}T06:00:00.000Z`).toISOString();
const tick = () => new Promise((r) => setTimeout(r, 3));

const renderGstTab = () => {
  render(
    <LanguageProvider>
      <ReportsView />
    </LanguageProvider>
  );
  fireEvent.click(screen.getByRole('tab', { name: /GST/ }));
};

describe('GST tab shows the GSTR-1 details in-app (same as the CSV)', () => {
  beforeAll(async () => {
    api = await loadStore();
    const st = state();

    // Default billing: 5% GST, tax-INCLUSIVE prices (10 × ₹100 → grand 1000).
    const p = st.createProduct(
      { product_name: 'GST Widget', gujarati_name: null, hsn_code: 'GST-1', description: '', primary_unit_id: 'uom-pcs', is_active: true },
      100
    );
    await tick();

    const mk = (name: string, num: string, gstin: string) =>
      st.createCustomer({
        customer_name: name, customer_number: num, pan: '', gst_number: gstin, mobile: '',
        address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
        credit_limit: 0, is_active: true
      }).customer!.id;
    const b2bCust = mk('Registered Buyer Traders', 'C-G1', '24AACCA1234A1Z5');
    await tick();
    const b2cCust = mk('Walk In Buyer', 'C-G2', '');
    await tick();
    mk('Draft Only Party', 'C-G3', ''); // never finalized — must stay off the return
    await tick();

    st.createStockReceipt(
      { supplierName: 'S', referenceNumber: 'CH-R1', receiptDate: now(), notes: '' },
      [{ productId: p.id, unitId: 'uom-pcs', quantity: 5000, unitCost: 10 }]
    );

    const dispatch = (ref: string, customerId: string, qty: number) => {
      const r = st.dispatchBatchInventoryToCustomer({
        customerId, referenceId: ref, movementDate: now(),
        items: [{ productId: p.id, unitId: 'uom-pcs', quantity: qty }]
      });
      expect(r.success).toBe(true);
      return Object.values(state().customerInventoryMovements).find((m) => m.reference_id === ref)!;
    };
    const v1 = dispatch('CH-V1', b2bCust, 10);
    const v2 = dispatch('CH-V2', b2cCust, 4);
    const v3 = dispatch('CH-V3', b2cCust, 2);

    // B2B finalized bill — the ONLY Table-4 row.
    const r1 = st.createInvoice({
      customerId: b2bCust,
      billingPeriodStart: '2026-01-01', billingPeriodEnd: '2026-01-31',
      items: [{ productId: p.id, unitId: 'uom-pcs', quantity: 10, unitPrice: 100, movementAllocations: [{ movementId: v1.id, allocatedQuantity: 10 }] }],
      otherCharges: 0, notes: '', status: 'FINALIZED', invoiceDate: at('2026-01-10')
    });
    expect(r1.success).toBe(true);
    await tick();

    // B2C finalized bill — feeds the Table-7 rate-wise summary.
    const r2 = st.createInvoice({
      customerId: b2cCust,
      billingPeriodStart: '2026-01-01', billingPeriodEnd: '2026-01-31',
      items: [{ productId: p.id, unitId: 'uom-pcs', quantity: 4, unitPrice: 100, movementAllocations: [{ movementId: v2.id, allocatedQuantity: 4 }] }],
      otherCharges: 0, notes: '', status: 'FINALIZED', invoiceDate: at('2026-01-15')
    });
    expect(r2.success).toBe(true);
    await tick();

    // Draft — exists but NEVER reaches GSTR-1.
    const r3 = st.createInvoice({
      customerId: state().customers && Object.values(state().customers).find((c) => c.customer_name === 'Draft Only Party')!.id,
      billingPeriodStart: '2026-01-01', billingPeriodEnd: '2026-01-31',
      items: [{ productId: p.id, unitId: 'uom-pcs', quantity: 2, unitPrice: 100 }],
      otherCharges: 0, notes: '', status: 'DRAFT', invoiceDate: at('2026-01-20')
    });
    expect(r3.success).toBe(true);
    await tick();

    // Cash memo — real money, deliberately outside the return.
    const r4 = st.createInvoice({
      customerId: b2bCust,
      billingPeriodStart: '2026-01-01', billingPeriodEnd: '2026-01-31',
      items: [{ productId: p.id, unitId: 'uom-pcs', quantity: 2, unitPrice: 100, movementAllocations: [{ movementId: v3.id, allocatedQuantity: 2 }] }],
      otherCharges: 0, notes: 'Counter cash', status: 'FINALIZED', invoiceDate: at('2026-01-25'),
      documentType: 'CASH_MEMO'
    });
    expect(r4.success).toBe(true);
  });

  afterEach(cleanup);

  it('renders the B2B Table-4 rows with every CSV field', () => {
    renderGstTab();

    // Titles render twice each (visible card header + sr-only caption), and the
    // store's demo seed rows ride along in the tables — so all text lookups
    // tolerate multiples and assert presence.
    expect(screen.getAllByText(/Table 4/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('GSTIN/UIN of Recipient').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('HSN').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('GST-1').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('24AACCA1234A1Z5').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Registered Buyer/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('10-01-2026').length).toBeGreaterThanOrEqual(1); // dd-mm-yyyy, as the CSV writes
    expect(screen.getAllByText('Regular').length).toBeGreaterThanOrEqual(1);    // static portal value
    // Rate cell(s) — 5% shows in both tables and the tax note, so count only.
    expect(screen.getAllByText('5%').length).toBeGreaterThanOrEqual(1);
  });

  it('renders the B2C Table-7 summary and keeps memos/drafts off the tables', () => {
    renderGstTab();

    expect(screen.getAllByText(/Table 7/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Table 12/).length).toBeGreaterThanOrEqual(1);
    // HSN captured on the invoice line is readable in the summary block.
    expect(screen.getAllByText('GST-1').length).toBeGreaterThanOrEqual(1);
    // Both parties are Gujarat — the place-of-supply label appears in both tables.
    expect(screen.getAllByText('24-Gujarat').length).toBeGreaterThanOrEqual(1);
    // Cash memo surfaces ONLY as the info note (count + collected), never a row.
    expect(screen.getByText(/Cash memos in this period: 1 \(/)).toBeTruthy();
    expect(screen.queryByText('CM-1')).toBeNull();
    // The draft party's bill is invisible too.
    expect(screen.queryByText(/Draft Only Party/)).toBeNull();
    // Both detail tables carry a totals row.
    expect(screen.getAllByText('Total').length).toBeGreaterThanOrEqual(2);
  });
});
