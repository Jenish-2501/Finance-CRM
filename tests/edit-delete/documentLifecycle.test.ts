import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { buildPartyPaymentRows } from '../../src/utils/partyPayments';
import { roundCurrency } from '../../src/utils/calculations';

// Node has no window; the store guards all bridge access, so a bare stub suffices.
(globalThis as unknown as { window: unknown }).window ??= {};

let api: Awaited<ReturnType<typeof loadStore>>;
async function loadStore() {
  return (await import('../../src/store/accountingStore')).useAccountingStore;
}

function state() {
  return api.getState();
}

// Isolated FYs keep the GST series deterministic regardless of seed invoices
// (the seed's invoices live in FY 2025-26 with legacy, non-plain numbers).
const FY_EDIT = '2019-04-10T10:00:00Z'; // 2019-20
const FY_EDIT_LATER = '2019-05-12T10:00:00Z'; // 2019-20
const FY_DELETE = '2018-04-10T10:00:00Z'; // 2018-19
const FY_NUMBER = '2017-04-10T10:00:00Z'; // 2017-18
const FY_PAY = '2016-04-10T10:00:00Z'; // 2016-17
const FY_CANCEL_PAID = '2014-04-10T10:00:00Z'; // 2014-15
const FY_DELETE_PAID = '2015-04-10T10:00:00Z'; // 2015-16

const PROD_A = 'prod-1';
const PROD_B = 'prod-2';
const UNIT = 'uom-pcs';

let custA = '';
let custB = '';
let prodC = '';
let prodD = '';

function makeInvoice(opts: {
  customerId?: string;
  invoiceDate: string;
  items?: Array<{ productId?: string; quantity?: number; unitPrice?: number }>;
  status?: 'DRAFT' | 'FINALIZED';
  notes?: string;
  otherCharges?: number;
}) {
  const { invoiceDate, customerId = custA, status = 'DRAFT', notes = '', otherCharges = 0 } = opts;
  const items = (opts.items ?? [{ productId: PROD_A, quantity: 2, unitPrice: 100 }]).map((i) => ({
    productId: i.productId ?? PROD_A,
    unitId: UNIT,
    quantity: i.quantity ?? 2,
    unitPrice: i.unitPrice ?? 100,
  }));
  return state().createInvoice({
    customerId,
    billingPeriodStart: '2019-04-01',
    billingPeriodEnd: '2019-04-30',
    items,
    otherCharges,
    notes,
    status,
    invoiceDate,
  });
}

function inv(id: string) {
  return state().invoices[id];
}

function itemsOf(id: string) {
  return Object.values(state().invoiceItems).filter((i) => i.invoice_id === id);
}

function seriesFor(fy: string) {
  return Object.values(state().invoiceSeries).find((s) => s.fy === fy);
}

function dispatch(customerId: string, referenceId: string, quantity: number, productId = prodC) {
  return state().dispatchBatchInventoryToCustomer({
    customerId,
    referenceId,
    items: [{ productId, unitId: UNIT, quantity }],
  });
}

function headerOfMovement(movementId: string) {
  const mov = state().customerInventoryMovements[movementId];
  return mov?.document_id ? state().dispatchDocuments[mov.document_id] : undefined;
}

beforeAll(async () => {
  api = await loadStore();
  const st = state();

  const c1 = st.createCustomer({
    customer_name: 'Edit Delete Co', customer_number: 'C-9001', pan: '', gst_number: '',
    mobile: '', address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
    credit_limit: 0, is_active: true,
  });
  custA = c1.customer!.id;

  const c2 = st.createCustomer({
    customer_name: 'Edit Delete Co II', customer_number: 'C-9002', pan: '', gst_number: '',
    mobile: '', address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: '',
    credit_limit: 0, is_active: true,
  });
  custB = c2.customer!.id;

  prodC = st.createProduct(
    { product_name: 'Challan Lifecycle Widget', hsn_code: 'CLW-1', description: '', primary_unit_id: 'uom-pcs', is_active: true },
    100
  ).id;
  prodD = st.createProduct(
    { product_name: 'Return Lifecycle Widget', hsn_code: 'RLW-1', description: '', primary_unit_id: 'uom-pcs', is_active: true },
    100
  ).id;

  st.createStockReceipt(
    { supplierName: 'Mill', referenceNumber: 'PO-LIFECYCLE', receiptDate: new Date().toISOString(), notes: '' },
    [
      { productId: prodC, unitId: UNIT, quantity: 500, unitCost: 80 },
      { productId: prodD, unitId: UNIT, quantity: 500, unitCost: 80 },
    ]
  );
});

