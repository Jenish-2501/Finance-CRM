// ---------------------------------------------------------------------------
// Per-invoice challan ledger model (pure over store slices — no store import).
//
// One invoice's justification sheet: every challan movement that shaped its
// net (deliveries and accepted returns, in the movement's own unit), plus a
// per-line billing summary tying the net quantity to the invoice's money.
// Reconstructed from `invoice_allocations`, which — since period billing —
// link the invoice to BOTH delivery and return movements. Old manual-allocation
// invoices (a product on two lines, BOX + PCS) attribute each allocation to
// the line whose unit matches the movement's, falling back to the piece/KG
// line for PCS movements behind a KG quantity.
// ---------------------------------------------------------------------------
import { CustomerInventoryMovement, Invoice, InvoiceItem, InvoicePayment, Product, ProductUnit, UnitOfMeasure } from '../types/database';
import { BoxPcsDisplay, calculateInvoiceOutstanding, convertQuantity, roundCurrency, toDisplayWeight } from './calculations';
import { invoiceNetPayable } from './invoiceDiscount';

export interface PieceWeightMappingLite {
  kgUnitId: string;
  pcsUnitId: string;
  gramsPerPiece: number;
}

export interface BoxMappingLite {
  boxUnitId: string;
  pcsUnitId: string;
  pcsPerBox: number;
}

export interface InvoiceLedgerRow {
  date: string; // ISO
  challanRef: string;
  kind: 'DELIVERY' | 'RETURN';
  productId: string;
  productName: string;
  hsn: string;
  quantity: number; // movement units, positive
  unitId: string;
  unitCode: string;
  /** KG weight for piece-mapped PCS rows; null when not weight-mapped. */
  weightKg: number | null;
  /** Grams per piece from the product's piece-weight mapping, printed under
      the product name ("1 Pcs = 500 g") so the paper shows the conversion it
      used; null when the row is not piece-mapped. */
  gramsPerPiece: number | null;
  /** Box/piece split for a BOX movement of a box-packed product, so the paper
      prints "50 BOX" + "3 PCS" instead of a fractional "50.15 BOX". Display
      only. Null when the movement unit is not the product's box unit. */
  boxPcs: BoxPcsDisplay | null;
  /** True when the movement is dated before the billing period opened. */
  broughtForward: boolean;
}

export interface InvoiceLedgerLineSummary {
  productId: string;
  productName: string;
  hsn: string;
  unitCode: string;
  deliveredQty: number;
  returnedQty: number;
  netQty: number;
  rate: number;
  taxableValue: number;
  /** Net weight for KG-billed lines; null otherwise. */
  weightKg: number | null;
  /** Grams per piece when the line is KG-billed through a piece-weight
      mapping (drives the "1 Pcs = 500 g" note on the ledger PDF); null
      when the line has no mapping. */
  gramsPerPiece: number | null;
  /** Box/piece split for BOX-billed lines of a box-packed product, so the PDF
      prints "50 BOX" + "3 PCS" instead of a fractional "50.15 BOX". Display
      only — the qty fields above stay in the box unit. Null otherwise. */
  boxPcs: BoxPcsDisplay | null;
}

/** One month's unsettled balance from bills older than the ledger's invoice. */
export interface InvoiceLedgerOutstandingMonth {
  /** 'YYYY-MM' sort key. */
  key: string;
  /** '02/2026' — numeric month/year label for the PDF (no month names). */
  label: string;
  /** Bills of that month that still carry a balance. */
  invoiceCount: number;
  outstanding: number;
}

export interface InvoiceLedgerModel {
  invoiceNumber: string;
  invoiceDate: string;
  periodStart: string;
  periodEnd: string;
  customerName: string;
  rows: InvoiceLedgerRow[];
  summaries: InvoiceLedgerLineSummary[];
  totalTaxable: number;
  /** Outstanding summary (collection aid). `months` = pending months BEFORE
      this invoice's month (newest first); `currentMonth` = this month's own
      unsettled bills (this invoice included); `totalPending` = the single
      high-level number: everything still to settle, this bill included. */
  previousOutstanding: {
    months: InvoiceLedgerOutstandingMonth[];
    total: number;
    currentMonth: { label: string; invoiceCount: number; outstanding: number } | null;
    totalPending: number;
  };
}

