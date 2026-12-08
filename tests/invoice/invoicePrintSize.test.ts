import { describe, it, expect } from 'vitest';
import type { jsPDF } from 'jspdf';
import { buildInvoicePdf, INVOICE_FONT } from '../../src/utils/pdfDocuments';
import { formatINR } from '../../src/utils/calculations';
import type { Invoice, InvoiceItem } from '../../src/types/database';

// ---------------------------------------------------------------------------
// Invoice paper type size contract.
//
// The client rejected the first print because the type was too small (6-7pt
// body). The builder was stepped up; these tests pin the contract AND prove
// the larger type still fits a realistic 10-line invoice on ONE A4 page.
// ---------------------------------------------------------------------------

const PT_PER_MM = 72 / 25.4;

/** Font size of every text run rendering exactly `needle` (uncompressed stream).
    Walks the stream in order so each run is attributed to the Tf that precedes
    it — pairing each Tf with a far-away Tj misreports sizes. */
function textRuns(raw: string, needle: string): Array<{ x: number; y: number; size: number }> {
  const runs: Array<{ x: number; y: number; size: number }> = [];
  const re = /\/(F\d+) ([\d.]+) Tf|(-?[\d.]+) (-?[\d.]+) Td|\(([^)]*)\) Tj/g;
  let size = 0;
  let x = 0;
  let y = 0;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    if (m[2] !== undefined) {
      size = Number(m[2]);
    } else if (m[3] !== undefined) {
      x = Number(m[3]) / PT_PER_MM;
      y = Number(m[4]) / PT_PER_MM;
    } else if (m[5] === needle) {
      runs.push({ x, y, size });
    }
  }
  return runs;
}

const LINE_QTY = 120;
const LINE_PRICE = 850;
const LINE_TAXABLE = LINE_QTY * LINE_PRICE; // 1,02,000
const LINE_GST = LINE_TAXABLE * 0.05;
const LINE_TOTAL = LINE_TAXABLE + LINE_GST * 2; // 1,12,200
const ITEM_COUNT = 10;
const TAXABLE = LINE_TAXABLE * ITEM_COUNT;
const TAX = LINE_GST * ITEM_COUNT;
const GRAND = TAXABLE + TAX * 2; // 11,22,000 — a 16-character money run
const money = (n: number) => formatINR(n, false);

const PRODUCT_NAMES = [
  'Steel Rod 20mm',
  'Brass Bushing',
  'Hex Bolt M12',
  'Alloy Sheet 2mm',
  'Copper Wire 1.5mm',
  'Nylon Washer',
  'Bearing 6204',
  'Gear Coupling',
  'Rubber Gasket',
  'Polyester Dyed Fabric 44 Inch' // long name — must wrap, not push the page
];

function fixture(): { invoice: Invoice; items: InvoiceItem[] } {
  const stamp = '2026-01-15T06:00:00.000Z';
  const items: InvoiceItem[] = PRODUCT_NAMES.map((name, i) => ({
    id: `item-${i}`,
    invoice_id: 'inv-1',
    product_id: `prod-${i}`,
    product_name_snapshot: name,
    hsn_snapshot: '73181500',
    unit_id: 'uom-pcs',
    uom_snapshot: 'PCS',
    quantity: LINE_QTY,
    unit_price: LINE_PRICE,
    discount: 0,
    taxable_amount: LINE_TAXABLE,
    gst_rate: 5,
    cgst: LINE_GST,
    sgst: LINE_GST,
    igst: 0,
    extra_charges: 0,
    line_total: LINE_TOTAL,
    created_at: stamp
  }));
  const invoice: Invoice = {
    id: 'inv-1',
    invoice_number: '12',
    customer_id: 'cust-1',
    invoice_date: stamp,
    fy: '2025-26',
    billing_period_start: '2026-01-01',
    billing_period_end: '2026-01-31',
    status: 'FINALIZED',
    document_type: 'GST_INVOICE',
    subtotal: TAXABLE,
    discount: 0,
    taxable_amount: TAXABLE,
    cgst: TAX,
    sgst: TAX,
    igst: 0,
    other_charges: 0,
    grand_total: GRAND,
    customer_snapshot: {
      customer_name: 'Shree Traders',
      gujarati_name: null,
      pan: 'ABCDE1234F',
      gst_number: '24ABCDE1234F1Z5',
      email: 'buyer@example.com',
      mobile: '+91 98250 12345',
      address: '12, Ring Road',
      city: 'Surat',
      state: 'Gujarat',
      country: 'India',
      postal_code: '395002',
      state_code: '24'
    },
    business_snapshot: {
      business_name: 'Shree Nidhi Fashion',
      legal_name: 'Shree Nidhi Fashion LLP',
      gst_number: '24AAECS1234F1Z5',
      pan: 'AAECS1234F',
      address: 'Plot 45, Textile Market',
      city: 'Surat',
      state: 'Gujarat',
      country: 'India',
      postal_code: '395002',
      phone: '+91 98250 12345',
      email: 'hello@example.com',
      website: '',
      state_code: '24',
      order_number: '+91 98250 99999',
      gst_price_mode: 'exclusive'
    },
    bank_snapshot: {
      bank_name: 'HDFC Bank',
      bank_account_number: '50100234567890',
      ifsc: 'HDFC0001234',
      branch: 'Ring Road'
    },
    notes: 'Goods once sold will not be taken back.',
    created_at: stamp,
    updated_at: stamp
  };
  return { invoice, items };
}

