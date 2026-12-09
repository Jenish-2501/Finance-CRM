// ---------------------------------------------------------------------------
// GSTR-1 portal entry sheet (pure model + CSV — no store import).
//
// Turns FINALIZED invoices into the layouts the GST portal's GSTR-1 tables
// expect, so the person filing can read a row and type it straight in:
// - B2B (Table 4): ONE row per invoice per rate per HSN — GSTIN, receiver
//   name, invoice no./date/value, place of supply, HSN, rate-wise taxable
//   value. The portal computes CGST/SGST vs IGST from the place of supply
//   itself, but the computed amounts ride along as trailing columns to
//   cross-check.
// - B2C (Table 7): rate-wise summary per place of supply for the unregistered
//   parties (the portal takes no invoice detail there).
// - HSN summary (Table 12): HSN × rate × UQC totals with quantity, taxable
//   value and tax — the block the portal asks for separately.
//
// Column order of the B2B block mirrors the portal's own CSV template, with
// the HSN column inserted next to Rate.
// ---------------------------------------------------------------------------
import { Invoice, InvoiceItem } from '../types/database';
import { roundCurrency } from './calculations';
import { inRange } from './partyPayments';
import { invoiceDisplayNumber } from './invoiceNumber';
import { invoiceDiscountFactor, invoiceDiscountAmount } from './invoiceDiscount';

export interface Gstr1B2bRow {
  gstin: string;
  receiverName: string;
  invoiceNumber: string;
  /** dd-mm-yyyy — the format the portal shows and accepts. */
  invoiceDate: string;
  invoiceValue: number;
  /** '24-Gujarat' style — state code from the customer snapshot. */
  placeOfSupply: string;
  /** Product HSN captured on the invoice line. */
  hsn: string;
  rate: number;
  taxableValue: number;
  cess: number;
  cgst: number;
  sgst: number;
  igst: number;
}

export interface Gstr1B2cRow {
  placeOfSupply: string;
  rate: number;
  taxableValue: number;
  cess: number;
  cgst: number;
  sgst: number;
  igst: number;
}

/** Table 12 line: one HSN at one rate in one unit of quantity. */
export interface Gstr1HsnRow {
  hsn: string;
  /** Distinct product names filed under this HSN/rate, joined for reference. */
  description: string;
  /** 'PCS' / 'BOX' / 'KG' — the line's unit, as the portal's UQC. */
  uqc: string;
  quantity: number;
  rate: number;
  taxableValue: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
}

/** Informational pre-GST concession detail for the accountant (not a portal table). */
export interface Gstr1DiscountRow {
  invoiceNumber: string;
  invoiceDate: string;
  customerName: string;
  gstin: string;
  originalTaxable: number;
  percent: number;
  discountAmount: number;
  taxableAfter: number;
  taxAfter: number;
}

export interface Gstr1Model {
  b2b: Gstr1B2bRow[];
  b2c: Gstr1B2cRow[];
  hsn: Gstr1HsnRow[];
  discounts: Gstr1DiscountRow[];
  discountTotal: number;
  totals: { invoiceCount: number; taxable: number; cgst: number; sgst: number; igst: number };
}

const dayOf = (iso: string): string => (iso || '').slice(0, 10);

/** '2026-01-31...' → '31-01-2026' (portal display format). */
export const gstr1DateDmy = (iso: string): string => {
  const day = dayOf(iso);
  const [y, m, d] = day.split('-');
  return d && m && y ? `${d}-${m}-${y}` : day;
};

const posLabel = (inv: Invoice): string => {
  const code = (inv.customer_snapshot.state_code || '').trim();
  const name = (inv.customer_snapshot.state || '').trim();
  if (code && name) return `${code}-${name}`;
  return name || code || 'Unknown';
};

