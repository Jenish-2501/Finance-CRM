import { describe, it, expect } from 'vitest';
import { buildChallanPdf, buildChallanBookletPdf, buildChallanA4BookletPdf, type ChallanPdfInput } from '../../src/utils/pdfDocuments';
import { SEED_BUSINESS_SETTINGS } from '../../src/data/seedData';
import type { Customer, CustomerInventoryMovement } from '../../src/types/database';

// jsdom has no canvas, so gujaratiInlineImage returns null: every Gujarati
// label, the notice and both signature captions are absent from the test PDF
// (in the real app they are canvas-rasterised images). The layout must not
// depend on them, so these tests assert the Latin dynamic values — title,
// names, numbers, dates, page markers — that the booklet fills in by hand.
const cust: Customer = {
  id: 'cust-1',
  customer_name: 'Shree Nidhi Fashion',
  customer_number: 'C-1001',
  pan: 'AABCA1234C',
  gst_number: '24AABCA1234C1Z5',
  mobile: '+91 98980 11223',
  address: 'B-85, Santlal Society surat',
  city: 'Surat',
  state: 'Gujarat',
  country: 'India',
  postal_code: '395002',
  bank_details: { bank_name: 'ICICI Bank', account_number: '001234998811', ifsc: 'ICIC0000012' },
  credit_limit: 500000,
  is_active: true,
  created_at: '2026-01-10T10:00:00Z',
  updated_at: '2026-01-10T10:00:00Z',
};

const mov: CustomerInventoryMovement = {
  id: 'cim-1',
  customer_id: 'cust-1',
  product_id: 'prod-1',
  unit_id: 'uom-pcs',
  quantity: 300,
  movement_type: 'DISPATCH',
  movement_date: '2026-01-15T14:00:00Z',
  reference_type: 'DISPATCH',
  reference_id: '7',
  document_id: null,
  created_at: '2026-01-15T14:00:00Z',
  created_by: 'owner',
};

function input(partial: Partial<ChallanPdfInput> = {}): ChallanPdfInput {
  return {
    business: SEED_BUSINESS_SETTINGS,
    customer: cust,
    primaryMovement: mov,
    challanDate: '15-01-2026',
    itemRows: [
      { productName: 'CORN - Jari CORN', quantity: 2, unitCode: 'PCS', grams: 500, gramsPerPc: 500 },
      { productName: 'The king of polyster', quantity: 5, unitCode: 'PCS', grams: null, gramsPerPc: null },
    ],
    ...partial,
  };
}

function textOf(doc: ReturnType<typeof buildChallanPdf>): string {
  const buf = doc.output('arraybuffer') as ArrayBuffer;
  return Buffer.from(buf).toString('latin1')
    .replace(/\0/g, '')
    .replace(/\\([()\\])/g, '$1'); // jsPDF escapes parens/backslashes in text runs
}