afterAll(() => {
  state().resetToSeedData();
});

describe('invoice edit — the document number is frozen', () => {
  it('draft edit keeps the number and the series counter', () => {
    const created = makeInvoice({ invoiceDate: FY_EDIT });
    expect(created.success).toBe(true);
    const id = created.invoiceId as string;
    const before = inv(id);
    const seriesBefore = seriesFor(before.fy)?.next_number;

    const res = state().updateInvoice(id, {
      notes: 'Corrected note',
      otherCharges: 25,
      items: [{ productId: PROD_A, unitId: UNIT, quantity: 3, unitPrice: 120, discount: 10 }],
    });
    expect(res.success).toBe(true);

    const after = inv(id);
    expect(after.invoice_number).toBe(before.invoice_number);
    expect(after.fy).toBe(before.fy);
    expect(after.notes).toBe('Corrected note');
    expect(after.other_charges).toBe(25);
    expect(itemsOf(id)).toHaveLength(1);
    expect(itemsOf(id)[0].quantity).toBe(3);
    expect(itemsOf(id)[0].unit_price).toBe(120);
    expect(seriesFor(before.fy)?.next_number).toBe(seriesBefore);
  });

  it('draft edit recomputes totals and can change the customer when unbilled', () => {
    const created = makeInvoice({ invoiceDate: FY_EDIT_LATER });
    const id = created.invoiceId as string;
    const before = inv(id);

    const res = state().updateInvoice(id, { customerId: custB });
    expect(res.success).toBe(true);
    const after = inv(id);
    expect(after.customer_id).toBe(custB);
    expect(after.customer_snapshot.customer_name).toBe('Edit Delete Co II');
    expect(after.invoice_number).toBe(before.invoice_number);
    expect(after.grand_total).toBe(before.grand_total);
  });

  it('refuses a date change that would cross into another financial year', () => {
    const created = makeInvoice({ invoiceDate: FY_EDIT });
    const id = created.invoiceId as string;
    const before = inv(id);

    const res = state().updateInvoice(id, { invoiceDate: '2026-05-10T10:00:00Z' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/financial year/i);
    expect(inv(id).invoice_number).toBe(before.invoice_number);
    expect(inv(id).fy).toBe(before.fy);
    expect(inv(id).invoice_date).toBe(before.invoice_date);
  });

  it('finalized invoices only accept notes and other charges', () => {
    const created = makeInvoice({ invoiceDate: FY_EDIT, status: 'FINALIZED' });
    const id = created.invoiceId as string;

    const lineEdit = state().updateInvoice(id, {
      items: [{ productId: PROD_A, unitId: UNIT, quantity: 5, unitPrice: 90 }],
    });
    expect(lineEdit.success).toBe(false);

    const dateEdit = state().updateInvoice(id, { invoiceDate: FY_EDIT_LATER });
    expect(dateEdit.success).toBe(false);

    const customerEdit = state().updateInvoice(id, { customerId: custB });
    expect(customerEdit.success).toBe(false);

    const header = state().updateInvoice(id, { notes: 'Header note', otherCharges: 12 });
    expect(header.success).toBe(true);
    expect(inv(id).notes).toBe('Header note');
    expect(inv(id).other_charges).toBe(12);
  });

  it('a finalized invoice with an active payment cannot be edited at all', () => {
    const created = makeInvoice({ invoiceDate: FY_PAY, status: 'FINALIZED', items: [{ quantity: 2, unitPrice: 100 }] });
    const id = created.invoiceId as string;
    const pay = state().createInvoicePayment({
      invoiceId: id,
      amount: 50,
      paymentMethod: 'CASH',
      referenceNumber: 'RCPT-1',
      notes: '',
    });
    expect(pay.success).toBe(true);

    const blocked = state().updateInvoice(id, { notes: 'should fail' });
    expect(blocked.success).toBe(false);
    expect(blocked.error).toMatch(/payment/i);

    state().cancelInvoicePayment(pay.paymentId as string, 'test reversal');
    const allowed = state().updateInvoice(id, { notes: 'now allowed' });
    expect(allowed.success).toBe(true);
    expect(inv(id).notes).toBe('now allowed');
  });

  it('cancelled invoices cannot be edited', () => {
    const created = makeInvoice({ invoiceDate: FY_EDIT });
    const id = created.invoiceId as string;
    expect(state().cancelInvoice(id, 'no longer needed').success).toBe(true);
    const res = state().updateInvoice(id, { notes: 'nope' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/cancelled/i);
  });

  it('blocks changing the customer when challan allocations are linked', () => {
    const disp = dispatch(custA, '', 4, prodC);
    expect(disp.success).toBe(true);
    const movementId = disp.movementIds![0];
    const created = state().createInvoice({
      customerId: custA,
      billingPeriodStart: '2019-04-01',
      billingPeriodEnd: '2019-04-30',
      items: [
        {
          productId: prodC,
          unitId: UNIT,
          quantity: 4,
          unitPrice: 100,
          movementAllocations: [{ movementId, allocatedQuantity: 4 }],
        },
      ],
      status: 'DRAFT',
      invoiceDate: FY_EDIT,
    });
    const id = created.invoiceId as string;

    const customerChange = state().updateInvoice(id, { customerId: custB });
    expect(customerChange.success).toBe(false);

    const lineChange = state().updateInvoice(id, {
      items: [{ productId: prodC, unitId: UNIT, quantity: 3, unitPrice: 100 }],
    });
    expect(lineChange.success).toBe(false);

    const priceOnly = state().updateInvoice(id, {
      items: [{ productId: prodC, unitId: UNIT, quantity: 4, unitPrice: 110 }],
    });
    expect(priceOnly.success).toBe(true);
    expect(itemsOf(id)[0].unit_price).toBe(110);
    expect(itemsOf(id)[0].quantity).toBe(4);
  });
});

describe('invoice delete — children removed and number lifecycle', () => {
  it('deletes a draft with its line items', () => {
    const created = makeInvoice({ invoiceDate: FY_DELETE });
    const id = created.invoiceId as string;
    expect(itemsOf(id).length).toBeGreaterThan(0);

    expect(state().deleteInvoice(id).success).toBe(true);
    expect(inv(id)).toBeUndefined();
    expect(itemsOf(id)).toHaveLength(0);
  });

  it('blocks deletion while an ACTIVE payment exists', () => {
    const created = makeInvoice({ invoiceDate: FY_DELETE, status: 'FINALIZED' });
    const id = created.invoiceId as string;
    const pay = state().createInvoicePayment({
      invoiceId: id,
      amount: 10,
      paymentMethod: 'CASH',
      referenceNumber: 'RCPT-DEL',
      notes: '',
    });
    expect(pay.success).toBe(true);

    const blocked = state().deleteInvoice(id);
    expect(blocked.success).toBe(false);
    expect(blocked.error).toMatch(/payment/i);
    expect(inv(id)).toBeDefined();

    state().cancelInvoicePayment(pay.paymentId as string, 'reverse for delete');
    expect(state().deleteInvoice(id).success).toBe(true);
    expect(inv(id)).toBeUndefined();
  });

  it('deleting an invoice releases its challan allocations', () => {
    const disp = dispatch(custA, '', 5, prodC);
    const movementId = disp.movementIds![0];
    const created = state().createInvoice({
      customerId: custA,
      billingPeriodStart: '2019-04-01',
      billingPeriodEnd: '2019-04-30',
      items: [
        {
          productId: prodC,
          unitId: UNIT,
          quantity: 5,
          unitPrice: 100,
          movementAllocations: [{ movementId, allocatedQuantity: 5 }],
        },
      ],
      status: 'DRAFT',
      invoiceDate: FY_DELETE,
    });
    const id = created.invoiceId as string;
    expect(Object.values(state().invoiceAllocations).filter((a) => a.invoice_id === id)).toHaveLength(1);

    expect(state().deleteInvoice(id).success).toBe(true);
    expect(Object.values(state().invoiceAllocations).filter((a) => a.invoice_id === id)).toHaveLength(0);
  });

  it('reuses the number when the LAST invoice of the series is deleted', () => {
    const first = makeInvoice({ invoiceDate: FY_NUMBER });
    expect(first.success).toBe(true);
    const firstNum = inv(first.invoiceId as string).invoice_number;

    expect(state().deleteInvoice(first.invoiceId as string).success).toBe(true);

    const second = makeInvoice({ invoiceDate: FY_NUMBER });
    expect(second.success).toBe(true);
    expect(inv(second.invoiceId as string).invoice_number).toBe(firstNum);
  });

  it('leaves a gap and never re-issues an older deleted number', () => {
    const a = makeInvoice({ invoiceDate: FY_NUMBER });
    const b = makeInvoice({ invoiceDate: FY_NUMBER });
    const numA = inv(a.invoiceId as string).invoice_number;
    const numB = inv(b.invoiceId as string).invoice_number;
    expect(Number(numB)).toBe(Number(numA) + 1);

    // Delete the OLDER number; the later document still sits above it.
    expect(state().deleteInvoice(a.invoiceId as string).success).toBe(true);
    const c = makeInvoice({ invoiceDate: FY_NUMBER });
    const numC = inv(c.invoiceId as string).invoice_number;

    expect(numC).not.toBe(numA);
    expect(Number(numC)).toBe(Number(numB) + 1);
  });
});

describe('cancel then delete — a paid invoice leaves no trace on the customer', () => {
  const partyRow = () => {
    const s = state();
    return buildPartyPaymentRows({
      customers: s.customers,
      invoices: s.invoices,
      payments: s.invoicePayments
    }).find((r) => r.customerId === custA)!;
  };

  it('cancelling an invoice with a payment reverses that payment and clears the balance', () => {
    const beforeOutstanding = state().getCustomerOutstanding(custA);
    const beforeRow = partyRow();

    const created = makeInvoice({
      invoiceDate: FY_CANCEL_PAID,
      status: 'FINALIZED',
      items: [{ quantity: 1, unitPrice: 100 }]
    });
    expect(created.success).toBe(true);
    const id = created.invoiceId as string;
    const pay = state().createInvoicePayment({
      invoiceId: id,
      amount: 40,
      paymentMethod: 'CASH',
      referenceNumber: 'RCPT-CANCEL',
      notes: ''
    });
    expect(pay.success).toBe(true);
    // ₹100 bill, ₹40 received → ₹60 still to take from the customer.
    expect(state().getCustomerOutstanding(custA)).toBe(roundCurrency(beforeOutstanding + 60));

    // Cancel works even though money was received: the receipt is reversed in
    // the same action, so no phantom credit can survive the void invoice.
    const res = state().cancelInvoice(id, 'billed by mistake');
    expect(res.success).toBe(true);
    expect(state().invoices[id].status).toBe('CANCELLED');
    expect(state().invoicePayments[pay.paymentId as string].status).toBe('CANCELLED');
    expect(state().getCustomerOutstanding(custA)).toBe(beforeOutstanding);

    // Party payment report returns to exactly the pre-invoice row.
    const afterRow = partyRow();
    expect(afterRow?.billCount ?? 0).toBe(beforeRow?.billCount ?? 0);
    expect(afterRow?.totalBilled ?? 0).toBe(beforeRow?.totalBilled ?? 0);
    expect(afterRow?.totalPaid ?? 0).toBe(beforeRow?.totalPaid ?? 0);
    expect(afterRow?.balance ?? 0).toBe(beforeRow?.balance ?? 0);
  });

  it('deleting the cancelled invoice removes its payments from the customer register', () => {
    const beforeOutstanding = state().getCustomerOutstanding(custA);
    const beforeRow = partyRow();

    const created = makeInvoice({
      invoiceDate: FY_DELETE_PAID,
      status: 'FINALIZED',
      items: [{ quantity: 1, unitPrice: 100 }]
    });
    expect(created.success).toBe(true);
    const id = created.invoiceId as string;
    const pay = state().createInvoicePayment({
      invoiceId: id,
      amount: 100,
      paymentMethod: 'CASH',
      referenceNumber: 'RCPT-DELETE',
      notes: ''
    });
    expect(pay.success).toBe(true);
    expect(state().getCustomerOutstanding(custA)).toBe(beforeOutstanding);

    expect(state().cancelInvoice(id, 'cancel before delete').success).toBe(true);

    // Cancelled invoices are now deletable, and the child payments go with them.
    const del = state().deleteInvoice(id);
    expect(del.success).toBe(true);
    expect(state().invoices[id]).toBeUndefined();
    expect(Object.values(state().invoiceItems).filter((i) => i.invoice_id === id)).toHaveLength(0);
    expect(Object.values(state().invoicePayments).filter((p) => p.invoice_id === id)).toHaveLength(0);
    expect(state().getCustomerOutstanding(custA)).toBe(beforeOutstanding);

    const afterRow = partyRow();
    expect(afterRow?.billCount ?? 0).toBe(beforeRow?.billCount ?? 0);
    expect(afterRow?.totalPaid ?? 0).toBe(beforeRow?.totalPaid ?? 0);
    expect(afterRow?.balance ?? 0).toBe(beforeRow?.balance ?? 0);
  });
});

describe('challan edit — date and quantities only, number frozen', () => {
  it('edits quantities and the paired company stock movement', () => {
    const disp = dispatch(custA, '', 10, prodC);
    expect(disp.success).toBe(true);
    const movementId = disp.movementIds![0];
    const header = headerOfMovement(movementId)!;
    const number = header.document_number;
    const stockAfterDispatch = state().getCurrentCompanyStock(prodC);

    const res = state().updateChallan(header.id, {
      lines: [{ movementId, quantity: 6 }],
    });
    expect(res.success).toBe(true);

    const mov = state().customerInventoryMovements[movementId];
    expect(mov.quantity).toBe(6);
    const paired = Object.values(state().inventoryMovements).find(
      (im) => im.reference_id === movementId && im.movement_type === 'CUSTOMER_DISPATCH'
    );
    expect(paired?.quantity).toBe(6);
    expect(state().dispatchDocuments[header.id].document_number).toBe(number);
    expect(state().getCurrentCompanyStock(prodC)).toBe(stockAfterDispatch + 4);
  });

  it('refuses to add or remove lines', () => {
    const disp = dispatch(custA, '', 4, prodC);
    const movementId = disp.movementIds![0];
    const header = headerOfMovement(movementId)!;

    const res = state().updateChallan(header.id, { lines: [] });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/added or removed/i);
  });

  it('refuses to edit a billed challan', () => {
    const disp = dispatch(custA, '', 6, prodC);
    const movementId = disp.movementIds![0];
    const header = headerOfMovement(movementId)!;
    const invoice = state().createInvoice({
      customerId: custA,
      billingPeriodStart: '2019-04-01',
      billingPeriodEnd: '2019-04-30',
      items: [
        {
          productId: prodC,
          unitId: UNIT,
          quantity: 3,
          unitPrice: 100,
          movementAllocations: [{ movementId, allocatedQuantity: 3 }],
        },
      ],
      status: 'DRAFT',
      invoiceDate: FY_EDIT,
    });
    expect(invoice.success).toBe(true);

    const res = state().updateChallan(header.id, { lines: [{ movementId, quantity: 5 }] });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/billed/i);
  });
});