export interface InvoiceLedgerInput {
  invoice: Invoice;
  items: InvoiceItem[];
  allocations: Array<{ id: string; customer_inventory_movement_id: string; allocated_quantity: number }>;
  movements: Record<string, CustomerInventoryMovement>;
  products: Record<string, Product>;
  uoms: Record<string, UnitOfMeasure>;
  productUnits: Record<string, ProductUnit>;
  getPieceWeightMapping: (productId: string) => PieceWeightMappingLite | null;
  /** Box packing lookup, so BOX-billed summaries can also print the
      boxes-plus-pieces split. Omit and BOX lines print their plain decimal. */
  getBoxMapping?: (productId: string) => BoxMappingLite | null;
  /** Whole-customer billing slices feeding the previous-outstanding section:
      every invoice of this customer and every payment row. Omit and the
      section is simply empty (old callers keep working). */
  customerInvoices?: Invoice[];
  customerPayments?: InvoicePayment[];
}

export function buildInvoiceLedgerModel(input: InvoiceLedgerInput): InvoiceLedgerModel {
  const { invoice, items, allocations, movements, products, uoms, productUnits, getPieceWeightMapping } = input;
  const periodStartDay = (invoice.billing_period_start || '').slice(0, 10);
  const periodEndDay = (invoice.billing_period_end || '').slice(0, 10);

  // Split bills created before allocations were linked leave the parent firm
  // with no movement rows at all. When an invoice has no stored allocations,
  // fall back to its own customer's challans inside the billed window — the
  // challans stay with the original firm, so a child firm naturally has none.
  const effectiveAllocations = allocations.length > 0
    ? allocations
    : Object.values(movements)
        .filter((m) => m.customer_id === invoice.customer_id)
        .filter((m) => m.movement_type === 'DISPATCH' || m.movement_type === 'RETURN')
        .filter((m) => {
          const day = (m.movement_date || '').slice(0, 10);
          return (!periodStartDay || day >= periodStartDay) && (!periodEndDay || day <= periodEndDay);
        })
        .map((m) => ({
          id: `fallback-${m.id}`,
          customer_inventory_movement_id: m.id,
          allocated_quantity: m.quantity
        }));

  const rows: InvoiceLedgerRow[] = [];
  for (const alloc of effectiveAllocations) {
    const mov = movements[alloc.customer_inventory_movement_id];
    if (!mov) continue;
    const prod = products[mov.product_id];
    const mapping = getPieceWeightMapping(mov.product_id);
    const isPcsBehindKg = Boolean(mapping && mov.unit_id === mapping.pcsUnitId);
    const boxMapping = input.getBoxMapping?.(mov.product_id) ?? null;
    const boxPcs: BoxPcsDisplay | null =
      boxMapping && mov.unit_id === boxMapping.boxUnitId
        ? {
            pcsPerBox: boxMapping.pcsPerBox,
            boxUnitCode: uoms[boxMapping.boxUnitId]?.code || 'BOX',
            pcsUnitCode: uoms[boxMapping.pcsUnitId]?.code || 'PCS'
          }
        : null;
    const day = mov.movement_date.slice(0, 10);
    rows.push({
      date: mov.movement_date,
      challanRef: mov.reference_id,
      kind: mov.movement_type === 'RETURN' ? 'RETURN' : 'DELIVERY',
      productId: mov.product_id,
      productName: prod?.product_name || 'Item',
      hsn: prod?.hsn_code || '',
      quantity: alloc.allocated_quantity,
      unitId: mov.unit_id,
      unitCode: uoms[mov.unit_id]?.code || 'PCS',
      weightKg: isPcsBehindKg
        ? roundCurrency((alloc.allocated_quantity * (mapping?.gramsPerPiece ?? 0)) / 1000)
        : null,
      gramsPerPiece: isPcsBehindKg ? (mapping?.gramsPerPiece ?? null) : null,
      boxPcs,
      broughtForward: Boolean(
        periodStartDay && (day < periodStartDay || day > periodEndDay)
      )
    });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.challanRef.localeCompare(b.challanRef));

  // Per-LINE summary: delivered/returned/net converted into the line's unit.
  const summaries: InvoiceLedgerLineSummary[] = items.map((line) => {
    const prod = products[line.product_id];
    const mapping = getPieceWeightMapping(line.product_id);

    // Attribute allocations to this line: unit match first; PCS movements
    // behind a KG line follow the mapping; leftovers land on a single-line
    // product (the only case the period netter produces).
    const lineAllocations = effectiveAllocations.filter((a) => {
      const mov = movements[a.customer_inventory_movement_id];
      if (!mov || mov.product_id !== line.product_id) return false;
      if (items.length === 1) return true;
      const sameProductLines = items.filter((i) => i.product_id === line.product_id);
      if (sameProductLines.length === 1) return true;
      if (mov.unit_id === line.unit_id) return true;
      return Boolean(mapping && mov.unit_id === mapping.pcsUnitId && line.unit_id === mapping.kgUnitId);
    });

    const sumKind = (kind: 'DELIVERY' | 'RETURN') => {
      const pus = Object.values(productUnits).filter((pu) => pu.product_id === line.product_id);
      return roundCurrency(
        lineAllocations
          .filter((a) => {
            const mov = movements[a.customer_inventory_movement_id];
            if (!mov) return false;
            return (mov.movement_type === 'RETURN' ? 'RETURN' : 'DELIVERY') === kind;
          })
          .reduce(
            (s, a) => {
              const mov = movements[a.customer_inventory_movement_id];
              return s + convertQuantity(a.allocated_quantity, mov.unit_id, line.unit_id, pus);
            },
            0
          )
      );
    };

    const deliveredQty = sumKind('DELIVERY');
    const returnedQty = sumKind('RETURN');
    const netQty = roundCurrency(deliveredQty - returnedQty);
    const isKgLine = Boolean(mapping && line.unit_id === mapping.kgUnitId);
    const boxMapping = input.getBoxMapping?.(line.product_id) ?? null;
    const boxPcs: BoxPcsDisplay | null =
      boxMapping && line.unit_id === boxMapping.boxUnitId
        ? {
            pcsPerBox: boxMapping.pcsPerBox,
            boxUnitCode: uoms[boxMapping.boxUnitId]?.code || 'BOX',
            pcsUnitCode: uoms[boxMapping.pcsUnitId]?.code || 'PCS'
          }
        : null;

    return {
      productId: line.product_id,
      productName: prod?.product_name || line.product_name_snapshot,
      // Pre-v24 items carry a null hsn_snapshot — fall back to the product's
      // current HSN (migration 0024 backfilled the same value).
      hsn: line.hsn_snapshot || prod?.hsn_code || '',
      unitCode: line.uom_snapshot,
      deliveredQty,
      returnedQty,
      netQty,
      rate: line.unit_price,
      taxableValue: roundCurrency(line.taxable_amount),
      weightKg: isKgLine ? netQty : null,
      gramsPerPiece: isKgLine ? (mapping?.gramsPerPiece ?? null) : null,
      boxPcs
    };
  });

  return {
    invoiceNumber: invoice.invoice_number,
    invoiceDate: invoice.invoice_date,
    periodStart: invoice.billing_period_start,
    periodEnd: invoice.billing_period_end,
    customerName: invoice.customer_snapshot.customer_name,
    rows,
    summaries,
    totalTaxable: roundCurrency(items.reduce((s, i) => s + i.taxable_amount, 0)),
    previousOutstanding: buildPreviousOutstanding(invoice, input)
  };
}