describe('challan PDF — Gujarati booklet layout', () => {
  it('renders title, business name, customer info and items on one A6 page', () => {
    const doc = buildChallanPdf(input());
    expect(doc.getNumberOfPages()).toBe(1);
    const text = textOf(doc);
    for (const needle of [
      'DELIVERY CHALLAN',
      'ABC INDUSTRIES PVT LTD', // English fallback while no Gujarati name is set
      'Ph.No :', // English phone label, number in the header
      'Shree Nidhi Fashion',
      '+91 98980 11223', // customer mobile — its own line between name and address
      'Santlal', // customer address shown in the info box (not just the city)
      '15-01-2026', // dd-mm-yyyy date in the info box
      '#', 'Prod Name', 'Box', 'Pcs', 'Weight', // English column headers
      'CORN', // product names may wrap — anchor on words
      'Jari',
      'polyster',
      'Page 1 of 1',
    ]) {
      expect(text).toContain(needle);
    }
  });

  it('prints the movement clock time on the info box only when supplied', () => {
    const withTime = textOf(buildChallanPdf(input({ challanTime: '07:30 PM' })));
    expect(withTime).toContain('07:30 PM');
    // No time supplied → no stray AM/PM on the slip.
    const withoutTime = textOf(buildChallanPdf(input()));
    expect(withoutTime).not.toContain('AM');
    expect(withoutTime).not.toContain('PM');
  });

  it('prints weight in KG with a dash for plain rows', () => {
    const text = textOf(buildChallanPdf(input()));
    expect(text).toContain('0.5'); // 500 g → 0.5 KG (row cell + totals cell)
    // The ONLY "500" on the slip is the labelled per-piece conversion under
    // the product name ("1 Pcs = 500 g") — no ambiguous bare grams anywhere.
    expect(text.split('500').length - 1).toBe(1);
    expect(text).toContain('-'); // non-weight-priced rows show a dash
    expect(text).not.toContain('gram'); // no "500 gram" formatting anymore
    expect(text).not.toContain('Total Dispatched Quantity:'); // old English grid label
  });

  it('shows the per-piece weight under piece-mapped product names only', () => {
    const text = textOf(buildChallanPdf(input()));
    // Piece-mapped row: "1 Pcs = 500 g" under the name, once.
    expect(text.split('1 Pcs = 500 g').length - 1).toBe(1);
    // The plain PCS row (no mapping) keeps a single-line name.
    expect(text.split('polyster').length - 1).toBe(1);
  });

  it('keeps the quantity column bare for PCS lines', () => {
    const text = textOf(buildChallanPdf(input()));
    expect(text).not.toContain('2 PCS');
    expect(text).not.toContain('5 PCS');
  });

  it('shows non-PCS quantities bare and KG-converted weight in the last column', () => {
    const text = textOf(buildChallanPdf(input({
      itemRows: [{ productName: 'Weighted fabric', quantity: 4, unitCode: 'KG', grams: 4500 }],
    })));
    expect(text).toContain('4.5'); // 4500 g → 4.5 KG (row cell + totals cell)
    expect(text).not.toContain('4500'); // raw grams are gone
    expect(text).not.toContain('4 KG'); // Pcs column is a bare count, unit stays in the header
  });

  it('counts BOX lines in the Box column with Pcs and Weight blanked', () => {
    const text = textOf(buildChallanPdf(input({
      itemRows: [
        { productName: 'Saree carton', quantity: 3, unitCode: 'BOX', grams: null },
        { productName: 'CORN - Jari CORN', quantity: 2, unitCode: 'PCS', grams: 500 },
      ],
    })));
    expect(text).toContain('Box'); // dedicated Box column header
    expect(text).toContain('3'); // box count printed (row + totals)
    expect(text).toContain('0.5'); // the PCS line still KG-converts (0.5 KG total)
  });

  it('prints only dashes for a challan that is entirely box-dispatched', () => {
    const text = textOf(buildChallanPdf(input({
      itemRows: [{ productName: 'Saree carton', quantity: 6, unitCode: 'BOX', grams: 4500 }],
    })));
    expect(text).toContain('6'); // box count in the Box column and totals
    // Even though a piece mapping produced grams upstream, a BOX line never
    // prints weight: no raw grams reach the page and no KG total prints.
    expect(text).not.toContain('4500');
  });

  it('prints a return challan title for returns', () => {
    const text = textOf(buildChallanPdf(input({ direction: 'return' })));
    expect(text).toContain('RETURN CHALLAN');
    expect(text).not.toContain('DELIVERY CHALLAN');
  });

  it('signs every return line and the totals with a leading minus', () => {
    const text = textOf(buildChallanPdf(input({ direction: 'return' })));
    // Default rows: 2 PCS (0.5 KG) + 5 PCS. Anyone holding the paper sees at
    // a glance that these goods came BACK — every number leads with '-'.
    expect(text).toContain('-2');
    expect(text).toContain('-5');
    expect(text).toContain('-0.5');
    // The totals row carries the same sign (Σ Pcs = 7, Σ Weight = 0.5 KG).
    expect(text).toContain('-7');
  });

  it('shows the customer address in the info box, business address nowhere', () => {
    const text = textOf(buildChallanPdf(input()));
    expect(text).toContain('Santlal'); // customer street address in the info box
    expect(text).not.toContain('401-405'); // business address is not printed
    expect(text).not.toContain('ORIGINAL FOR CONSIGNEE'); // copy wording removed from the header
    expect(text).not.toContain('Contact:'); // phone prints bare in the header
    expect(text).toContain('+91 98980 11223'); // customer mobile on its own info-box line (name → mobile → address)
    expect(text).not.toContain('GSTIN'); // tax identifiers stay on the invoice
  });

  it('paginates long challans at 10 rows per page with correct markers', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({
      productName: `Item ${i + 1}`, quantity: 1, unitCode: 'PCS', grams: null,
    }));
    const doc = buildChallanPdf(input({ itemRows: rows }));
    expect(doc.getNumberOfPages()).toBe(3); // fixed 10-row body: 30 rows = 3 pages
    expect(textOf(doc)).toContain('Page 2 of');
  });

  it('prints the order number beside the phone on the header row', () => {
    const text = textOf(buildChallanPdf(input({
      business: { ...SEED_BUSINESS_SETTINGS, order_number: '+91 98250 99999' },
    })));
    // Same header row as Ph.No, separated by a pipe.
    expect(text).toContain('Order No. :');
    expect(text).toContain('+91 98250 99999');
    expect(text).toContain('Ph.No :');
  });

  it('builds an empty-items challan without throwing', () => {
    const doc = buildChallanPdf(input({ itemRows: [] }));
    expect(doc.getNumberOfPages()).toBe(1);
    expect(textOf(doc)).toContain('Page 1 of 1');
  });

  it('tolerates a Gujarati business name (canvas fallback in tests)', () => {
    // With a Gujarati name the header becomes a rasterised image in the real
    // app; jsdom has no canvas, so the English uppercase fallback stays and
    // the builder must not throw on the Gujarati string.
    const text = textOf(buildChallanPdf(input({
      business: { ...SEED_BUSINESS_SETTINGS, gujarati_name: 'શ્રી ગણેશ જરી' },
    })));
    expect(text).toContain('ABC INDUSTRIES PVT LTD');
    expect(text).toContain('DELIVERY CHALLAN');
  });
});