function raw(doc: jsPDF): string {
  return Buffer.from(doc.output('arraybuffer') as ArrayBuffer)
    .toString('latin1')
    .replace(/\\([()\\])/g, '$1');
}

describe('invoice print — larger type without losing the ledger frame', () => {
  const { invoice, items } = fixture();
  const doc = buildInvoicePdf({ invoice, items, payments: [], allocations: [] });
  const stream = raw(doc);

  it('pins the raised type scale (no silent shrink back to the rejected sizes)', () => {
    expect(INVOICE_FONT.item).toBeGreaterThanOrEqual(7.5);
    expect(INVOICE_FONT.totals).toBeGreaterThanOrEqual(8);
    expect(INVOICE_FONT.billTo).toBeGreaterThanOrEqual(8);
    expect(INVOICE_FONT.amountWords).toBeGreaterThanOrEqual(8.5);
    expect(INVOICE_FONT.header).toBeGreaterThan(1.15);
  });

  it('renders the item line, totals and letterhead at the raised sizes', () => {
    const product = textRuns(stream, 'Steel Rod 20mm');
    expect(product).toHaveLength(1);
    expect(product[0].size).toBe(INVOICE_FONT.item);

    const total = textRuns(stream, 'Net Amount');
    expect(total).toHaveLength(1);
    expect(total[0].size).toBe(INVOICE_FONT.totals);

    const customer = textRuns(stream, 'Party Name: Shree Traders');
    expect(customer).toHaveLength(1);
    expect(customer[0].size).toBe(INVOICE_FONT.billTo);

    const bizName = textRuns(stream, 'SHREE NIDHI FASHION');
    expect(bizName).toHaveLength(1);
    expect(bizName[0].size).toBeCloseTo(12.5 * INVOICE_FONT.header, 2);
  });

  it('keeps money figures on one line (no wrapped amounts)', () => {
    // 16 characters ("11,22,000.00") — the widest realistic money run.
    // With no payments, grand total and outstanding carry the same figure.
    const grand = textRuns(stream, money(GRAND));
    expect(grand.length).toBeGreaterThanOrEqual(1);
    for (const run of grand) expect(run.size).toBe(INVOICE_FONT.totals);
    // The attached six-column grid carries the line total in the Amount cell.
    expect(textRuns(stream, money(LINE_TOTAL))).toHaveLength(ITEM_COUNT);
    expect(stream).toContain('Qty (Kg.)');
  });

  it('fits a 10-line invoice on a single A4 page', () => {
    expect(doc.getNumberOfPages()).toBe(1);
  });

  it('prints the attached stationery layout with the frozen customer number and Date', () => {
    const numbered = {
      ...invoice,
      customer_snapshot: { ...invoice.customer_snapshot, customer_number: 'M/3' }
    };
    const text = raw(buildInvoicePdf({ invoice: numbered, items, payments: [], allocations: [] }));
    expect(text).toContain('SHRII GANESHAY NAMAH');
    expect(text).toContain('Mfg. of : All Type Of Embroidery Fancy Kasab Jari And Polyester');
    expect(text).toContain('Party Name: Shree Traders');
    expect(text).not.toContain('A/C No:');
    expect(text).toContain('Date:');
    expect(text).toContain('Qty (Kg.)');
    expect(text).toContain('Terms & Conditions:');
    expect(text).toContain('AUTHORIZED SIGNATORY');
    // No weight mapping on these PCS lines: real quantity + unit, not a fake KG.
    expect(text).toContain('120 PCS');
  });
});
