import { describe, it, expect } from 'vitest';
import type { Invoice, InvoiceItem } from '../../src/types/database';
import { buildGstr1Model, buildGstr1Csv } from '../../src/utils/gstr1';

// Pure model tests — crafted invoices/items, no store. The GSTR-1 sheet is
// what the GST practitioner reads while typing into the portal: B2B rows are
// ONE per invoice PER RATE (a bill mixing 5% and 12% lines enters as two
// rows), B2C collapses the unregistered parties to rate-wise summaries per
// place of supply.

const custSnap = (gst: string, state: string, stateCode: string): Invoice['customer_snapshot'] => ({
  customer_name: 'X Traders', gujarati_name: null, pan: '', gst_number: gst, email: '', mobile: '',
  address: '', city: '', state, country: 'India', postal_code: '', state_code: stateCode
});

let seq = 0;
const inv = (
  id: string,
  number: string,
  date: string,
  gst: string,
  state: string,
  stateCode: string,
  m: { taxable: number; cgst: number; sgst: number; igst: number; grand: number }
): Invoice => ({
  id, invoice_number: number, customer_id: 'c-x', invoice_date: `${date}T06:00:00.000Z`,
  fy: '2026-27', billing_period_start: '2026-01-01', billing_period_end: '2026-01-31',
  status: 'FINALIZED', subtotal: m.taxable, discount: 0, taxable_amount: m.taxable,
  cgst: m.cgst, sgst: m.sgst, igst: m.igst, other_charges: 0, grand_total: m.grand,
  customer_snapshot: custSnap(gst, state, stateCode),
  business_snapshot: {} as Invoice['business_snapshot'],
  bank_snapshot: {} as Invoice['bank_snapshot'],
  notes: '', created_at: '', updated_at: ''
});

const item = (
  id: string, invoiceId: string, rate: number,
  m: { taxable: number; cgst: number; sgst: number; igst: number }
): InvoiceItem => ({
  id, invoice_id: invoiceId, product_id: 'p1', product_name_snapshot: 'Thing', hsn_snapshot: 'S1',
  unit_id: 'uom-pcs', uom_snapshot: 'PCS', quantity: 1, unit_price: m.taxable, discount: 0,
  taxable_amount: m.taxable, gst_rate: rate, cgst: m.cgst, sgst: m.sgst, igst: m.igst,
  extra_charges: 0, line_total: m.taxable, created_at: ''
});