/** '2026-02' → '02/2026' (numeric month/year label for the PDF). */
export function ledgerMonthLabel(monthKey: string): string {
  const [year, month] = monthKey.split('-');
  const idx = Number(month);
  if (!Number.isFinite(idx) || idx < 1 || idx > 12) return monthKey;
  return `${String(idx).padStart(2, '0')}/${year}`;
}

/**
 * Outstanding summary for the ledger: the customer's FINALIZED, unsettled
 * bills grouped month-wise, plus this month's own row so the document closes
 * with ONE high-level number — the total still to settle till now, this bill
 * included. Same math as getInvoiceOutstanding (calculateInvoiceOutstanding).
 * The anchor is the invoice's own date — never the wall clock — so a reprint
 * of an old ledger is byte-identical forever. Months with nothing left to
 * settle are omitted; months list newest-first (the bill the collector asks
 * about first).
 */
function buildPreviousOutstanding(invoice: Invoice, input: InvoiceLedgerInput): InvoiceLedgerModel['previousOutstanding'] {
  const anchorMonth = (invoice.invoice_date || '').slice(0, 7);
  if (!anchorMonth || !input.customerInvoices || !input.customerPayments) {
    return { months: [], total: 0, currentMonth: null, totalPending: 0 };
  }
  const unsettledDue = (inv: Invoice): number =>
    calculateInvoiceOutstanding(
      invoiceNetPayable(inv),
      inv.status,
      input.customerPayments!.filter((p) => p.invoice_id === inv.id)
    ).outstanding;

  const monthTotals = new Map<string, { count: number; outstanding: number }>();
  for (const inv of input.customerInvoices) {
    if (inv.id === invoice.id || inv.customer_id !== invoice.customer_id) continue;
    if (inv.status !== 'FINALIZED') continue;
    const month = (inv.invoice_date || '').slice(0, 7);
    if (!month || month >= anchorMonth) continue;
    const outstanding = unsettledDue(inv);
    if (outstanding <= 0) continue;
    const entry = monthTotals.get(month) || { count: 0, outstanding: 0 };
    entry.count += 1;
    entry.outstanding = roundCurrency(entry.outstanding + outstanding);
    monthTotals.set(month, entry);
  }
  const months = [...monthTotals.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([key, v]) => ({ key, label: ledgerMonthLabel(key), invoiceCount: v.count, outstanding: v.outstanding }));

  // This month's own row: the bill in hand plus any sibling FINALIZED bills
  // of the same month that are still unsettled.
  let currentMonth: InvoiceLedgerModel['previousOutstanding']['currentMonth'] = null;
  if (invoice.status !== 'CANCELLED') {
    let count = 0;
    let outstanding = 0;
    const due = unsettledDue(invoice);
    if (due > 0) {
      count += 1;
      outstanding = roundCurrency(outstanding + due);
    }
    for (const inv of input.customerInvoices) {
      if (inv.id === invoice.id || inv.customer_id !== invoice.customer_id) continue;
      if (inv.status !== 'FINALIZED') continue;
      if ((inv.invoice_date || '').slice(0, 7) !== anchorMonth) continue;
      const siblingDue = unsettledDue(inv);
      if (siblingDue > 0) {
        count += 1;
        outstanding = roundCurrency(outstanding + siblingDue);
      }
    }
    if (count > 0) {
      const monthLabel = ledgerMonthLabel(anchorMonth);
      currentMonth = {
        label: count > 1 ? `${monthLabel} (This Month)` : `${monthLabel} (This Bill)`,
        invoiceCount: count,
        outstanding
      };
    }
  }

  const total = roundCurrency(months.reduce((s, m) => s + m.outstanding, 0));
  return {
    months,
    total,
    currentMonth,
    totalPending: roundCurrency(total + (currentMonth?.outstanding ?? 0))
  };
}

/** Pre-formatted weight cell: "1.00 KG" via toDisplayWeight, '-' when null. */
export function ledgerWeightCell(kg: number | null): string {
  if (kg === null || !Number.isFinite(kg)) return '-';
  const w = toDisplayWeight(kg * 1000);
  return `${w.qty} ${w.unit}`;
}