describe('challan A5 booklet — two copies side by side', () => {
  it('prints both copies on one A5 landscape sheet (210 × 148)', () => {
    const doc = buildChallanBookletPdf(input());
    expect(doc.getNumberOfPages()).toBe(1);
    expect(doc.internal.pageSize.getWidth()).toBeCloseTo(210, 1);
    expect(doc.internal.pageSize.getHeight()).toBeCloseTo(148, 1);
    const text = textOf(doc);
    // Every copy's content appears twice on the shared sheet: title, customer
    // name, the dd-mm-yyyy date and the item lines.
    expect(text.match(/DELIVERY CHALLAN/g)?.length).toBe(2);
    expect(text.match(/Shree Nidhi Fashion/g)?.length).toBe(2);
    expect(text.match(/15-01-2026/g)?.length).toBe(2);
    expect(text.match(/Jari/g)?.length).toBe(2);
    // Copy labels in the footers, one per half, each with its page marker.
    expect(text).toContain('CUSTOMER COPY');
    expect(text).toContain('OFFICE COPY');
    expect(text.match(/Page 1 of 1/g)?.length).toBe(2);
  });

  it('labels the halves the same way on return slips', () => {
    const text = textOf(buildChallanBookletPdf(input({ direction: 'return' })));
    expect(text.match(/RETURN CHALLAN/g)?.length).toBe(2);
    // Signed quantities print on both halves.
    expect(text.match(/-7/g)?.length).toBe(2); // totals row per copy
    expect(text).toContain('CUSTOMER COPY');
    expect(text).toContain('OFFICE COPY');
  });

  it('paginates both copies in lockstep on shared A5 pages', () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({
      productName: `Item ${i + 1}`, quantity: i + 1, unitCode: 'PCS', grams: null,
    }));
    // 11 rows → 2 A5 pages; the 11th item lands on page 2 of BOTH copies.
    const two = buildChallanBookletPdf(input({ itemRows: rows(11) }));
    expect(two.getNumberOfPages()).toBe(2);
    const twoText = textOf(two);
    expect(twoText).toContain('Page 1 of 2');
    expect(twoText).toContain('Page 2 of 2');
    expect(twoText.match(/Item 11/g)?.length).toBe(2);
    // 21 rows → 3 pages.
    const three = buildChallanBookletPdf(input({ itemRows: rows(21) }));
    expect(three.getNumberOfPages()).toBe(3);
    expect(textOf(three)).toContain('Page 3 of 3');
  });

  it('builds an empty-items booklet without throwing', () => {
    const doc = buildChallanBookletPdf(input({ itemRows: [] }));
    expect(doc.getNumberOfPages()).toBe(1);
    expect(textOf(doc)).toContain('Page 1 of 1');
  });
});