describe('buildGstr1Model — the GSTR-1 portal entry layout', () => {
  it('reports taxable and tax net of a pre-GST discount', () => {
    // ₹1000 taxable @ 5%, 10% concession before GST → ₹900 taxable, ₹45 tax.
    const discounted: Invoice = {
      ...inv('i1', '105', '2026-01-05', '24AACCA1234A1Z5', 'Gujarat', '24', {
        taxable: 900, cgst: 22.5, sgst: 22.5, igst: 0, grand: 945
      }),
      original_grand_total: 1050,
      discount_basis: 'TAXABLE',
      discount_percent: 10,
      discount_amount: 100
    };
    const items = {
      a: item('a', 'i1', 5, { taxable: 1000, cgst: 25, sgst: 25, igst: 0 })
    };
    const model = buildGstr1Model({ invoices: [discounted], invoiceItems: items });
    expect(model.b2b[0]).toMatchObject({
      taxableValue: 900, cgst: 22.5, sgst: 22.5, invoiceValue: 945
    });
    expect(model.totals).toMatchObject({ taxable: 900, cgst: 22.5, sgst: 22.5 });
    expect(model.discountTotal).toBe(100);
    expect(model.discounts).toMatchObject([{
      invoiceNumber: '105-gst-26/27',
      originalTaxable: 1000, percent: 10, discountAmount: 100,
      taxableAfter: 900, taxAfter: 45
    }]);

    const csv = buildGstr1Csv(model, { businessName: 'B', gstin: '24X', periodLabel: 'January' });
    expect(csv.content).toContain('DISCOUNT DETAILS');
    expect(csv.content).toContain('"105-gst-26/27","05-01-2026","X Traders","24AACCA1234A1Z5","1000.00","10","100.00","900.00","45.00"');
  });

  it('splits a B2B invoice into one row per rate with intra-state halves', () => {
    // One bill, two rates, intra-state (supplier Gujarat 24, buyer Gujarat 24).
    const invoices = [
      inv('i1', '105', '2026-01-05', '24AACCA1234A1Z5', 'Gujarat', '24', {
        taxable: 1500, cgst: 55, sgst: 55, igst: 0, grand: 1710
      })
    ];
    const items = {
      a: item('a', 'i1', 5, { taxable: 1000, cgst: 25, sgst: 25, igst: 0 }),
      b: item('b', 'i1', 12, { taxable: 500, cgst: 30, sgst: 30, igst: 0 })
    };
    const model = buildGstr1Model({ invoices, invoiceItems: items });

    expect(model.b2b).toHaveLength(2);
    // Rates ascend within the invoice.
    expect(model.b2b[0]).toMatchObject({
      gstin: '24AACCA1234A1Z5', receiverName: 'X Traders', invoiceNumber: '105-gst-26/27',
      invoiceDate: '05-01-2026', invoiceValue: 1710, placeOfSupply: '24-Gujarat',
      rate: 5, taxableValue: 1000, cgst: 25, sgst: 25, igst: 0
    });
    expect(model.b2b[1]).toMatchObject({ rate: 12, taxableValue: 500, cgst: 30, sgst: 30 });
    expect(model.totals).toEqual({ invoiceCount: 1, taxable: 1500, cgst: 55, sgst: 55, igst: 0 });
    // HSN rides on every B2B row and the Table-12 summary totals it.
    expect(model.b2b.map((r) => r.hsn)).toEqual(['S1', 'S1']);
    expect(model.hsn).toEqual([
      {
        hsn: 'S1', description: 'Thing', uqc: 'PCS', quantity: 1, rate: 5,
        taxableValue: 1000, igst: 0, cgst: 25, sgst: 25, cess: 0
      },
      {
        hsn: 'S1', description: 'Thing', uqc: 'PCS', quantity: 1, rate: 12,
        taxableValue: 500, igst: 0, cgst: 30, sgst: 30, cess: 0
      }
    ]);
    // No unregistered parties → B2C section is empty.
    expect(model.b2c).toEqual([]);
  });

  it('splits B2B rows by HSN as well as rate and summarises HSN-wise across B2B and B2C', () => {
    const invoices = [
      inv('i4', '108', '2026-01-08', '24AACCA1234A1Z5', 'Gujarat', '24', {
        taxable: 900, cgst: 22.5, sgst: 22.5, igst: 0, grand: 945
      }),
      inv('i5', '109', '2026-01-09', '', 'Gujarat', '24', {
        taxable: 100, cgst: 2.5, sgst: 2.5, igst: 0, grand: 105
      })
    ];
    const withHsn = (id: string, invoiceId: string, hsn: string, taxable: number): InvoiceItem => ({
      ...item(id, invoiceId, 5, { taxable, cgst: taxable * 0.025, sgst: taxable * 0.025, igst: 0 }),
      hsn_snapshot: hsn
    });
    const model = buildGstr1Model({
      invoices,
      invoiceItems: {
        // Same invoice, same rate, two HSNs → two Table-4 rows.
        a: withHsn('a', 'i4', '7318', 500),
        b: withHsn('b', 'i4', '3923', 400),
        // Unregistered bill at the same rate joins the HSN summary.
        c: withHsn('c', 'i5', '7318', 100)
      }
    });

    expect(model.b2b).toHaveLength(2);
    expect(model.b2b.map((r) => r.hsn)).toEqual(['3923', '7318']);
    expect(model.b2b.map((r) => r.taxableValue)).toEqual([400, 500]);
    // Table 12 aggregates B2B + B2C for the same HSN/rate/unit.
    expect(model.hsn).toEqual([
      {
        hsn: '3923', description: 'Thing', uqc: 'PCS', quantity: 1, rate: 5,
        taxableValue: 400, igst: 0, cgst: 10, sgst: 10, cess: 0
      },
      {
        hsn: '7318', description: 'Thing', uqc: 'PCS', quantity: 2, rate: 5,
        taxableValue: 600, igst: 0, cgst: 15, sgst: 15, cess: 0
      }
    ]);
  });

  it('B2C collapses unregistered parties to per-place-of-supply rate rows; range filters by invoice date', () => {
    const invoices = [
      inv('i2', '106', '2026-01-15', '', 'Maharashtra', '27', {
        taxable: 2000, cgst: 0, sgst: 0, igst: 360, grand: 2360
      }),
      inv('i3', '107', '2026-02-10', '', 'Gujarat', '24', {
        taxable: 100, cgst: 2.5, sgst: 2.5, igst: 0, grand: 105
      })
    ];
    const items = {
      a: item('a', 'i2', 18, { taxable: 2000, cgst: 0, sgst: 0, igst: 360 }),
      b: item('b', 'i3', 5, { taxable: 100, cgst: 2.5, sgst: 2.5, igst: 0 })
    };

    const all = buildGstr1Model({ invoices, invoiceItems: items });
    expect(all.b2b).toEqual([]);
    expect(all.b2c).toHaveLength(2); // two places of supply
    expect(all.b2c[0]).toMatchObject({
      placeOfSupply: '24-Gujarat', rate: 5, taxableValue: 100, cgst: 2.5, sgst: 2.5, igst: 0
    });
    expect(all.b2c[1]).toMatchObject({
      placeOfSupply: '27-Maharashtra', rate: 18, taxableValue: 2000, igst: 360
    });
    expect(all.totals.invoiceCount).toBe(2);

    // January only: the February bill drops out.
    const jan = buildGstr1Model({ invoices, invoiceItems: items, from: '2026-01-01', to: '2026-01-31' });
    expect(jan.totals).toEqual({ invoiceCount: 1, taxable: 2000, cgst: 0, sgst: 0, igst: 360 });
    expect(jan.b2c).toHaveLength(1);
    expect(jan.b2c[0].placeOfSupply).toBe('27-Maharashtra');

    // Both bounds are inclusive — a single-day window still catches the bill.
    const oneDay = buildGstr1Model({ invoices, invoiceItems: items, from: '2026-01-15', to: '2026-01-15' });
    expect(oneDay.totals.invoiceCount).toBe(1);
  });
});

