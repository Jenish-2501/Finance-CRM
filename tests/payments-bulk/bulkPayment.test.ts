import { describe, it, expect, beforeAll } from 'vitest';
import { roundCurrency } from '../../src/utils/calculations';
import { buildInvoiceLedgerModel } from '../../src/utils/invoiceLedger';

// Node has no window; the store guards all bridge access, so a bare stub suffices.
(globalThis as unknown as { window: unknown }).window ??= {};

let api: Awaited<ReturnType<typeof loadStore>>;
async function loadStore() {
  return (await import('../../src/store/accountingStore')).useAccountingStore;
}

function state() {
  return api.getState();
}

const now = () => new Date().toISOString();
const at = (day: string) => new Date(`${day}T06:00:00.000Z`).toISOString();
const tick = () => new Promise((r) => setTimeout(r, 3));

let custId = '';
let otherCustId = '';
let prodId = '';
const billIds: string[] = []; // Sep, Oct, Nov-a, Nov-b, Nov-c FINALIZED bills
let otherInvoiceId = '';

beforeAll(async () => {
  api = await loadStore();
  const st = state();

  const prod = st.createProduct(
    { product_name: 'Bulk Pay Widget', hsn_code: 'BULK-1', description: '', primary_unit_id: 'uom-pcs', is_active: true },
    100
  );
  prodId = prod.id;
  await tick();

  custId = st.createCustomer({
    customer_name: 'Bulk Co', customer_number: 'C-B1', pan: '', gst_number: '24ABCDEF1234A1Z5', mobile: '',
    address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
    credit_limit: 0, is_active: true
  }).customer!.id;
  await tick();

  otherCustId = st.createCustomer({
    customer_name: 'Other Co', customer_number: 'C-B2', pan: '', gst_number: '', mobile: '',
    address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
    credit_limit: 0, is_active: true
  }).customer!.id;
  await tick();

  st.createStockReceipt(
    { supplierName: 'Mill', referenceNumber: 'PO-BULK', receiptDate: now(), notes: '' },
    [{ productId: prodId, unitId: 'uom-pcs', quantity: 500, unitCost: 10 }]
  );

  // Five bills: Sep 40, Oct 20 units, then three current-month bills (10, 10,
  // 5 units) dated NOW (never in the future, whatever time the suite runs).
  // The November challans are dated late October — challans first, billed now.
  const today = now().slice(0, 10);
  const plan: Array<{ ref: string; day: string; qty: number; from: string; to: string }> = [
    { ref: 'CH-B-SEP', day: '2026-09-05', qty: 40, from: '2026-09-01', to: '2026-09-30' },
    { ref: 'CH-B-OCT', day: '2026-10-05', qty: 20, from: '2026-10-01', to: '2026-10-27' },
    { ref: 'CH-B-N1', day: '2026-10-28', qty: 10, from: '2026-10-28', to: today },
    { ref: 'CH-B-N2', day: '2026-10-29', qty: 10, from: '2026-10-29', to: today },
    { ref: 'CH-B-N3', day: '2026-10-30', qty: 5, from: '2026-10-30', to: today }
  ];
  for (const p of plan) {
    expect(
      st.dispatchBatchInventoryToCustomer({
        customerId: custId, referenceId: p.ref, movementDate: at(p.day),
        items: [{ productId: prodId, unitId: 'uom-pcs', quantity: p.qty }]
      }).success
    ).toBe(true);
    await tick();
    const inv = st.createInvoiceFromPeriod({
      customerId: custId, periodStart: p.from, periodEnd: p.to,
      status: 'FINALIZED', invoiceDate: now()
    });
    expect(inv.success).toBe(true);
    billIds.push(inv.invoiceId!);
    await tick();
  }

  // A FINALIZED bill for the OTHER customer (stale-selection guard test).
  expect(
    st.dispatchBatchInventoryToCustomer({
      customerId: otherCustId, referenceId: 'CH-B-OTH', movementDate: at('2026-10-06'),
      items: [{ productId: prodId, unitId: 'uom-pcs', quantity: 5 }]
    }).success
  ).toBe(true);
  await tick();
  const other = st.createInvoiceFromPeriod({
    customerId: otherCustId, periodStart: '2026-10-06', periodEnd: '2026-10-31',
    status: 'FINALIZED', invoiceDate: now()
  });
  expect(other.success).toBe(true);
  otherInvoiceId = other.invoiceId!;
});

const outOf = (id: string) => state().getInvoiceOutstanding(id).outstanding;
const paymentsFor = (id: string) =>
  Object.values(state().invoicePayments).filter((p) => p.invoice_id === id && p.status === 'ACTIVE');

