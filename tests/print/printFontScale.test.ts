import { describe, it, expect } from 'vitest';
import type { jsPDF } from 'jspdf';
import {
  PRINT_FONT,
  buildMovementLedgerPdf,
  buildPartyPaymentReportPdf
} from '../../src/utils/pdfDocuments';
import { SEED_BUSINESS_SETTINGS } from '../../src/data/seedData';
import type { PartyPaymentRow } from '../../src/utils/partyPayments';

// ---------------------------------------------------------------------------
// Shared print type scale.
//
// The client asked for the invoice's enlarged type on every customer-facing
// print. The delivery challan is a fixed A5 booklet and stays on its own
// page-fit metrics (tests/challan-pdf locks that geometry). These tests pin the
// shared scale and prove the two standalone A4 reports actually render it.
// ---------------------------------------------------------------------------

const PT_PER_MM = 72 / 25.4;

function raw(doc: jsPDF): string {
  return Buffer.from(doc.output('arraybuffer') as ArrayBuffer).toString('latin1');
}

/** Font size of every text run rendering exactly `needle` (uncompressed stream). */
function textRuns(doc: jsPDF, needle: string): Array<{ size: number }> {
  const runs: Array<{ size: number }> = [];
  const stream = raw(doc);
  // Escaped parentheses inside a run must not end the Tj literal.
  const re = /\/(F\d+) ([\d.]+) Tf|(-?[\d.]+) (-?[\d.]+) Td|\(((?:[^()\\]|\\.)*)\) Tj/g;
  let size = 0;
  for (let m = re.exec(stream); m; m = re.exec(stream)) {
    if (m[2] !== undefined) size = Number(m[2]);
    else if (m[5] !== undefined && m[5].replace(/\\([()\\])/g, '$1') === needle) runs.push({ size });
  }
  return runs;
}

const rows: PartyPaymentRow[] = [
  {
    customerId: 'c2', customerName: 'Beta Corp', customerNumber: 'C-P2', mobile: '+91 90000 00002',
    billCount: 3, totalBilled: 24600, totalPaid: 24600, balance: 0
  },
  {
    customerId: 'c1', customerName: 'Alpha Traders', customerNumber: 'C-P1', mobile: '+91 90000 00001',
    billCount: 2, totalBilled: 15000, totalPaid: 9000, balance: 6000
  }
];

describe('shared print type scale', () => {
  it('steps every non-challan body size up to the invoice-era scale', () => {
    expect(PRINT_FONT.header).toBeGreaterThan(1.15);
    expect(PRINT_FONT.body).toBeGreaterThanOrEqual(8.5);
    expect(PRINT_FONT.label).toBeGreaterThanOrEqual(8.5);
    expect(PRINT_FONT.meta).toBeGreaterThanOrEqual(8.5);
    expect(PRINT_FONT.note).toBeGreaterThanOrEqual(8.5);
  });

  it('movement ledger renders rows, labels and letterhead at the raised sizes', () => {
    const doc = buildMovementLedgerPdf({
      business: SEED_BUSINESS_SETTINGS,
      customerName: 'Ledger Co',
      customerMeta: 'C-L1',
      periodLabel: '01-01-2026 to 31-01-2026',
      rows: [{
        date: '05-02-2026', docNo: '501', type: 'DELIVERY',
        productName: 'Steel Rod 20mm', qty: '500', unitCode: 'PCS', weight: '12.5 KG'
      }],
      totals: [{
        productName: 'Steel Rod 20mm', dispatched: '500', returned: '200',
        net: '300', unitCode: 'PCS', netWeight: '12.5 KG'
      }]
    });

    // Header (compact 12.5pt × shared scale) — proves the letterhead scale.
    const header = textRuns(doc, 'ABC INDUSTRIES PVT LTD');
    expect(header).toHaveLength(1);
    expect(header[0].size).toBeCloseTo(12.5 * PRINT_FONT.header, 2);

    // Movement row + product-wise totals row both use the body size.
    const product = textRuns(doc, 'Steel Rod 20mm');
    expect(product).toHaveLength(2);
    for (const run of product) expect(run.size).toBe(PRINT_FONT.body);

    const type = textRuns(doc, 'DELIVERY');
    expect(type.length).toBeGreaterThanOrEqual(1);
    for (const run of type) expect(run.size).toBe(PRINT_FONT.body);

    const label = textRuns(doc, 'PRODUCT-WISE TOTALS');
    expect(label).toHaveLength(1);
    expect(label[0].size).toBe(PRINT_FONT.label);
  });

  it('party payment report renders the bigger body and keeps money on one run', () => {
    const doc = buildPartyPaymentReportPdf({
      business: SEED_BUSINESS_SETTINGS,
      reportDate: '02-11-2026',
      rows
    });

    const header = textRuns(doc, 'ABC INDUSTRIES PVT LTD');
    expect(header).toHaveLength(1);
    expect(header[0].size).toBeCloseTo(12.5 * PRINT_FONT.header, 2);

    const name = textRuns(doc, 'Alpha Traders');
    expect(name).toHaveLength(1);
    expect(name[0].size).toBe(PRINT_FONT.body);

    // The widened money column keeps `Rs. 9,000.00` a single, unwrapped run.
    const paid = textRuns(doc, 'Rs. 9,000.00');
    expect(paid).toHaveLength(1);
    expect(paid[0].size).toBe(PRINT_FONT.body);
  });
});