describe('buildGstr1Csv — the file the GST person reads while typing', () => {
  const model = buildGstr1Model({
    invoices: [
      inv('i1', '105', '2026-01-05', '24AACCA1234A1Z5', 'Gujarat', '24', {
        taxable: 1500, cgst: 55, sgst: 55, igst: 0, grand: 1710
      }),
      inv('i2', '106', '2026-01-20', '', 'Maharashtra', '27', {
        taxable: 2000, cgst: 0, sgst: 0, igst: 360, grand: 2360
      })
    ],
    invoiceItems: {
      a: item('a', 'i1', 5, { taxable: 1000, cgst: 25, sgst: 25, igst: 0 }),
      b: item('b', 'i1', 12, { taxable: 500, cgst: 30, sgst: 30, igst: 0 }),
      c: item('c', 'i2', 18, { taxable: 2000, cgst: 0, sgst: 0, igst: 360 })
    }
  });

  it('carries the portal column order, dd-mm-yyyy dates and both sections', () => {
    const { content } = buildGstr1Csv(model, {
      businessName: 'Maruti Infotech', gstin: '24ABCDE1234F1Z5',
      periodLabel: '01-01-2026 to 31-01-2026', from: '2026-01-01', to: '2026-01-31'
    });
    // Portal B2B column order, with HSN inserted beside Rate.
    expect(content).toContain(
      '"GSTIN/UIN of Recipient","Receiver Name","Invoice Number","Invoice Date","Invoice Value","Place of Supply","Reverse Charge","Applicable % of Tax Rate","Invoice Type","HSN","Rate","Taxable Value","Cess Amount","Cgst Amount","Sgst Amount","Igst Amount"'
    );
    // B2B row: rate-wise split of invoice 105, intra-state halves cross-check.
    expect(content).toContain('"24AACCA1234A1Z5","X Traders","105-gst-26/27","05-01-2026","1710.00","24-Gujarat","N","","Regular","S1","5","1000.00","0.00","25.00","25.00","0.00"');
    expect(content).toContain('"24AACCA1234A1Z5","X Traders","105-gst-26/27","05-01-2026","1710.00","24-Gujarat","N","","Regular","S1","12","500.00","0.00","30.00","30.00","0.00"');
    // B2C section: unregistered party as a rate-wise summary row.
    expect(content).toContain('"B2C RATE-WISE SUMMARY (Table 7 - unregistered parties)"');
    expect(content).toContain('"Place of Supply","Rate","Taxable Value","Cess Amount","Cgst","Sgst","Igst"');
    expect(content).toContain('"27-Maharashtra","18","2000.00","0.00","0.00","0.00","360.00"');
    // HSN-wise summary (Table 12) carries the HSN, unit and quantity.
    expect(content).toContain('"HSN-WISE SUMMARY (Table 12 - HSN, rate and unit)"');
    expect(content).toContain('"HSN","Description","UQC","Total Quantity","Rate","Taxable Value","Integrated Tax","Central Tax","State/UT Tax","Cess Amount"');
    expect(content).toContain('"S1","Thing","PCS","1","5","1000.00","0.00","25.00","25.00","0.00"');
    // Section title + period header.
    expect(content).toContain('"B2B INVOICES (Table 4 - one row per invoice, rate and HSN)"');
    expect(content).toContain('"GSTR-1 PORTAL ENTRY SHEET - Period: 01-01-2026 to 31-01-2026"');
  });

  it('names the file by the period', () => {
    const ranged = buildGstr1Csv(model, {
      businessName: 'B', gstin: '', periodLabel: 'x', from: '2026-01-01', to: '2026-01-31'
    });
    expect(ranged.filename).toBe('GSTR1-Entry-2026-01-01-to-2026-01-31.csv');
    const allTime = buildGstr1Csv(model, { businessName: 'B', gstin: '', periodLabel: 'All time' });
    expect(allTime.filename).toBe('GSTR1-Entry-All-Time.csv');
  });
});
