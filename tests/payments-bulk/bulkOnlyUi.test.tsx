// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { PaymentsView } from '../../src/views/PaymentsView';
import { kolkataCalendarDay } from '../../src/utils/calculations';

// Bulk collection is the ONLY payment-recording path now: the old single-
// invoice Record Payment modal is gone, and the Invoices → Collect shortcut
// lands in the bulk modal with that bill pre-ticked.
(globalThis as unknown as { window: unknown }).window ??= {};

type StoreApi = Awaited<ReturnType<typeof loadStore>>;
let api: StoreApi;
async function loadStore() {
  return (await import('../../src/store/accountingStore')).useAccountingStore;
}

const now = () => new Date().toISOString();
const tick = () => new Promise((r) => setTimeout(r, 3));

let custId = '';
let prodId = '';
let invoiceId = '';
let outstanding = 0;

beforeAll(async () => {
  api = await loadStore();
  const st = api.getState();
  const prod = st.createProduct(
    { product_name: 'Bulk UI Widget', hsn_code: 'BUI-1', description: '', primary_unit_id: 'uom-pcs', is_active: true },
    100
  );
  prodId = prod.id;
  await tick();
  custId = st.createCustomer({
    customer_name: 'Bulk UI Co', customer_number: 'C-U1', pan: '', gst_number: '', mobile: '',
    address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
    credit_limit: 0, is_active: true
  }).customer!.id;
  await tick();
  st.createStockReceipt(
    { supplierName: 'Mill', referenceNumber: 'PO-BUI', receiptDate: now(), notes: '' },
    [{ productId: prodId, unitId: 'uom-pcs', quantity: 200, unitCost: 10 }]
  );
  await tick();
  expect(
    st.dispatchBatchInventoryToCustomer({
      customerId: custId, referenceId: 'CH-BUI-1', movementDate: now(),
      items: [{ productId: prodId, unitId: 'uom-pcs', quantity: 20 }]
    }).success
  ).toBe(true);
  await tick();
  const inv = st.createInvoiceFromPeriod({
    // Periods are Kolkata calendar days in the netting engine (same as BillingView).
    customerId: custId, periodStart: kolkataCalendarDay(now()), periodEnd: kolkataCalendarDay(now()),
    status: 'FINALIZED', invoiceDate: now()
  });
  expect(inv.success).toBe(true);
  invoiceId = inv.invoiceId!;
  outstanding = api.getState().getInvoiceOutstanding(invoiceId).outstanding;
  expect(outstanding).toBeGreaterThan(0);
});

afterEach(() => cleanup());

describe('bulk-only payment recording UI', () => {
  it('has no single-invoice Record Payment button — Bulk Collect is the primary action', async () => {
    await loadStore();
    const { container } = render(<PaymentsView />);
    expect(screen.queryByText('Record Payment')).toBeNull();
    expect(screen.queryByText('Record Invoice Payment Collection')).toBeNull();
    const bulk = screen.getAllByText('Bulk Collect');
    expect(bulk.length).toBeGreaterThan(0);
    // Primary variant: it is the header's main button (primary class present).
    expect(bulk[0].closest('button')?.className).toContain('primary');
    void container;
  });

  it('opens the bulk modal and settles a ticked bill on Post', async () => {
    await loadStore();
    render(<PaymentsView />);
    fireEvent.click(screen.getAllByText('Bulk Collect')[0]);
    expect(screen.getByText('Bulk Collection — One Receipt, Many Bills')).toBeTruthy();

    // Choose the customer — the bill list appears with the invoice row.
    const select = document.querySelector('select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: custId } });
    const checkbox = document.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox).toBeTruthy();
    fireEvent.click(checkbox);
    expect((document.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('CLOSED')).toBeTruthy(); // full-coverage preview

    fireEvent.click(screen.getByText('Post Payment'));
    await tick();
    expect(api.getState().getInvoiceOutstanding(invoiceId).outstanding).toBe(0);
  });

  it('the Collect shortcut opens the bulk modal with the bill pre-ticked', async () => {
    await loadStore();
    // A fresh bill for the shortcut to point at.
    const st = api.getState();
    expect(
      st.dispatchBatchInventoryToCustomer({
        customerId: custId, referenceId: 'CH-BUI-2', movementDate: now(),
        items: [{ productId: prodId, unitId: 'uom-pcs', quantity: 10 }]
      }).success
    ).toBe(true);
    await tick();
    const inv2 = st.createInvoiceFromPeriod({
      customerId: custId, periodStart: kolkataCalendarDay(now()), periodEnd: kolkataCalendarDay(now()),
      status: 'FINALIZED', invoiceDate: now()
    });
    expect(inv2.success).toBe(true);
    await tick();

    render(<PaymentsView initialInvoiceId={inv2.invoiceId!} />);
    // Modal opens straight away with this bill's customer preselected.
    expect(screen.getByText('Bulk Collection — One Receipt, Many Bills')).toBeTruthy();
    const checkboxes = document.querySelectorAll('input[type="checkbox"]');
    const checked = Array.from(checkboxes).filter((c) => (c as HTMLInputElement).checked);
    expect(checked).toHaveLength(1); // exactly the Collect'ed bill is pre-ticked
    const amount = document.querySelector('input[type="number"]') as HTMLInputElement;
    expect(Number(amount.value)).toBe(
      api.getState().getInvoiceOutstanding(inv2.invoiceId!).outstanding
    );
  });
});