// --- geometry probe: the uncompressed stream carries `X Y Td (text) Tj` runs
// (coordinates in pt) — text extraction is position-blind, and THAT is how the
// W-shift bug slipped through: both copies' strings existed, the right one in
// the wrong place. These tests read actual positions and font sizes.
const PT_PER_MM = 72 / 25.4;
/** Position and font size of every text run that renders exactly `needle`. */
function textRuns(raw: string, needle: string): Array<{ x: number; size: number }> {
  const runs: Array<{ x: number; size: number }> = [];
  const re = /\/F\d+ ([\d.]+) Tf[\s\S]*?(-?[\d.]+) (-?[\d.]+) Td\n\(([^)]*)\) Tj/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    if (m[4] === needle) runs.push({ x: Number(m[2]) / PT_PER_MM, size: Number(m[1]) });
  }
  return runs;
}

describe('challan booklet geometry — right copy mirrors the left', () => {
  it('places every repeated text run exactly one column (105 mm) right', () => {
    const raw = Buffer.from(buildChallanBookletPdf(input()).output('arraybuffer') as ArrayBuffer).toString('latin1');
    // Left-anchored (title), centre-anchored (business name), M-anchored
    // (date) and grid texts must all repeat at +105 mm in the right copy.
    for (const needle of ['DELIVERY CHALLAN', 'ABC INDUSTRIES PVT LTD', '15-01-2026', 'Prod Name']) {
      const runs = textRuns(raw, needle);
      expect(runs.length).toBe(2);
      expect(runs[1].x - runs[0].x).toBeCloseTo(105, 1);
    }
  });

  it('keeps the right copy inside its own half, frames intact', () => {
    const raw = Buffer.from(buildChallanBookletPdf(input()).output('arraybuffer') as ArrayBuffer).toString('latin1');
    // The right half's right-aligned footer ends at its own right margin
    // (202 mm) — start-x must sit inside the right half (broken build: 62).
    const office = textRuns(raw, 'OFFICE COPY  |  Page 1 of 1');
    expect(office.length).toBe(1);
    expect(office[0].x).toBeGreaterThan(150);
    // Info box and grid frames keep their positive 89 mm width in both
    // halves (broken build: W - 2*M went negative on the right).
    const rectRe = /(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) re/g;
    let rects = 0;
    for (let m = rectRe.exec(raw); m; m = rectRe.exec(raw)) {
      expect(Number(m[3])).toBeGreaterThan(0);
      rects++;
    }
    expect(rects).toBeGreaterThan(0);
  });

  it('shrinks the Ph.No + Order No. row identically on both copies', () => {
    const raw = Buffer.from(buildChallanBookletPdf(input({
      business: { ...SEED_BUSINESS_SETTINGS, order_number: '+91 98250 99999' },
    })).output('arraybuffer') as ArrayBuffer).toString('latin1');
    const row = 'Ph.No : +91 98250 12345  |  Order No. : +91 98250 99999';
    const runs = textRuns(raw, row);
    expect(runs.length).toBe(2);
    // The fit-width budget is column-invariant, so both copies shrink to the
    // SAME size (bug: the right copy kept 8pt and its row ran over the title).
    expect(runs[1].size).toBe(runs[0].size);
    expect(runs[1].x - runs[0].x).toBeCloseTo(105, 1);
    // And the row starts clear of its copy's title (title ends ≈ M + 28).
    expect(runs[1].x).toBeGreaterThan(135);
  });
});

describe('challan A4 landscape 2×2 booklet — two copies filled', () => {
  it('prints on A4 landscape with Customer and Office copies in the top row', () => {
    const doc = buildChallanA4BookletPdf(input());
    expect(doc.internal.pageSize.getWidth()).toBeCloseTo(297, 1);
    expect(doc.internal.pageSize.getHeight()).toBeCloseTo(210, 1);
    const text = textOf(doc);
    expect(text).toContain('DELIVERY CHALLAN');
    expect(text).toContain('Shree Nidhi Fashion');
    expect(text).toContain('15-01-2026');
    expect(text).toContain('CUSTOMER COPY');
    expect(text).toContain('OFFICE COPY');
    expect(text).toContain('CORN - Jari CORN');
  });

  it('paginates extra item rows in lockstep across both copies', () => {
    const rows = Array.from({ length: 11 }, (_, i) => ({
      productName: `Item ${i + 1}`, quantity: 1, unitCode: 'PCS', grams: null, gramsPerPc: null
    }));
    const doc = buildChallanA4BookletPdf(input({ itemRows: rows }));
    expect(doc.getNumberOfPages()).toBe(2);
    expect(textOf(doc)).toContain('Item 11');
  });
});