describe('bulk payment collection (one receipt across several bills)', () => {
  it('closes the selected bills oldest-first, each with its own row sharing one reference', () => {
    const [sepId, octId] = billIds;
    const total = roundCurrency(outOf(sepId) + outOf(octId));
    const res = state().createBulkInvoicePayment({
      customerId: custId,
      invoiceIds: [octId, sepId], // deliberately out of order
      amount: total,
      paymentMethod: 'BANK_TRANSFER',
      referenceNumber: 'UTR-BULK-1',
      notes: 'Single milestone received',
      paymentDate: now()
    });
    expect(res.success).toBe(true);

    // Both bills fully settled — one payment row each, shared reference.
    expect(outOf(sepId)).toBe(0);
    expect(outOf(octId)).toBe(0);
    const sepRows = paymentsFor(sepId);
    const octRows = paymentsFor(octId);
    expect(sepRows).toHaveLength(1);
    expect(octRows).toHaveLength(1);
    expect(sepRows[0].reference_number).toBe('UTR-BULK-1');
    expect(octRows[0].reference_number).toBe('UTR-BULK-1');
    expect(sepRows[0].amount + octRows[0].amount).toBe(total);
    // FIFO: the September bill was paid first and in full.
    expect(res.allocations).toEqual([
      { invoiceId: sepId, amount: sepRows[0].amount, fullySettled: true },
      { invoiceId: octId, amount: octRows[0].amount, fullySettled: true }
    ]);
  });

  it('a short receipt closes the oldest bill and partially pays the next', () => {
    const [, , novA, novB] = billIds;
    const dueA = outOf(novA);
    const dueB = outOf(novB);
    const res = state().createBulkInvoicePayment({
      customerId: custId,
      invoiceIds: [novB, novA], // out of order on purpose — FIFO must reorder
      amount: roundCurrency(dueA + 500), // covers Nov-a fully, Nov-b partially
      paymentMethod: 'CASH',
      referenceNumber: 'UTR-BULK-2',
      notes: '',
      paymentDate: now()
    });
    expect(res.success).toBe(true);
    expect(outOf(novA)).toBe(0);
    expect(outOf(novB)).toBe(roundCurrency(dueB - 500));
    expect(res.allocations).toEqual([
      { invoiceId: novA, amount: dueA, fullySettled: true },
      { invoiceId: novB, amount: 500, fullySettled: false }
    ]);
  });

  it('rejects more money than the selection owes, writing nothing', () => {
    const [, , , , novC] = billIds;
    const before = paymentsFor(novC).length;
    const res = state().createBulkInvoicePayment({
      customerId: custId,
      invoiceIds: [novC],
      amount: roundCurrency(outOf(novC) + 1000),
      paymentMethod: 'CASH',
      referenceNumber: 'UTR-BULK-X',
      notes: '',
      paymentDate: now()
    });
    expect(res.success).toBe(false);
    expect(res.error).toContain('exceeds');
    expect(paymentsFor(novC)).toHaveLength(before);
  });

  it('rejects a stale selection carrying a foreign bill', () => {
    const res = state().createBulkInvoicePayment({
      customerId: custId,
      invoiceIds: [otherInvoiceId],
      amount: 100,
      paymentMethod: 'CASH',
      referenceNumber: 'UTR-BULK-Y',
      notes: '',
      paymentDate: now()
    });
    expect(res.success).toBe(false);
    expect(res.error).toContain('does not belong');
  });

  it('fully settled months vanish from another ledger\u2019s outstanding summary', () => {
    const s = state();
    // The untouched November bill's ledger: Sep and Oct were closed by the
    // bulk receipt, so the summary shows NO previous-month rows at all —
    // only the anchor month's own row counting the two unsettled
    // November bills (this one + the partially paid sibling).
    const invoice = s.invoices[billIds[4]];
    const model = buildInvoiceLedgerModel({
      invoice,
      items: Object.values(s.invoiceItems).filter((i) => i.invoice_id === invoice.id),
      allocations: Object.values(s.invoiceAllocations).filter((a) => a.invoice_id === invoice.id),
      movements: s.customerInventoryMovements,
      products: s.products,
      uoms: s.uoms,
      productUnits: s.productUnits,
      getPieceWeightMapping: s.getPieceWeightMapping,
      customerInvoices: Object.values(s.invoices).filter((i) => i.customer_id === custId),
      customerPayments: Object.values(s.invoicePayments)
    });
    expect(model.previousOutstanding.months).toEqual([]);
    expect(model.previousOutstanding.total).toBe(0);
    expect(model.previousOutstanding.currentMonth?.invoiceCount).toBe(2);
    const novBDue = outOf(billIds[3]);
    const novCDue = outOf(billIds[4]);
    expect(model.previousOutstanding.currentMonth?.outstanding).toBe(
      roundCurrency(novBDue + novCDue)
    );
    expect(model.previousOutstanding.totalPending).toBe(roundCurrency(novBDue + novCDue));
  });

  it('a pure allocation preview matches the store\u2019s FIFO exactly', async () => {
    const { allocateBulkAmount } = await import('../../src/utils/calculations');
    const plan = allocateBulkAmount(
      [{ id: 'x', outstanding: 4200 }, { id: 'y', outstanding: 2100 }, { id: 'z', outstanding: 1050 }],
      6300
    );
    expect(plan).toEqual([
      { id: 'x', amount: 4200, fullySettled: true },
      { id: 'y', amount: 2100, fullySettled: true }
    ]);
  });
});