export function buildGstr1Model(input: {
  invoices: Invoice[];
  invoiceItems: Record<string, InvoiceItem>;
  from?: string;
  to?: string;
}): Gstr1Model {
  const range = { from: input.from, to: input.to };
  // CASH_MEMO rows are cash sales settled at the counter — they never carry
  // GST and are intentionally NOT part of the return (the GST tab shows
  // them as a separate info count). Rows before migration 0023 have no
  // document_type — they are GST invoices by definition.
  const included = input.invoices
    .filter((i) => i.status === 'FINALIZED' && i.document_type !== 'CASH_MEMO' && inRange(i.invoice_date, range))
    .sort((a, b) => dayOf(a.invoice_date).localeCompare(dayOf(b.invoice_date)) || a.invoice_number.localeCompare(b.invoice_number, undefined, { numeric: true }));

  const b2b: Gstr1B2bRow[] = [];
  const b2cByPosRate = new Map<string, Gstr1B2cRow>();
  const hsnByKey = new Map<string, { row: Gstr1HsnRow; names: Set<string> }>();

  for (const inv of included) {
    // v27: the invoice-level discount was taken before GST. Scale the frozen
    // line values by the same factor so the portal's taxable/tax columns match
    // the discounted invoice (and the KPI totals).
    const discountFactor = invoiceDiscountFactor(inv);
    const invItems = Object.values(input.invoiceItems).filter((it) => it.invoice_id === inv.id);
    // Rate + HSN split of this invoice's items — exactly how the portal takes
    // entry when one bill carries lines at different rates, or two HSNs that
    // happen to share a rate.
    const byRateHsn = new Map<string, {
      hsn: string; rate: number; taxable: number; cgst: number; sgst: number; igst: number;
    }>();
    for (const item of invItems) {
      const itemHsn = (item.hsn_snapshot || '').trim();
      const key = `${itemHsn}::${item.gst_rate}`;
      const bucket = byRateHsn.get(key) ?? {
        hsn: itemHsn, rate: item.gst_rate, taxable: 0, cgst: 0, sgst: 0, igst: 0
      };
      bucket.taxable = roundCurrency(bucket.taxable + item.taxable_amount * discountFactor);
      bucket.cgst = roundCurrency(bucket.cgst + item.cgst * discountFactor);
      bucket.sgst = roundCurrency(bucket.sgst + item.sgst * discountFactor);
      bucket.igst = roundCurrency(bucket.igst + item.igst * discountFactor);
      byRateHsn.set(key, bucket);

      // HSN-wise summary (Table 12): HSN × rate × UQC across B2B and B2C.
      const uqc = (item.uom_snapshot || '').trim() || 'OTH';
      const hsnKey = `${itemHsn}::${item.gst_rate}::${uqc}`;
      const hsnBucket = hsnByKey.get(hsnKey) ?? {
        row: {
          hsn: itemHsn, description: '', uqc, quantity: 0, rate: item.gst_rate,
          taxableValue: 0, igst: 0, cgst: 0, sgst: 0, cess: 0
        },
        names: new Set<string>()
      };
      hsnBucket.row.quantity = roundCurrency(hsnBucket.row.quantity + item.quantity);
      hsnBucket.row.taxableValue = roundCurrency(hsnBucket.row.taxableValue + item.taxable_amount * discountFactor);
      hsnBucket.row.cgst = roundCurrency(hsnBucket.row.cgst + item.cgst * discountFactor);
      hsnBucket.row.sgst = roundCurrency(hsnBucket.row.sgst + item.sgst * discountFactor);
      hsnBucket.row.igst = roundCurrency(hsnBucket.row.igst + item.igst * discountFactor);
      const name = (item.product_name_snapshot || '').trim();
      if (name) hsnBucket.names.add(name);
      hsnByKey.set(hsnKey, hsnBucket);
    }

    const isB2b = Boolean((inv.customer_snapshot.gst_number || '').trim());
    if (isB2b) {
      // Invoice Value repeats the bill's grand total on every line row: the
      // portal takes it once at invoice level; it rides along here as the
      // cross-check column, as it always has.
      for (const bucket of [...byRateHsn.values()].sort((x, y) => x.rate - y.rate || x.hsn.localeCompare(y.hsn))) {
        b2b.push({
          gstin: (inv.customer_snapshot.gst_number || '').trim(),
          receiverName: inv.customer_snapshot.customer_name || '',
          invoiceNumber: invoiceDisplayNumber(inv),
          invoiceDate: gstr1DateDmy(inv.invoice_date),
          invoiceValue: roundCurrency(inv.grand_total),
          placeOfSupply: posLabel(inv),
          hsn: bucket.hsn,
          rate: bucket.rate,
          taxableValue: bucket.taxable,
          cess: 0,
          cgst: bucket.cgst,
          sgst: bucket.sgst,
          igst: bucket.igst
        });
      }
    } else {
      for (const bucket of byRateHsn.values()) {
        const pos = posLabel(inv);
        const key = `${pos}::${bucket.rate}`;
        const row = b2cByPosRate.get(key) ?? {
          placeOfSupply: pos, rate: bucket.rate, taxableValue: 0, cess: 0,
          cgst: 0, sgst: 0, igst: 0
        };
        row.taxableValue = roundCurrency(row.taxableValue + bucket.taxable);
        row.cgst = roundCurrency(row.cgst + bucket.cgst);
        row.sgst = roundCurrency(row.sgst + bucket.sgst);
        row.igst = roundCurrency(row.igst + bucket.igst);
        b2cByPosRate.set(key, row);
      }
    }
  }

  const totals = {
    invoiceCount: included.length,
    taxable: roundCurrency(included.reduce((s, i) => s + i.taxable_amount, 0)),
    cgst: roundCurrency(included.reduce((s, i) => s + i.cgst, 0)),
    sgst: roundCurrency(included.reduce((s, i) => s + i.sgst, 0)),
    igst: roundCurrency(included.reduce((s, i) => s + i.igst, 0))
  };

  const b2c = [...b2cByPosRate.values()].sort(
    (a, b) => a.placeOfSupply.localeCompare(b.placeOfSupply) || a.rate - b.rate
  );

  const hsn: Gstr1HsnRow[] = [...hsnByKey.values()]
    .map(({ row, names }) => ({ ...row, description: [...names].sort().join(', ') }))
    .sort(
      (a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate || a.uqc.localeCompare(b.uqc)
    );

  const discounts: Gstr1DiscountRow[] = included
    .filter((i) => i.discount_basis === 'TAXABLE' && invoiceDiscountAmount(i) > 0)
    .sort((a, b) => dayOf(a.invoice_date).localeCompare(dayOf(b.invoice_date)))
    .map((i) => {
      const concession = invoiceDiscountAmount(i);
      return {
        invoiceNumber: invoiceDisplayNumber(i),
        invoiceDate: gstr1DateDmy(i.invoice_date),
        customerName: i.customer_snapshot.customer_name || '',
        gstin: (i.customer_snapshot.gst_number || '').trim(),
        originalTaxable: roundCurrency(i.taxable_amount + concession),
        percent: i.discount_percent ?? 0,
        discountAmount: concession,
        taxableAfter: roundCurrency(i.taxable_amount),
        taxAfter: roundCurrency(i.cgst + i.sgst + i.igst)
      };
    });
  const discountTotal = roundCurrency(discounts.reduce((s, d) => s + d.discountAmount, 0));

  return { b2b, b2c, hsn, discounts, discountTotal, totals };
}

// --- CSV --------------------------------------------------------------------

const csvField = (v: unknown): string => `"${String(v ?? '').replace(/"/g, '""')}"`;
const csvLine = (fields: unknown[]): string => fields.map(csvField).join(',');
const money = (n: number): string => n.toFixed(2);

const B2B_HEADER = csvLine([
  'GSTIN/UIN of Recipient', 'Receiver Name', 'Invoice Number', 'Invoice Date', 'Invoice Value',
  'Place of Supply', 'Reverse Charge', 'Applicable % of Tax Rate', 'Invoice Type', 'HSN', 'Rate',
  'Taxable Value', 'Cess Amount', 'Cgst Amount', 'Sgst Amount', 'Igst Amount'
]);
const B2C_HEADER = csvLine(['Place of Supply', 'Rate', 'Taxable Value', 'Cess Amount', 'Cgst', 'Sgst', 'Igst']);
const HSN_HEADER = csvLine([
  'HSN', 'Description', 'UQC', 'Total Quantity', 'Rate', 'Taxable Value',
  'Integrated Tax', 'Central Tax', 'State/UT Tax', 'Cess Amount'
]);

export function buildGstr1Csv(
  model: Gstr1Model,
  opts: {
    businessName: string;
    gstin: string;
    periodLabel: string;
    from?: string;
    to?: string;
    /** Cash sales settled at the counter (excluded from every GSTR-1 table
        above). Printed as an informational footer so the accountant sees the
        money that exists outside the return instead of a silent gap. */
    cashMemos?: { count: number; total: number };
  }
): { filename: string; content: string } {
  const lines: string[] = [];
  lines.push(csvField(`GSTR-1 PORTAL ENTRY SHEET - Period: ${opts.periodLabel}`));
  lines.push(csvField(`Business: ${opts.businessName} | GSTIN: ${opts.gstin}`));
  lines.push('');

  lines.push(csvField('B2B INVOICES (Table 4 - one row per invoice, rate and HSN)'));
  lines.push(B2B_HEADER);
  for (const r of model.b2b) {
    lines.push(csvLine([
      r.gstin,
      r.receiverName,
      r.invoiceNumber,
      r.invoiceDate,
      money(r.invoiceValue),
      r.placeOfSupply,
      'N', // reverse charge — not applicable to this billing flow
      '',  // applicable % of tax rate — only for special rates, portal default blank
      'Regular',
      r.hsn,
      String(r.rate),
      money(r.taxableValue),
      money(r.cess),
      money(r.cgst),
      money(r.sgst),
      money(r.igst)
    ]));
  }
  lines.push('');

  lines.push(csvField('B2C RATE-WISE SUMMARY (Table 7 - unregistered parties)'));
  lines.push(B2C_HEADER);
  for (const r of model.b2c) {
    lines.push(csvLine([
      r.placeOfSupply,
      String(r.rate),
      money(r.taxableValue),
      money(r.cess),
      money(r.cgst),
      money(r.sgst),
      money(r.igst)
    ]));
  }
  lines.push('');

  // Table 12: the HSN-wise summary block (covers B2B and B2C invoices alike).
  lines.push(csvField('HSN-WISE SUMMARY (Table 12 - HSN, rate and unit)'));
  lines.push(HSN_HEADER);
  for (const r of model.hsn) {
    lines.push(csvLine([
      r.hsn,
      r.description,
      r.uqc,
      String(r.quantity),
      String(r.rate),
      money(r.taxableValue),
      money(r.igst),
      money(r.cgst),
      money(r.sgst),
      money(r.cess)
    ]));
  }

  // Informational block for the CA: concessions are before GST and are not a
  // GSTR-1 table, but the accountant needs the figures behind the net values.
  if (model.discounts.length > 0) {
    lines.push('');
    lines.push(
      csvField(
        `DISCOUNT DETAILS - NOT A GSTR-1 TABLE (pre-GST concessions, Rs. ${money(model.discountTotal)} total)`
      )
    );
    lines.push(
      csvLine([
        'Invoice Number', 'Invoice Date', 'Party', 'GSTIN', 'Original Taxable', 'Discount %',
        'Discount Amount', 'Taxable After Discount', 'GST After Discount'
      ])
    );
    for (const d of model.discounts) {
      lines.push(csvLine([
        d.invoiceNumber, d.invoiceDate, d.customerName, d.gstin,
        money(d.originalTaxable), String(d.percent), money(d.discountAmount),
        money(d.taxableAfter), money(d.taxAfter)
      ]));
    }
  }

  // Informational footer: cash sales exist OUTSIDE the return on purpose.
  if (opts.cashMemos && opts.cashMemos.count > 0) {
    lines.push('');
    lines.push(
      csvField(
        `CASH MEMOS - NOT PART OF GSTR-1 (${opts.cashMemos.count} cash sale(s), ` +
          `Rs. ${money(opts.cashMemos.total)} collected in cash; no GST charged)`
      )
    );
  }

  const span = opts.from || opts.to
    ? `${opts.from || 'start'}-to-${opts.to || 'end'}`
    : 'All-Time';
  return { filename: `GSTR1-Entry-${span}.csv`, content: lines.join('\r\n') };
}