describe('challan delete — unbilled only, stock restored, number lifecycle', () => {
  it('deletes an unbilled challan and restores company stock', () => {
    const stockBefore = state().getCurrentCompanyStock(prodC);
    const disp = dispatch(custA, '', 9, prodC);
    expect(disp.success).toBe(true);
    const movementId = disp.movementIds![0];
    const header = headerOfMovement(movementId)!;
    const pairedId = Object.values(state().inventoryMovements).find(
      (im) => im.reference_id === movementId && im.movement_type === 'CUSTOMER_DISPATCH'
    )?.id;
    expect(pairedId).toBeDefined();

    expect(state().deleteChallan(header.id).success).toBe(true);

    expect(state().dispatchDocuments[header.id]).toBeUndefined();
    expect(state().customerInventoryMovements[movementId]).toBeUndefined();
    expect(state().inventoryMovements[pairedId as string]).toBeUndefined();
    expect(state().getCurrentCompanyStock(prodC)).toBe(stockBefore);
  });

  it('refuses to delete a billed challan', () => {
    const disp = dispatch(custA, '', 7, prodC);
    const movementId = disp.movementIds![0];
    const header = headerOfMovement(movementId)!;
    state().createInvoice({
      customerId: custA,
      billingPeriodStart: '2019-04-01',
      billingPeriodEnd: '2019-04-30',
      items: [
        {
          productId: prodC,
          unitId: UNIT,
          quantity: 2,
          unitPrice: 100,
          movementAllocations: [{ movementId, allocatedQuantity: 2 }],
        },
      ],
      status: 'DRAFT',
      invoiceDate: FY_EDIT,
    });

    const res = state().deleteChallan(header.id);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/billed/i);
    expect(state().dispatchDocuments[header.id]).toBeDefined();
  });

  it('refuses to delete a return whose credit was applied', () => {
    // Deliver first so the customer actually holds stock to return.
    const deliver = dispatch(custA, '', 10, prodD);
    expect(deliver.success).toBe(true);
    const ret = state().returnBatchFromCustomer({
      customerId: custA,
      referenceId: '',
      items: [{ productId: prodD, unitId: UNIT, quantity: 5, rate: 100 }],
    });
    expect(ret.success).toBe(true);
    const returnMov = Object.values(state().customerInventoryMovements).find(
      (m) => m.customer_id === custA && m.movement_type === 'RETURN' && m.product_id === prodD
    )!;
    const header = state().dispatchDocuments[returnMov.document_id as string];

    const invoice = makeInvoice({
      invoiceDate: FY_EDIT,
      status: 'FINALIZED',
      items: [{ productId: PROD_A, quantity: 2, unitPrice: 100 }],
    });
    expect(invoice.success).toBe(true);
    const applied = state().applyReturnCreditToInvoice({
      invoiceId: invoice.invoiceId as string,
      amount: 100,
    });
    expect(applied.success).toBe(true);

    const res = state().deleteChallan(header.id);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/credit/i);
    expect(state().dispatchDocuments[header.id]).toBeDefined();
  });

  it('reuses the last document number after deletion', () => {
    const disp = dispatch(custA, '', 3, prodC);
    const movementId = disp.movementIds![0];
    const header = headerOfMovement(movementId)!;
    const number = header.document_number;

    expect(state().deleteChallan(header.id).success).toBe(true);

    const again = dispatch(custA, '', 3, prodC);
    expect(again.success).toBe(true);
    expect(again.referenceId).toBe(number);
  });

  it('leaves a gap when an older document number is deleted', () => {
    const a = dispatch(custA, '', 2, prodC);
    const b = dispatch(custA, '', 2, prodC);
    const numA = a.referenceId as string;
    const numB = b.referenceId as string;
    expect(Number(numB)).toBe(Number(numA) + 1);

    const headerA = headerOfMovement(a.movementIds![0])!;
    expect(state().deleteChallan(headerA.id).success).toBe(true);

    const c = dispatch(custA, '', 2, prodC);
    expect(c.referenceId).not.toBe(numA);
    expect(Number(c.referenceId)).toBe(Number(numB) + 1);
  });
});
