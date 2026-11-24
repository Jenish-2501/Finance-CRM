// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { InvoicesView } from '../../src/views/InvoicesView';

// Expandable invoice rows: the chevron opens the invoice's challan trail
// under the row — every delivery/return challan with product, signed qty
// (− on returns) and KG weight, plus the per-product net. Same pure model
// the printed ledger uses.
(globalThis as unknown as { window: unknown }).window ??= {};

let api: Awaited<ReturnType<typeof loadStore>>;
async function loadStore() {
  return (await import('../../src/store/accountingStore')).useAccountingStore;
}

const now = () => new Date().toISOString();
const at = (day: string) => new Date(`${day}T06:00:00.000Z`).toISOString();
const tick = () => new Promise((r) => setTimeout(r, 3));

let custId = '';
let prodId = '';

beforeAll(async () => {
  api = await loadStore();
  const st = api.getState();
  const prod = st.createProduct(
    { product_name: 'Expand Widget', hsn_code: 'EXP-1', description: '', primary_unit_id: 'uom-pcs', is_active: true },
    100
  );
  prodId = prod.id;
  await tick();
  custId = st.createCustomer({
    customer_name: 'Expand Co', customer_number: 'C-E1', pan: '', gst_number: '', mobile: '',
    address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
    credit_limit: 0, is_active: true
  }).customer!.id;
  await tick();
  st.createStockReceipt(
    { supplierName: 'Mill', referenceNumber: 'PO-EXP', receiptDate: now(), notes: '' },
    [{ productId: prodId, unitId: 'uom-pcs', quantity: 500, unitCost: 10 }]
  );
  // Two deliveries + one return inside the period; numeric referenceIds so
  // the challan numbers are deterministic ('901', '902' dispatch, '903' return).
  expect(
    st.dispatchBatchInventoryToCustomer({
      customerId: custId, referenceId: '901', movementDate: at('2026-09-05'),
      items: [{ productId: prodId, unitId: 'uom-pcs', quantity: 40 }]
    }).success
  ).toBe(true);
  await tick();
  expect(
    st.dispatchBatchInventoryToCustomer({
      customerId: custId, referenceId: '902', movementDate: at('2026-09-10'),
      items: [{ productId: prodId, unitId: 'uom-pcs', quantity: 30 }]
    }).success
  ).toBe(true);
  await tick();
  const ret = st.returnBatchFromCustomer({
    customerId: custId, referenceId: '903', movementDate: at('2026-09-15'),
    items: [{ productId: prodId, unitId: 'uom-pcs', quantity: 5 }]
  });
  expect(ret.success).toBe(true);
  await tick();
  const inv = st.createInvoiceFromPeriod({
    customerId: custId, periodStart: '2026-09-01', periodEnd: '2026-09-30',
    status: 'FINALIZED', invoiceDate: at('2026-09-30')
  });
  expect(inv.success).toBe(true);
});

afterEach(() => cleanup());

describe('expandable invoice rows show the challan trail', () => {
  // The store seeds demo invoices in browser mode — target OUR row only.
  function myChevron(): HTMLElement {
    const mine = screen
      .getAllByTitle('Challan details')
      .find((el) => el.closest('tr')?.textContent?.includes('Expand Co'));
    expect(mine).toBeTruthy();
    return mine as HTMLElement;
  }

  it('expands to list every challan with signed quantities and the net', async () => {
    await loadStore();
    render(<InvoicesView />);

    // Collapsed by default: no challan numbers visible.
    expect(screen.queryByText('901')).toBeNull();

    // Expand: deliveries 901/902 and return 903 all appear, return signed −.
    fireEvent.click(myChevron());
    expect(screen.getByText('901')).toBeTruthy();
    expect(screen.getByText('902')).toBeTruthy();
    expect(screen.getByText('903')).toBeTruthy();
    expect(screen.getByText('40 PCS')).toBeTruthy();
    expect(screen.getByText('30 PCS')).toBeTruthy();
    expect(screen.getByText('\u2212 5 PCS')).toBeTruthy(); // return leads with −
    expect(screen.getByText('Return')).toBeTruthy(); // type badge

    // Per-product net ties the trail to the billed quantity: 70 − 5 = 65.
    expect(screen.getByText(/Per-product net billing summary/i)).toBeTruthy();
    expect(screen.getByText(/Delivered 70/)).toBeTruthy();
    expect(screen.getByText(/Net to bill 65 PCS/)).toBeTruthy();
  });

  it('collapses again when the chevron is re-clicked', async () => {
    await loadStore();
    render(<InvoicesView />);
    const chevron = myChevron();
    fireEvent.click(chevron);
    expect(screen.getByText('901')).toBeTruthy();
    fireEvent.click(chevron);
    expect(screen.queryByText('901')).toBeNull();
  });
});
