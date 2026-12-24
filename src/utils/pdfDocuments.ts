import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  BusinessSettings,
  Customer,
  CustomerInventoryMovement,
  Invoice,
  InvoiceItem,
  InvoicePayment
} from '../types/database';
import { formatINR, formatBoxPcsQty, numberToWordsINR, roundCurrency, BoxPcsDisplay, boxPcsQuantityLines, formatDateDMY } from './calculations';
import { InvoiceLedgerModel, ledgerWeightCell } from './invoiceLedger';
import { invoiceDisplayNumber } from './invoiceNumber';
import { invoiceDiscountAmount, invoiceNetPayable, invoiceRoundOff, invoiceOriginalAmount } from './invoiceDiscount';

// ---------------------------------------------------------------------------
// Ledger Counter PDF theme (mirrors DESIGN.md: ink-on-paper, mono figures)
// NOTE: jsPDF built-in fonts are WinAnsi only, so every string here must be
// ASCII: "Rs. " replaces the rupee sign, "-" replaces dashes/bullets.
// ---------------------------------------------------------------------------
const INK: [number, number, number] = [23, 23, 23];
const MUTED: [number, number, number] = [115, 115, 115];
const FAINT: [number, number, number] = [165, 165, 165];
const LINE: [number, number, number] = [229, 229, 229];
const WASH: [number, number, number] = [245, 245, 245];
const SANS = 'helvetica';
const MONO = 'courier';
const MARGIN = 14;
const PAGE_W = 210;

const rs = (n: number) => formatINR(n).replace(/₹/g, 'Rs. ');
// Money on the Indian invoice/ledger paper is understood to be rupees — print
// the grouped number only, with no Rs. prefix in amount/rate columns.
const num = (n: number) => formatINR(n, false);
// Piece-mapped rows carry their conversion on the paper itself: the product
// name gets a second line "1 Pcs = 500 g", so the Qty and Weight columns read
// as one statement — "100 pieces of 500 g = 50 KG" — without anyone needing
// the product master. Shared by the tax invoice lines and the challan ledger.
const withPcsNote = (name: string, gpp: number | null | undefined) =>
  gpp !== null && gpp !== undefined ? `${name}\n1 Pcs = ${gpp} g` : name;
const str = (v: unknown, fallback = 'N/A') => {
  const s = String(v ?? '').trim();
  return s ? s : fallback;
};
const fmtDate = (iso?: string) => formatDateDMY(iso || '') || 'N/A';

/** Address without a duplicated trailing city ("Ring Road surat" + "Surat"). Exported for screen parity. */
export function formatAddress(address?: string, city?: string, state?: string, postal?: string): string {
  let addr = str(address, '');
  const c = str(city, '');
  if (c && addr.toLowerCase().endsWith(c.toLowerCase())) {
    addr = addr.slice(0, addr.length - c.length).trim().replace(/[,|-]\s*$/, '');
  }
  const cityState = [c, str(state, '')].filter(Boolean).join(', ');
  const tail = [cityState, str(postal, '')].filter(Boolean).join(' - ');
  return [addr, tail].filter(Boolean).join(', ');
}

function stampFooter(
  doc: jsPDF,
  left: string,
  right: string,
  page: { h: number; margin: number; width: number } = { h: 290, margin: MARGIN, width: PAGE_W },
  extraLines: string[] = []
) {
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont(SANS, 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(...MUTED);
    extraLines.forEach((line, idx) => {
      doc.text(line.substring(0, 95), page.margin, page.h - (extraLines.length - idx) * 3.5);
    });
    doc.setFontSize(7.5);
    doc.setTextColor(...FAINT);
    doc.text(left, page.margin, page.h);
    const rightText = right ? `${right}  |  Page ${i} of ${pages}` : `Page ${i} of ${pages}`;
    doc.text(rightText, page.width - page.margin, page.h, { align: 'right' });
  }
}

function sectionLabel(doc: jsPDF, text: string, y: number, margin: number = MARGIN, fontSize: number = 8) {
  doc.setFont(MONO, 'bold');
  doc.setFontSize(fontSize);
  doc.setTextColor(...MUTED);
  doc.text(text.toUpperCase(), margin, y);
  return y + 5;
}

/**
 * Ledger customer header line. The Gujarati nickname REPLACES the English
 * name inline (same line, same size); without one it is byte-identical to
 * sectionLabel(`Customer: …`).
 */
function sectionCustomerLine(
  doc: jsPDF,
  y: number,
  name: string,
  meta: string,
  guImg: GujaratiInlineImage | null,
  fontSize: number = 8
): number {
  doc.setFont(MONO, 'bold');
  doc.setFontSize(fontSize);
  doc.setTextColor(...MUTED);
  if (!guImg) {
    doc.text(`Customer: ${str(name).substring(0, 50)}  |  ${str(meta).substring(0, 60)}`.toUpperCase(), MARGIN, y);
    return y + 5;
  }
  const label = 'CUSTOMER: ';
  doc.text(label, MARGIN, y);
  let cx = MARGIN + doc.getTextWidth(label);
  const lineH = pdfLineHeight(fontSize);
  const lineTop = y - ((fontSize * 25.4) / 72);
  doc.addImage(guImg.dataUrl, 'PNG', cx, lineTop + (lineH - guImg.h) / 2, guImg.w, guImg.h);
  cx += guImg.w + 2;
  doc.text(`  |  ${str(meta).substring(0, 60)}`.toUpperCase(), cx, y);
  return y + 5;
}

// Bottom edge of the most recently drawn autoTable.
function tableEndY(doc: jsPDF): number {
  return (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
}

/**
 * Brand watermark: the business logo, large and centred on every page at very
 * low opacity. Runs LAST on the finished document; at 5% opacity the text
 * printed underneath stays fully readable. A corrupt/oversized logo can never
 * break the document: every failure is swallowed.
 */
export function drawWatermark(
  doc: jsPDF,
  logoDataUrl: string | null | undefined,
  pageW: number,
  pageH: number,
  /** x-offset of the copy's column on a shared sheet (A5 two-up booklet
      passes 105 for the right copy so each column centres its own mark). */
  x0 = 0
): void {
  if (!logoDataUrl || typeof logoDataUrl !== 'string') return;
  const format = logoDataUrl.startsWith('data:image/jpeg') ? 'JPEG' : 'PNG';
  try {
    const props = doc.getImageProperties(logoDataUrl);
    if (!props || !props.width || !props.height) return;
    // Large but bounded: 62% of page width, and never taller than 40% of the
    // page — aspect ratio always preserved.
    let w = pageW * 0.62;
    let h = (w * props.height) / props.width;
    const maxH = pageH * 0.4;
    if (h > maxH) {
      h = maxH;
      w = (h * props.width) / props.height;
    }
    const pages = doc.getNumberOfPages();
    const GState = (doc as unknown as { GState: new (opts: { opacity: number }) => object }).GState;
    for (let i = 1; i <= pages; i++) {
      doc.setPage(i);
      doc.saveGraphicsState();
      doc.setGState(new GState({ opacity: 0.05 }));
      doc.addImage(logoDataUrl, format, x0 + (pageW - w) / 2, (pageH - h) / 2, w, h);
      doc.restoreGraphicsState();
    }
  } catch {
    // A bad logo must never break a legal document.
  }
}

export interface GujaratiInlineImage {
  dataUrl: string;
  w: number;
  h: number;
}

/**
 * Gujarati customer name for downloaded PDFs, sized to REPLACE the English
 * name inline (same place, same visual size — never an extra line).
 * jsPDF's built-in fonts are WinAnsi-only, so the name is shaped by the
 * browser engine (correct conjuncts/matras via the bundled Noto Sans
 * Gujarati, or the OS fallback) onto an offscreen canvas, tightly trimmed
 * to its ink bounding box, and scaled so its height equals the surrounding
 * Latin cap height (fontSizePt). Returns null when empty/unavailable, in
 * which case callers fall back to the English name.
 */
export function gujaratiInlineImage(
  text: string | null | undefined,
  fontSizePt: number,
  maxWMm = 100
): GujaratiInlineImage | null {
  try {
    const t = (text ?? '').trim();
    if (!t || !(fontSizePt > 0)) return null;
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    const probe = canvas.getContext('2d');
    if (!probe) return null;
    // Large render for a clean trim + crisp print.
    const fontPx = 120;
    const font = `${fontPx}px "Noto Sans Gujarati", sans-serif`;
    probe.font = font;
    const textW = probe.measureText(t).width;
    if (!textW || !Number.isFinite(textW)) return null;
    const pad = 20;
    canvas.width = Math.ceil(textW + pad * 2);
    canvas.height = Math.ceil(fontPx * 1.8);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.font = font;
    ctx.fillStyle = '#171717';
    ctx.textBaseline = 'middle';
    ctx.fillText(t, pad, canvas.height / 2);
    // Tight trim to the ink bounding box (no floating whitespace, so the
    // image sits exactly on the replaced text line).
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let minX = canvas.width;
    let maxX = -1;
    let minY = canvas.height;
    let maxY = -1;
    for (let yy = 0; yy < canvas.height; yy++) {
      for (let xx = 0; xx < canvas.width; xx++) {
        if (pixels[(yy * canvas.width + xx) * 4 + 3] > 8) {
          if (xx < minX) minX = xx;
          if (xx > maxX) maxX = xx;
          if (yy < minY) minY = yy;
          if (yy > maxY) maxY = yy;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    const trim = document.createElement('canvas');
    trim.width = maxX - minX + 1;
    trim.height = maxY - minY + 1;
    const tctx = trim.getContext('2d');
    if (!tctx) return null;
    tctx.drawImage(canvas, minX, minY, trim.width, trim.height, 0, 0, trim.width, trim.height);
    let h = (fontSizePt * 25.4) / 72;
    let w = (h * trim.width) / trim.height;
    if (w > maxWMm) {
      h = (h * maxWMm) / w;
      w = maxWMm;
    }
    return { dataUrl: trim.toDataURL('image/png'), w, h };
  } catch {
    return null;
  }
}

export interface GujaratiLineImagePx {
  dataUrl: string;
  wPx: number;
  hPx: number;
  /** Distance from the trimmed ink's TOP edge down to the text baseline (px). */
  baselinePx: number;
}

/**
 * Rasterise one Gujarati line at a FIXED pixel font size and return its
 * trimmed ink image with PIXEL dimensions plus the baseline offset. Unlike
 * gujaratiInlineImage — which normalises every line's ink height to the em
 * and therefore shrinks lines carrying tall matras — this lets a caller
 * scale a whole multi-line block by ONE common mm-per-px factor, so every
 * line's glyphs come out the same size and baselines stay aligned.
 * Returns null in jsdom (no canvas) — callers must lay out for that.
 */
export function gujaratiLineImagePx(text: string, fontPx: number): GujaratiLineImagePx | null {
  try {
    const t = (text ?? '').trim();
    if (!t || !(fontPx > 0)) return null;
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    const probe = canvas.getContext('2d');
    if (!probe) return null;
    const font = `${fontPx}px "Noto Sans Gujarati", sans-serif`;
    probe.font = font;
    const textW = probe.measureText(t).width;
    if (!textW || !Number.isFinite(textW)) return null;
    const pad = 20;
    // Headroom above the baseline for tall matras/conjuncts, room below for
    // descenders — the ink is trimmed afterwards anyway.
    const baselineY = Math.ceil(fontPx * 1.35) + pad;
    canvas.width = Math.ceil(textW + pad * 2);
    canvas.height = baselineY + Math.ceil(fontPx * 0.6) + pad;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.font = font;
    ctx.fillStyle = '#171717';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(t, pad, baselineY);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let minX = canvas.width;
    let maxX = -1;
    let minY = canvas.height;
    let maxY = -1;
    for (let yy = 0; yy < canvas.height; yy++) {
      for (let xx = 0; xx < canvas.width; xx++) {
        if (pixels[(yy * canvas.width + xx) * 4 + 3] > 8) {
          if (xx < minX) minX = xx;
          if (xx > maxX) maxX = xx;
          if (yy < minY) minY = yy;
          if (yy > maxY) maxY = yy;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    const trim = document.createElement('canvas');
    trim.width = maxX - minX + 1;
    trim.height = maxY - minY + 1;
    const tctx = trim.getContext('2d');
    if (!tctx) return null;
    tctx.drawImage(canvas, minX, minY, trim.width, trim.height, 0, 0, trim.width, trim.height);
    return {
      dataUrl: trim.toDataURL('image/png'),
      wPx: trim.width,
      hPx: trim.height,
      baselinePx: baselineY - minY,
    };
  } catch {
    return null;
  }
}

/** Placeholder first line that reserves exactly one text line inside an
    autoTable cell (proven equal height to a real line). The Gujarati image
    is drawn over it via didDrawCell, so the name sits precisely where the
    English name would have been. */
export const GU_NAME_PLACEHOLDER = ' ';

/** Text line height (mm) autotable uses for a font size (factor 1.15). */
export function pdfLineHeight(fontSizePt: number): number {
  return ((fontSizePt * 25.4) / 72) * 1.15;
}

function businessHeader(
  doc: jsPDF,
  opts: {
    name: string;
    sub: string;
    address: string;
    metaLines: string[];
    stamp: string;
    stampSub?: string;
    metaRight: Array<[string, string]>;
  },
  page: { width: number; margin: number; compact?: boolean; top?: number; fontScale?: number } = { width: PAGE_W, margin: MARGIN }
): number {
  const w = page.width;
  const m = page.margin;
  const compact = page.compact === true;
  // Opt-in type scale: the invoice/ledger raise their header type for
  // readability while the challan booklet keeps its page-fit metrics.
  const scale = page.fontScale !== undefined && page.fontScale > 0 ? page.fontScale : 1;
  const sz = (pt: number) => pt * scale;
  const sp = (mm: number) => mm * scale;
  let y = page.top ?? 16;
  doc.setFont(SANS, 'bold');
  doc.setFontSize(sz(compact ? 12.5 : 16));
  doc.setTextColor(...INK);
  doc.text(opts.name.toUpperCase().substring(0, 42), m, y);
  y += sp(compact ? 4.5 : 5.5);
  doc.setFont(SANS, 'normal');
  doc.setFontSize(sz(compact ? 8 : 8.5));
  doc.setTextColor(...MUTED);
  if (opts.sub) {
    doc.text(opts.sub.substring(0, 80), m, y);
    y += sp(4.5);
  }
  doc.text(opts.address.substring(0, 95), m, y);
  y += sp(4.5);
  doc.setFont(MONO, 'normal');
  doc.setFontSize(sz(compact ? 7.5 : 8));
  doc.setTextColor(...INK);
  for (const line of opts.metaLines) {
    doc.text(line.substring(0, 95), m, y);
    y += sp(4);
  }

  // Right stamp block: label optically centered both ways via middle baseline.
  const stampW = sp(compact ? 40 : 52);
  const stampH = sp(compact ? 7.5 : 9);
  const stampTop = 14;
  doc.setFillColor(...INK);
  doc.roundedRect(w - m - stampW, stampTop, stampW, stampH, 1.5, 1.5, 'F');
  doc.setFont(MONO, 'bold');
  doc.setFontSize(sz(compact ? 8 : 9));
  doc.setTextColor(255, 255, 255);
  doc.text(opts.stamp, w - m - stampW / 2, stampTop + stampH / 2, { align: 'center', baseline: 'middle' });
  // Meta block hugs the stamp: no dead gap, even rhythm between rows.
  let ry = stampTop + stampH + sp(compact ? 2.5 : 5.5);
  if (opts.stampSub) {
    doc.setFont(MONO, 'bold');
    doc.setFontSize(sz(7.5));
    doc.setTextColor(...MUTED);
    doc.text(opts.stampSub, w - m, ry, { align: 'right' });
    ry += sp(4.5);
  }
  doc.setFont(MONO, 'normal');
  doc.setFontSize(sz(compact ? 7.5 : 8));
  // Compact mode: each label hugs its own value (measured per row) instead of
  // labels pinned 62mm away — tight pairs, right edges aligned, never clipped.
  for (const [label, value] of opts.metaRight) {
    const vText = value.substring(0, 34);
    doc.setFont(MONO, 'bold');
    const vW = compact ? doc.getTextWidth(vText) : 0;
    doc.setTextColor(...MUTED);
    doc.setFont(MONO, 'normal');
    doc.text(label, compact ? w - m - vW - 2 : w - m - 62, ry, { align: 'right' });
    doc.setTextColor(...INK);
    doc.setFont(MONO, 'bold');
    doc.text(vText, w - m, ry, { align: 'right' });
    doc.setFont(MONO, 'normal');
    ry += sp(compact ? 3.4 : 4.2);
  }

  y = Math.max(y, ry) + sp(3);
  doc.setDrawColor(...INK);
  doc.setLineWidth(0.7);
  doc.line(m, y, w - m, y);
  return y + sp(6);
}

function totalsBlock(
  doc: jsPDF,
  y: number,
  rows: Array<[string, string, boolean?]>,
  grandLabel: string,
  grandValue: string
): number {
  const xLabel = 118;
  const xValue = PAGE_W - MARGIN;
  doc.setFont(SANS, 'normal');
  doc.setFontSize(8.5);
  for (const [label, value, strong] of rows) {
    doc.setTextColor(...MUTED);
    doc.text(label, xLabel, y);
    doc.setFont(MONO, strong ? 'bold' : 'normal');
    doc.setTextColor(...INK);
    doc.text(value, xValue, y, { align: 'right' });
    doc.setFont(SANS, 'normal');
    y += 5;
  }
  doc.setDrawColor(...INK);
  doc.setLineWidth(0.5);
  doc.line(xLabel, y - 1.5, xValue, y - 1.5);
  doc.line(xLabel, y + 5.5, xValue, y + 5.5);
  doc.setFont(SANS, 'bold');
  doc.setFontSize(10);
  doc.setTextColor(...INK);
  doc.text(grandLabel, xLabel, y + 3.5);
  doc.setFont(MONO, 'bold');
  doc.text(grandValue, xValue, y + 3.5, { align: 'right' });
  return y + 10;
}

// ---------------------------------------------------------------------------
// TAX INVOICE
// ---------------------------------------------------------------------------

/**
 * A4 invoice paper type sizes (pt). Client feedback: the printed invoice read
 * too small, so the whole paper was stepped up from the old 6-7.5pt body. The
 * header scale also applies to the challan ledger so the merged ledger+invoice
 * print carries one consistent letterhead. The challan booklet has its own
 * tighter page-fit metrics and is intentionally not scaled here.
 */
export const INVOICE_FONT = {
  /** Multiplier on the shared A4 letterhead (name/address/meta/stamp). */
  header: 1.18,
  billTo: 8,
  billToHead: 7.5,
  item: 7.5,
  itemHead: 8,
  totals: 8,
  amountWords: 8.5,
  note: 8.5,
  bank: 8,
  bankHead: 8,
  payments: 8,
  footer: 9,
  footerSub: 8.5
} as const;

/**
 * Enlarged type for the remaining customer-facing A4 prints — the challan
 * ledger, movement ledger and party payment report. The invoice keeps its own
 * INVOICE_FONT (same header scale); the delivery challan booklet is a fixed A5
 * layout with its own page-fit metrics and is deliberately left untouched.
 */
export const PRINT_FONT = {
  /** Multiplier on the shared A4 letterhead — matches INVOICE_FONT.header. */
  header: 1.18,
  body: 8.5,
  label: 8.5,
  meta: 8.5,
  note: 8.5
} as const;

export interface InvoicePdfInput {
  invoice: Invoice;
  /** Invoice lines; `gramsPerPiece` (attached by buildInvoiceModeDoc when the
      line is billed in a piece-mapped product's PCS or KG unit) prints the
      "1 Pcs = N g" conversion as a second line under the product name.
      `boxPcs` (attached when the line is billed in a box-packed product's BOX
      unit) prints the quantity as "50 BOX" + "3 PCS" instead of 50.15 BOX. */
  items: Array<InvoiceItem & { gramsPerPiece?: number; boxPcs?: BoxPcsDisplay }>;
  payments: InvoicePayment[];
  /** Accepted for caller convenience (and older callers) — no longer rendered:
      the invoice paper dropped the allocation-audit annex; the challan ledger
      is the audit surface. */
  allocations: Array<{ id: string; customer_inventory_movement_id: string; allocated_quantity: number }>;
  /** Existing A4 document to draw INTO (combined ledger + invoice print).
      When set, the builder adds a fresh page instead of a blank document and
      leaves footer/watermark stamping to the caller. */
  reuseDoc?: jsPDF;
  /** Skip the footer stamp + watermark (the combined wrapper stamps once). */
  skipFooterStamp?: boolean;
  /** Current business logo data URL (PNG/JPEG). Drawn as a centred watermark
      on every page when present; snapshots stay frozen otherwise. */
  logoDataUrl?: string;
  /** Live Gujarati nickname fallback for invoices billed before it was
      snapshotted; the frozen snapshot wins when present. */
  customerGujaratiName?: string;
  /** Live order-number (second phone) fallback for invoices billed before
      business_snapshot carried it; the frozen snapshot wins when present. */
  businessOrderNumber?: string;
}

export function buildInvoicePdf(input: InvoicePdfInput): jsPDF {
  const { invoice, items, payments } = input;
  const doc = input.reuseDoc ?? new jsPDF({ unit: 'mm', format: 'a4' });
  if (input.reuseDoc) doc.addPage();
  const biz = invoice.business_snapshot;
  const cust = invoice.customer_snapshot;
  // CASH_MEMO: cash sale — same paper, different stamp, and no GST anything:
  // no tax column, no tax rows, no GSTIN/PAN lines, no place of supply, no
  // bank block (the store billed it at rate 0; payment comes via the
  // Payments tab, like any invoice).
  const isCash = invoice.document_type === 'CASH_MEMO';
  const bank = invoice.bank_snapshot;
  const activePayments = payments.filter((p) => p.status === 'ACTIVE');
  const activePaid = activePayments.reduce((sum, p) => sum + p.amount, 0);

  // Attached letterhead: subject line, devotional heading, large BUSINESS NAME
  // from the frozen snapshot, static "Mfg. of" line and address, phone on the
  // right, and a TAX INVOICE / CASH MEMO stamp.
  const title = str(biz.business_name || biz.legal_name, 'Business');
  const jurisdiction = str(biz.city || biz.state, 'Surat');
  const invoiceDateText = (iso?: string) => formatDateDMY(iso || '') || 'N/A';
  doc.setTextColor(...MUTED);
  doc.setFont(SANS, 'normal');
  doc.setFontSize(INVOICE_FONT.billTo);
  doc.text(`Subject to ${jurisdiction} Jurisdiction`, MARGIN, 13);
  const orderNo = str(biz.order_number, '') || str(input.businessOrderNumber, '');
  doc.text(
    `Ph.No: ${str(biz.phone, '-')}${orderNo ? ` | Order No: ${orderNo}` : ''}`,
    PAGE_W - MARGIN,
    13,
    { align: 'right' }
  );
  doc.setTextColor(...INK);
  doc.setFontSize(8);
  doc.text('SHRII GANESHAY NAMAH', PAGE_W / 2, 19, { align: 'center' });
  doc.setFont(SANS, 'bold');
  doc.setFontSize(12.5 * INVOICE_FONT.header);
  doc.text(title.toUpperCase(), PAGE_W / 2, 28, { align: 'center' });
  doc.setFont(SANS, 'normal');
  doc.setFontSize(INVOICE_FONT.billTo);
  doc.text('Mfg. of : All Type Of Embroidery Fancy Kasab Jari And Polyester', PAGE_W / 2, 35, { align: 'center' });
  doc.text(
    `${str(biz.address, '')}, ${str(biz.city, '')}, ${str(biz.state, '')} - ${str(biz.postal_code, '')}`,
    PAGE_W / 2,
    41,
    { align: 'center' }
  );
  doc.setFont(SANS, 'bold');
  doc.setFontSize(10);
  doc.text(isCash ? 'CASH MEMO' : 'TAX INVOICE', PAGE_W - MARGIN, 48, { align: 'right' });
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.3);
  doc.line(MARGIN, 50, PAGE_W - MARGIN, 50);

  // Party block on the left (customer number acts as the "M/3," prefix) and
  // the number/date box on the right.
  const custAddress = doc.splitTextToSize(
    `Address: ${str(cust.address, '')} ${str(cust.city, '')}, ${str(cust.state, '')} - ${str(cust.postal_code, '')}`,
    92
  ) as string[];
  const custLines = [
    `Party Name: ${str(cust.customer_name)}`,
    `Mobile: ${str(cust.mobile, '-')}`,
    ...custAddress
  ];
  if (!isCash) custLines.push(`GST No: ${str(cust.gst_number, 'N/A / Unregistered')}`);
  doc.setFont(SANS, 'normal');
  doc.setFontSize(INVOICE_FONT.billTo);
  doc.setTextColor(...INK);
  custLines.forEach((line, i) => doc.text(line, MARGIN, 56 + i * 5));
  doc.setDrawColor(...LINE);
  doc.rect(112, 51, PAGE_W - MARGIN - 112, 15);
  doc.text(`${isCash ? 'Memo No:' : 'Invoice No:'} ${invoiceDisplayNumber(invoice)}`, 115, 56);
  doc.text(`Date: ${invoiceDateText(invoice.invoice_date)}`, 115, 62);
  let y = Math.max(74, 58 + custLines.length * 5);

  // Item grid in the attached six-column form: No / Product Name / HSN Code /
  // Qty (Kg.) / Rate / Amount. A line's quantity is converted to KG when the
  // product has a weight mapping (or is already KG/GRAM); otherwise the real
  // quantity and unit are printed so nothing is misrepresented.
  // A line's quantity prints in its own unit, with a second KG column for
  // weight-billed products (derived from the piece-weight mapping).
  // A weight-billed line stores KG; show the piece count in Qty and the
  // converted weight in Qty (Kg.) so both are visible at a glance.
  const qtyCell = (it: InvoiceItem & { gramsPerPiece?: number; boxPcs?: BoxPcsDisplay }) => {
    const uom = str(it.uom_snapshot, 'PCS').trim().toUpperCase();
    if (uom === 'KG' && it.gramsPerPiece) {
      return `${roundCurrency((it.quantity * 1000) / it.gramsPerPiece)} PCS`;
    }
    return formatBoxPcsQty(it.quantity, str(it.uom_snapshot, 'PCS'), it.boxPcs);
  };
  const kgCell = (it: InvoiceItem & { gramsPerPiece?: number; boxPcs?: BoxPcsDisplay }) => {
    const uom = str(it.uom_snapshot, 'PCS').trim().toUpperCase();
    if (uom === 'KG') return `${roundCurrency(it.quantity)} KG`;
    if (uom === 'GRAM') return `${roundCurrency(it.quantity / 1000)} KG`;
    if (it.gramsPerPiece && (uom === 'PCS' || uom === 'KG')) {
      return `${roundCurrency((it.quantity * it.gramsPerPiece) / 1000)} KG`;
    }
    return '-';
  };
  const itemBody: string[][] = items.map((it, idx) => [
    String(idx + 1),
    withPcsNote(str(it.product_name_snapshot), it.gramsPerPiece),
    str(it.hsn_snapshot, '-'),
    qtyCell(it),
    kgCell(it),
    num(it.unit_price),
    num(it.line_total)
  ]);
  // Data-driven rows only — the attached reference has no filler rows.
  autoTable(doc, {
    startY: y,
    margin: { left: MARGIN, right: MARGIN },
    head: [['No', 'Product Name', 'HSN Code', 'Qty', 'Qty (Kg.)', 'Rate', 'Amount']],
    body: itemBody,
    foot: [[
      { content: 'Total', colSpan: 6, styles: { halign: 'right' as const, fontStyle: 'bold' as const } },
      num(isCash ? invoice.subtotal : invoice.taxable_amount)
    ]],
    theme: 'grid',
    styles: { font: MONO, fontSize: INVOICE_FONT.item, textColor: INK, cellPadding: 1, lineColor: LINE, lineWidth: 0.25 },
    headStyles: { font: MONO, fontSize: INVOICE_FONT.itemHead, fontStyle: 'bold', textColor: INK, fillColor: [255, 255, 255] },
    footStyles: { font: MONO, fontSize: INVOICE_FONT.totals, fontStyle: 'bold', textColor: INK, fillColor: [255, 255, 255] },
    columnStyles: {
      0: { halign: 'center', cellWidth: 9 },
      1: { cellWidth: 52 },
      2: { cellWidth: 20 },
      3: { halign: 'right', cellWidth: 24 },
      4: { halign: 'right', cellWidth: 22 },
      5: { halign: 'right', cellWidth: 22 },
      6: { halign: 'right', cellWidth: 33, fontStyle: 'bold' }
    }
  });
  y = tableEndY(doc) + 4;

  // Split totals strip: blank bank/cheque fields on the left, tax + net amount
  // on the right, exactly as the attached stationery lays them out.
  const halfRate = roundCurrency((items[0]?.gst_rate || 0) / 2);
  const totalRate = items[0]?.gst_rate || 0;
  if (!isCash) {
    doc.setFont(SANS, 'normal');
    doc.setFontSize(INVOICE_FONT.bank);
    doc.setTextColor(...INK);
    ['Bank Name : ______________', 'Cheque No.: ______________', 'Date : ______________'].forEach(
      (line, i) => doc.text(line, MARGIN, y + 4 + i * 5)
    );
  }
  const discountAmt = invoiceDiscountAmount(invoice);
  const netPayable = invoiceNetPayable(invoice);
  const roundOff = invoiceRoundOff(invoice);
  const discountPct = invoice.discount_percent ?? 0;
  const totalsBody: string[][] = [];
  if (isCash) {
    totalsBody.push(['Subtotal:', num(invoice.subtotal)]);
    if (discountAmt > 0) {
      totalsBody.push(['Original Amount:', num(invoiceOriginalAmount(invoice))]);
      totalsBody.push([`Discount (${discountPct}% pre-GST):`, `- ${num(discountAmt)}`]);
    }
    if (roundOff.direction) {
      totalsBody.push([`Round Off (${roundOff.direction}):`, `${roundOff.direction} ${num(roundOff.adjustment)}`]);
    }
    totalsBody.push(['Net Payable:', num(netPayable)]);
    totalsBody.push(['Outstanding Balance:', num(Math.max(0, netPayable - activePaid))]);
  } else {
    if (invoice.cgst > 0) totalsBody.push([`CGST (${halfRate}%)`, num(invoice.cgst)]);
    if (invoice.sgst > 0) totalsBody.push([`SGST (${halfRate}%)`, num(invoice.sgst)]);
    if (invoice.igst > 0) totalsBody.push([`IGST (${totalRate}%, Inter-state)`, num(invoice.igst)]);
    if (invoice.other_charges > 0) totalsBody.push(['Other / Freight Charges', num(invoice.other_charges)]);
    if (discountAmt > 0) {
      totalsBody.push(['Original Amount:', num(invoiceOriginalAmount(invoice))]);
      totalsBody.push([`Discount (${discountPct}% pre-GST):`, `- ${num(discountAmt)}`]);
    }
    if (roundOff.direction) {
      totalsBody.push([`Round Off (${roundOff.direction}):`, `${roundOff.direction} ${num(roundOff.adjustment)}`]);
    }
    totalsBody.push([
      discountAmt > 0 || roundOff.direction ? 'Net Payable' : 'Net Amount',
      num(netPayable)
    ]);
  }
  autoTable(doc, {
    startY: y,
    margin: { left: isCash ? MARGIN : 105, right: MARGIN },
    body: totalsBody,
    theme: 'grid',
    styles: { font: MONO, fontSize: INVOICE_FONT.totals, textColor: INK, cellPadding: 1.1, lineColor: LINE, lineWidth: 0.25 },
    columnStyles: { 0: { cellWidth: isCash ? 100 : 52 }, 1: { halign: 'right', fontStyle: 'bold' } },
    didParseCell: (d) => {
      if (d.section === 'body' && /Net Amount|Net Payable|Original Amount|Outstanding Balance/.test(String(d.cell.raw ?? ''))) {
        d.cell.styles.fontStyle = 'bold';
      }
    }
  });
  y = tableEndY(doc) + 3;

  doc.setFont(SANS, 'bold');
  doc.setFontSize(INVOICE_FONT.amountWords);
  doc.setTextColor(...INK);
  doc.text(`In Word: ${numberToWordsINR(netPayable)}`, MARGIN, y + 4);
  y += 6;
  if (invoice.notes) {
    const noteLines = doc.splitTextToSize(`Notes: ${invoice.notes}`, PAGE_W - 2 * MARGIN) as string[];
    noteLines.forEach((line, i) => doc.text(line, MARGIN, y + 4 + i * 3.5));
    y += 4 + noteLines.length * 3.5;
  }

  // Bank details: only on a tax invoice; a cash memo was settled at the counter.
  if (!isCash) {
    autoTable(doc, {
      startY: y,
      margin: { left: MARGIN, right: 105 },
      body: [
        ['Bank Name', str(bank.bank_name)],
        ['IFSC Code', str(bank.ifsc)],
        ['Account Number', str(bank.bank_account_number)],
        ['State Code', str(biz.state_code)],
        ['GST No', str(biz.gst_number)]
      ],
      theme: 'grid',
      styles: { font: MONO, fontSize: INVOICE_FONT.bank, textColor: INK, cellPadding: 1, lineColor: LINE, lineWidth: 0.25 },
      columnStyles: { 0: { cellWidth: 38 } }
    });
    y = tableEndY(doc) + 3;
  }

  // The attached stationery has no payment-receipts annex — collections are
  // tracked in the Payments register, not on the invoice paper.

  if (y > 232) {
    doc.addPage();
    y = 16;
  }

  // Static terms, then the stationery sign-off box.
  doc.setFont(SANS, 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(...INK);
  doc.text('Terms & Conditions:', MARGIN, y + 3);
  const terms = [
    '1. Goods once sold will not be taken back.',
    '2. We Reserve right of recovery before due date at any time.',
    '3. Payment to be made by A/C Payee Cheque/Draft only.',
    '4. Interest at 30% p.a. will be charged for late payments.',
    '5. We Reserve the right of recovery at any time before the due date of bill.',
    '6. Any complaints regarding goods should be made within 7 days from receipt.',
    '7. Personally selected goods will not be taken back.'
  ];
  terms.forEach((line, i) => doc.text(line, MARGIN, y + 7 + i * 3.1));
  y += 7 + terms.length * 3.1 + 2;

  // Leave two to three empty ruled rows before the sign-off block, as on the
  // stationery reference — the authorised-signatory lines sit lower on paper.
  y += 10;
  if (y > 260) {
    doc.addPage();
    y = 20;
  }
  doc.setDrawColor(...FAINT);
  doc.setLineWidth(0.3);
  doc.line(MARGIN, y, PAGE_W - MARGIN, y);
  doc.setFont(SANS, 'normal');
  doc.setFontSize(INVOICE_FONT.footer);
  doc.setTextColor(...MUTED);
  doc.text('E.& O.E.', MARGIN, y + 5);
  doc.text(`Subject to ${jurisdiction} Jurisdiction`, MARGIN, y + 10);
  doc.text(`Receiver's Sign : ______________`, MARGIN, y + 15);
  doc.text(`Prepared By : ______________`, MARGIN, y + 20);
  doc.setFont(SANS, 'bold');
  doc.setFontSize(INVOICE_FONT.footer);
  doc.text(`FOR ${title}`, PAGE_W - MARGIN, y + 5, { align: 'right' });
  doc.text('AUTHORIZED SIGNATORY', PAGE_W - MARGIN, y + 12, { align: 'right' });
  return doc;
}

// ---------------------------------------------------------------------------
// INVOICE CHALLAN LEDGER — the per-invoice justification sheet. Lists every
// challan movement that shaped the invoice's net (deliveries and accepted
// returns, movement units), then a per-line summary tying the net quantity to
// the money. Shares the invoice's A4 theme; ASCII only (no rupee glyph).
// ---------------------------------------------------------------------------
export interface InvoiceLedgerPdfInput {
  model: InvoiceLedgerModel;
  invoice: Invoice;
  business: BusinessSettings;
  /** GSTIN / mobile / city one-liner under the customer name. */
  customerMeta?: string;
  /** Customer number for the A/C No box (invoice snapshot wins; live fallback). */
  customerNumber?: string;
  customerGujaratiName?: string;
  logoDataUrl?: string;
  /** Draw into an existing A4 doc (combined ledger + invoice). */
  reuseDoc?: jsPDF;
  /** Footer + watermark (skipped when the combined wrapper stamps once). */
  finalizeStamp?: boolean;
}

export function buildInvoiceLedgerPdf(input: InvoiceLedgerPdfInput): jsPDF {
  const { model, invoice } = input;
  const netPayable = invoiceNetPayable(invoice);
  const discountAmt = invoiceDiscountAmount(invoice);
  const doc = input.reuseDoc ?? new jsPDF({ unit: 'mm', format: 'a4' });
  if (input.reuseDoc) doc.addPage();
  const biz = input.business;
  const isCash = invoice.document_type === 'CASH_MEMO';
  const bizOrder = str(biz.order_number, '');
  const title = str(biz.business_name || biz.legal_name, 'Business');
  const partyNo = str(invoice.customer_snapshot.customer_number, str(input.customerNumber, '-'));
  const dmy = (iso?: string) => formatDateDMY(iso || '') || 'N/A';
  const from = dmy(invoice.billing_period_start);
  const to = dmy(invoice.billing_period_end);

  // Attached statement letterhead: A/C No box, business name/address, phone,
  // billing period and print date, then the party line.
  doc.setTextColor(...INK);
  doc.setFont(SANS, 'normal');
  doc.setFontSize(8);
  doc.text('A/C No', MARGIN + 2, 15);
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.3);
  doc.rect(MARGIN, 11, 32, 14);
  // A/C No box: grow the customer number to fill the cell, shrinking only when
  // a long number would overflow. Vertically centred so it sits inside the box.
  doc.setFont(SANS, 'bold');
  const acBox = { x: MARGIN, y: 11, w: 32, h: 14 };
  let partyFontSize = 17;
  doc.setFontSize(partyFontSize);
  while (doc.getTextWidth(partyNo) > acBox.w - 2 && partyFontSize > 7) {
    partyFontSize -= 0.5;
    doc.setFontSize(partyFontSize);
  }
  doc.text(partyNo, acBox.x + acBox.w / 2, acBox.y + acBox.h / 2, {
    align: 'center',
    baseline: 'middle'
  });
  doc.setFontSize(8);
  doc.text(
    `Contact: ${str(biz.phone, '-')}${bizOrder ? `  |  Order No: ${bizOrder}` : ''}`,
    PAGE_W - MARGIN,
    15,
    { align: 'right' }
  );
  doc.setFont(SANS, 'bold');
  doc.setFontSize(9);
  doc.text(isCash ? 'CASH MEMO LEDGER' : 'CHALLAN LEDGER', PAGE_W - MARGIN, 20, { align: 'right' });
  doc.setFont(SANS, 'bold');
  doc.setFontSize(12.5 * INVOICE_FONT.header);
  doc.text(title.toUpperCase(), PAGE_W / 2, 20, { align: 'center' });
  doc.setFont(SANS, 'normal');
  doc.setFontSize(PRINT_FONT.meta);
  doc.text(
    `${str(biz.address, '')}, ${str(biz.city, '')}, ${str(biz.state, '')} - ${str(biz.postal_code, '')}`,
    PAGE_W / 2,
    27,
    { align: 'center' }
  );
  doc.setDrawColor(...LINE);
  doc.line(MARGIN, 30, PAGE_W - MARGIN, 30);
  doc.text(`From : ${from}   To : ${to}`, MARGIN, 35);
  doc.setFont(SANS, 'bold');
  doc.text(`Party Name:- ${str(model.customerName)} - ${partyNo}`, MARGIN, 41);
  // Party contact details follow the name — no print date / GSTIN / invoice
  // number on this statement (the A/C No box already carries the party code).
  const snapshot = invoice.customer_snapshot;
  doc.setFont(SANS, 'normal');
  doc.text(`Mobile: ${str(snapshot.mobile, '-')}`, MARGIN, 46);
  const addressLines = doc.splitTextToSize(
    `Address: ${formatAddress(snapshot.address, snapshot.city, snapshot.state, snapshot.postal_code)}`,
    PAGE_W - 2 * MARGIN
  ) as string[];
  addressLines.forEach((line, i) => doc.text(line, MARGIN, 51 + i * 5));
  const ledgerStartY = Math.max(56, 51 + addressLines.length * 5 + 2);

  // Challan movement rows: challan number, date, product, quantity, rate and
  // the extended amount. Returns carry a negative quantity and amount.
  const rateOf = (productId: string) =>
    model.summaries.find((s) => s.productId === productId)?.rate ?? 0;
  const qtyText = (quantity: number, unitCode: string, gramsPerPiece: number | null) => {
    if (unitCode.trim().toUpperCase() === 'KG' && gramsPerPiece) {
      return `${roundCurrency((quantity * 1000) / gramsPerPiece)} PCS`;
    }
    return `${roundCurrency(quantity)} ${unitCode}`;
  };
  const kgText = (quantity: number, unitCode: string, gramsPerPiece: number | null) => {
    const uom = unitCode.trim().toUpperCase();
    if (uom === 'KG') return `${roundCurrency(quantity)} KG`;
    if (uom === 'GRAM') return `${roundCurrency(quantity / 1000)} KG`;
    if (gramsPerPiece) return `${roundCurrency((quantity * gramsPerPiece) / 1000)} KG`;
    return '-';
  };
  const challanBody: string[][] = model.rows.map((r) => {
    const signed = r.kind === 'RETURN' ? -r.quantity : r.quantity;
    const rate = rateOf(r.productId);
    return [
      r.challanRef,
      dmy(r.date),
      withPcsNote(r.productName, r.gramsPerPiece),
      qtyText(signed, r.unitCode, r.gramsPerPiece),
      kgText(signed, r.unitCode, r.gramsPerPiece),
      num(rate),
      num(roundCurrency(signed * rate))
    ];
  });
  let y = ledgerStartY;
  autoTable(doc, {
    startY: y,
    margin: { left: MARGIN, right: MARGIN },
    head: [['Challan No', 'Date', 'Product', 'Qty', 'Qty (Kg.)', 'Rate', 'Amount']],
    body: challanBody.length > 0
      ? challanBody
      : [['', '', 'No challan movements linked to this invoice', '', '', '', '']],
    foot: [[
      { content: isCash ? 'Subtotal:' : discountAmt > 0 ? 'Net Payable' : 'Total Bill', colSpan: 6, styles: { halign: 'right' as const, fontStyle: 'bold' as const } },
      num(netPayable)
    ]],
    theme: 'grid',
    styles: { font: MONO, fontSize: PRINT_FONT.body, textColor: INK, cellPadding: 1, lineColor: LINE, lineWidth: 0.25 },
    headStyles: { font: MONO, fontSize: PRINT_FONT.label, fontStyle: 'bold', textColor: INK, fillColor: [255, 255, 255] },
    footStyles: { font: MONO, fontSize: PRINT_FONT.body, fontStyle: 'bold', textColor: INK, fillColor: [255, 255, 255] },
    columnStyles: {
      0: { cellWidth: 18 },
      1: { cellWidth: 22 },
      2: { cellWidth: 50 },
      3: { halign: 'right', cellWidth: 20 },
      4: { halign: 'right', cellWidth: 20 },
      5: { halign: 'right', cellWidth: 20 },
      6: { halign: 'right', cellWidth: 32, fontStyle: 'bold' }
    }
  });
  y = tableEndY(doc) + 5;

  // Lower left: product-wise quantity x rate. Lower right: month-wise amounts.
  const po = model.previousOutstanding;
  const summaryQtyText = (qty: number, box?: BoxPcsDisplay | null) => {
    const lines = boxPcsQuantityLines(qty, box);
    return lines ? lines.map((l) => `${roundCurrency(l.qty)} ${l.unit}`).join('\n') : String(roundCurrency(qty));
  };
  const leftBody: string[][] = model.summaries.map((s) => {
    const weightBilled = s.unitCode.trim().toUpperCase() === 'KG' || Boolean(s.gramsPerPiece);
    const qty = weightBilled && s.gramsPerPiece
      ? `${roundCurrency((s.netQty * 1000) / s.gramsPerPiece)} PCS`
      : summaryQtyText(s.netQty, s.boxPcs);
    return [
      withPcsNote(s.productName, s.gramsPerPiece),
      qty,
      weightBilled ? `${roundCurrency(s.netQty)} KG` : '-',
      num(s.rate),
      num(s.taxableValue)
    ];
  });
  autoTable(doc, {
    startY: y,
    margin: { left: MARGIN, right: 105 },
    head: [['Product', 'Qty', 'Qty (Kg.)', 'Rate', 'Amount']],
    body: leftBody.length > 0 ? leftBody : [['No billed products', '', '', '', '']],
    foot: [[
      { content: isCash ? 'Subtotal:' : discountAmt > 0 ? 'Net Payable' : 'Total', colSpan: 4, styles: { halign: 'right' as const, fontStyle: 'bold' as const } },
      { content: num(netPayable), styles: { fontStyle: 'bold' as const } }
    ]],
    theme: 'grid',
    styles: { font: MONO, fontSize: PRINT_FONT.body, textColor: INK, cellPadding: 1, lineColor: LINE, lineWidth: 0.25 },
    headStyles: { font: MONO, fontSize: PRINT_FONT.label, fontStyle: 'bold', textColor: INK, fillColor: [255, 255, 255] },
    footStyles: { fontStyle: 'bold', textColor: INK, fillColor: [255, 255, 255] },
    columnStyles: {
      0: { cellWidth: 32 },
      1: { halign: 'right', cellWidth: 16 },
      2: { halign: 'right', cellWidth: 16 },
      3: { halign: 'right', cellWidth: 14 },
      4: { halign: 'right', cellWidth: 13 }
    }
  });

  const monthBody: string[][] = [
    ...po.months.map((m) => [m.label, num(m.outstanding)]),
    ...(po.currentMonth ? [[po.currentMonth.label, num(po.currentMonth.outstanding)]] : [])
  ];
  y = sectionLabel(doc, 'OUTSTANDING SUMMARY', y, 112, PRINT_FONT.label);
  autoTable(doc, {
    startY: y,
    margin: { left: 112, right: MARGIN },
    head: [['Month', 'Amount']],
    body: monthBody.length > 0 ? monthBody : [['-', num(0)]],
    foot: [[
      { content: 'Total', styles: { fontStyle: 'bold' as const } },
      { content: num(po.totalPending), styles: { halign: 'right' as const, fontStyle: 'bold' as const } }
    ]],
    theme: 'grid',
    styles: { font: MONO, fontSize: PRINT_FONT.body, textColor: INK, cellPadding: 1, lineColor: LINE, lineWidth: 0.25 },
    headStyles: { font: MONO, fontSize: PRINT_FONT.label, fontStyle: 'bold', textColor: INK, fillColor: [255, 255, 255] },
    footStyles: { fontStyle: 'bold', textColor: INK, fillColor: [255, 255, 255] },
    columnStyles: { 0: { cellWidth: 40 }, 1: { halign: 'right', cellWidth: 44 } }
  });
  y = tableEndY(doc) + 6;

  if (y > 270) {
    doc.addPage();
    y = 16;
  }
  // In the merged "Both" document the wrapper stamps one shared footer on
  // every page — don't draw a second one here or the two lines overlap.
  if (input.finalizeStamp !== false) {
    doc.setFont(SANS, 'normal');
    doc.setFontSize(PRINT_FONT.note);
    doc.setTextColor(...MUTED);
    doc.text(`Page No : ${doc.getNumberOfPages()}`, MARGIN, 290);
    doc.text(isCash ? 'Cash Memo Ledger' : 'Challan Ledger', PAGE_W - MARGIN, 290, { align: 'right' });
  }
  return doc;
}

/** Ledger first, invoice after — ONE document for Download Both / Print Both. */
export function buildInvoiceWithLedgerPdf(ledgerInput: InvoiceLedgerPdfInput, invoiceInput: InvoicePdfInput): jsPDF {
  const doc = buildInvoiceLedgerPdf({ ...ledgerInput, finalizeStamp: false });
  buildInvoicePdf({ ...invoiceInput, reuseDoc: doc, skipFooterStamp: true });
  stampFooter(
    doc,
    ledgerInput.invoice.document_type === 'CASH_MEMO'
      ? 'Maruti Infotech - Cash Memo Ledger + Cash Memo'
      : 'Maruti Infotech - Challan Ledger + Tax Invoice',
    invoiceDisplayNumber(ledgerInput.invoice)
  );
  drawWatermark(doc, ledgerInput.logoDataUrl, 210, 297);
  return doc;
}

// ---------------------------------------------------------------------------
// DELIVERY CHALLAN — Gujarati booklet layout (Rule 55)
// ---------------------------------------------------------------------------
// Static Gujarati booklet (labels drawn as inline images via
// gujaratiInlineImage — jsPDF built-in fonts are WinAnsi-only, so every
// Gujarati glyph is shaped on a canvas and placed as an image). All dynamic
// values — names, numbers, dates — stay Latin text, which keeps them
// selectable, copyable and assertable in tests. Item rows are fully dynamic:
// one grid row per movement line, no blank filler rows.
export interface ChallanPdfInput {
  business: BusinessSettings;
  customer: Customer;
  primaryMovement: CustomerInventoryMovement & {
    movement_date?: string;
  };
  challanDate: string;
  /** 'hh:mm AM/PM' display time printed under the challan date (Kolkata
      clock); omitted keeps the info box date-only. */
  challanTime?: string;
  /** 'dispatch' (company → customer) or 'return' (customer → company). */  direction?: 'dispatch' | 'return';
  /** Current business logo data URL (PNG/JPEG). Drawn as a centred watermark
      on every page when present. */
  logoDataUrl?: string;
  itemRows: Array<{
    productName: string;
    quantity: number;
    unitCode: string;
    /** Grams for weight-priced (piece-mapped) products; null/undefined keeps
        the Weight column blank for plain count-priced lines. BOX lines never
        carry grams — they count in the Box column only. */
    grams?: number | null;
    /** Grams per ONE piece from the product's piece-weight mapping — printed
        under the product name as "1 Pcs = 500 g" so the slip shows the
        conversion it used. Only meaningful together with `grams`; null keeps
        the name single-line. */
    gramsPerPc?: number | null;
  }>;
}

// The fixed Gujarati notice printed under the items grid, exactly as the
// printed booklet carries it. Never translated — it is part of the form.
const CHALLAN_NOTICE_GU = [
  'રવિવારે દુકાન બંધ રહેશે.',
  'ધાગા-જરી ચેક કરીને કાપડ પર લગાવવા. કાપડ પર લાગ્યા પછી અમારી જવાબદારી નથી.',
  'કલર ડાઈંગની કે શેડ ફરકની કોઈ પ્રકારની ગેરંટી આપવામાં આવતી નથી.',
  'વેચેલા માલની કોઈ જવાબદારી અમારી નથી. તેની ખાસ નોંધ લેવી.',
  '૧ થી ૨૦ તારીખ સુધીમાં પેમેન્ટ આપવાનું રહેશે.',
];

/**
 * Draws a Gujarati label as an inline image sitting on the `yBaseline` text
 * line (same vertical-centering rule as sectionCustomerLine). Returns the
 * placed image (with width, so callers can chain the next element) or null
 * when no canvas is available (tests) — callers must lay out for that.
 */
function guLabel(
  doc: jsPDF,
  text: string,
  x: number,
  yBaseline: number,
  fontSizePt: number,
  align: 'left' | 'right' | 'center' = 'left',
  maxWMm = 40
): GujaratiInlineImage | null {
  const img = gujaratiInlineImage(text, fontSizePt, maxWMm);
  if (!img) return null;
  const top = yBaseline - (fontSizePt * 25.4) / 72;
  const lineH = pdfLineHeight(fontSizePt);
  const px = align === 'right' ? x - img.w : align === 'center' ? x - img.w / 2 : x;
  doc.addImage(img.dataUrl, 'PNG', px, top + (lineH - img.h) / 2, img.w, img.h);
  return img;
}

/** Number of A6 pages one challan copy spans — 10 fixed item rows per page. */
function challanPageCount(itemRowCount: number): number {
  return Math.max(1, Math.ceil(itemRowCount / 10));
}

/**
 * Header band + info box — drawn on the FIRST page of each copy only.
 * Continuation pages carry just the grid, like the printed booklet.
 * W and M arrive pre-shifted from drawChallanCopyPage (W carries the double
 * column offset — see the pairing note there) so the same code serves either
 * A6 column of an A5 two-up sheet.
 */
function drawChallanHeaderBox(doc: jsPDF, input: ChallanPdfInput, W: number, M: number): void {
  const { business: biz, customer: cust, primaryMovement: mov } = input;
  const isReturn = input.direction === 'return';

  // ---- Header band: title left, Gujarati business name centre, phone right ----
  // Title and Ph.No share the same font, size, weight and baseline so the
  // row reads as one aligned line.
  let y = 10;
  doc.setFont(SANS, 'bold');
  doc.setFontSize(8);
  doc.setTextColor(...MUTED);
  doc.text(isReturn ? 'RETURN CHALLAN' : 'DELIVERY CHALLAN', M, y);

  const bizGu = (biz.gujarati_name ?? '').trim();
  const bizGuImg = bizGu ? gujaratiInlineImage(bizGu, 14, W - 2 * M - 30) : null;
  if (bizGuImg) {
    doc.addImage(bizGuImg.dataUrl, 'PNG', (W - bizGuImg.w) / 2, 11.2, bizGuImg.w, bizGuImg.h);
  } else {
    doc.setFont(SANS, 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...INK);
    doc.text(str(biz.business_name, 'Business').toUpperCase().substring(0, 30), W / 2, 15.2, { align: 'center' });
  }

  const phone = str(biz.phone, '');
  if (phone) {
    // Re-assert the header style: the centred-name fallback above bumps the
    // font size, and the phone must stay identical to the title.
    doc.setFont(SANS, 'bold');
    doc.setFontSize(8);
    doc.setTextColor(...INK);
    const orderNo = str(biz.order_number, '');
    if (orderNo) {
      // Beside the phone, same row: "Ph.No : x  |  Order No. : y". The pair
      // is long, so it steps down half a point at a time to stay clear of
      // the title on the left (and never crosses the right margin).
      const combined = `Ph.No : ${phone.substring(0, 18)}  |  Order No. : ${orderNo.substring(0, 18)}`;
      let hs = 8;
      doc.setFontSize(hs);
      // Width BUDGET, not a position: the row may span from the title's end
      // (M + ~30) to the right margin (W - M), i.e. W - 2*M - 30. That form
      // is column-invariant — `W - M - 38` (its x0=0 equivalent) grows with
      // the column offset and let the right booklet copy keep 8pt, running
      // its row over the title.
      while (doc.getTextWidth(combined) > W - 2 * M - 30 && hs > 6.5) {
        hs -= 0.5;
        doc.setFontSize(hs);
      }
      doc.text(combined, W - M, y, { align: 'right' });
    } else {
      const phoneText = phone.substring(0, 18);
      doc.text(phoneText, W - M, y, { align: 'right' });
      const numW = doc.getTextWidth(phoneText);
      doc.text('Ph.No :', W - M - numW - 3, y, { align: 'right' });
    }
  }

  // ---- Info box: customer (left) | challan number + date + time (right) ----
  const boxTop = 20;
  const boxH = 15;
  const boxMid = M + 52;
  doc.setDrawColor(...INK);
  doc.setLineWidth(0.4);
  doc.rect(M, boxTop, W - 2 * M, boxH);
  doc.setLineWidth(0.25);
  doc.line(boxMid, boxTop, boxMid, boxTop + boxH);

  const guName = (cust.gujarati_name ?? '').trim();
  const custGuImg = guName ? gujaratiInlineImage(guName, 8, boxMid - M - 14) : null;

  // Left, top to bottom: નામ (customer — Gujarati nickname when present),
  // મોબાઈલ (mobile) and સરનામું (address) — the phone sits between name and
  // address exactly as the booklet asks for it.
  const nameLbl = guLabel(doc, 'નામ:', M + 2.5, boxTop + 4.6, 7.5, 'left', 12);
  const nameX = M + 2.5 + (nameLbl ? nameLbl.w + 1.5 : 9);
  doc.setFont(SANS, 'bold');
  doc.setFontSize(8);
  doc.setTextColor(...INK);
  if (custGuImg) {
    doc.addImage(custGuImg.dataUrl, 'PNG', nameX, boxTop + 4.6 - (8 * 25.4) / 72 + (pdfLineHeight(8) - custGuImg.h) / 2, custGuImg.w, custGuImg.h);
  } else {
    doc.text(str(guName || cust.customer_name, 'Customer').substring(0, 34), nameX, boxTop + 4.6);
  }
  const mobLbl = guLabel(doc, 'મોબાઈલ:', M + 2.5, boxTop + 9.3, 7.5, 'left', 14);
  const mobX = M + 2.5 + (mobLbl ? mobLbl.w + 1.5 : 13);
  doc.setFont(SANS, 'normal');
  doc.setFontSize(7.5);
  doc.text(str(cust.mobile, '') || '-', mobX, boxTop + 9.3);
  const addrLbl = guLabel(doc, 'સરનામું:', M + 2.5, boxTop + 13.8, 7.5, 'left', 17);
  const addrX = M + 2.5 + (addrLbl ? addrLbl.w + 1.5 : 14);
  const addrText = str(cust.address, '') || str(cust.city, '-');
  doc.text(doc.splitTextToSize(addrText, boxMid - addrX - 2)[0] || addrText, addrX, boxTop + 13.8);

  // Right, top to bottom: ચલન નં. (challan number, prominent) and તારીખ —
  // the date, then a | and the clock time on the SAME line. The pair is the
  // longest stamp on the box, so it steps down half a point at a time to
  // stay inside the right border rather than clip the clock.
  const noLbl = guLabel(doc, 'ચલન નં.:', boxMid + 2.5, boxTop + 6, 7.5, 'left', 16);
  const noX = boxMid + 2.5 + (noLbl ? noLbl.w + 1.5 : 13);
  doc.setFont(MONO, 'bold');
  doc.setFontSize(10);
  doc.setTextColor(...INK);
  doc.text(str(mov.reference_id).substring(0, 14), noX, boxTop + 6);
  const dateLbl = guLabel(doc, 'તારીખ:', boxMid + 2.5, boxTop + 11.5, 7.5, 'left', 14);
  const dateX = boxMid + 2.5 + (dateLbl ? dateLbl.w + 1.5 : 7);
  doc.setFont(SANS, 'normal');
  const whenText = str(input.challanTime, '')
    ? `${str(input.challanDate)} | ${str(input.challanTime)}`
    : str(input.challanDate);
  let dateSize = 8;
  doc.setFontSize(dateSize);
  while (doc.getTextWidth(whenText) > W - M - dateX - 1.2 && dateSize > 6.5) {
    dateSize -= 0.5;
    doc.setFontSize(dateSize);
  }
  doc.text(whenText.substring(0, 24), dateX, boxTop + 11.5);
}

/**
 * Draws ONE copy of the challan — page `pageIndex` of `pageCount` — onto the
 * CURRENT page of `doc`, with every x-position shifted `x0` mm right. Shared
 * body of both builders: the single A6 challan passes x0=0; the A5 two-up
 * booklet draws it twice on the same sheet (x0=0 customer copy, x0=105 office
 * copy). Footer stamps and watermarks are the caller's job — they iterate
 * every page themselves.
 */
function drawChallanCopyPage(
  doc: jsPDF,
  input: ChallanPdfInput,
  x0: number,
  pageIndex: number,
  pageCount: number
): void {
  const isReturn = input.direction === 'return';
  const { itemRows } = input;
  // Same compact A6 booklet geometry the challan has always used. W and M are
  // shadowed so every x-expression below shifts as a block onto the right
  // half of a shared sheet. The pairing is deliberate: the body mixes W and M
  // in exactly three shapes — left-anchored `M + k`, right-anchored `W - M`
  // and centred `W / 2` — plus widths of the form `W - 2 * M`. W carrying a
  // DOUBLE offset (105 + 2*x0) satisfies all of them at once:
  //   M + k     → 8 + x0 + k     (shifts with the column)
  //   W - M - k → 97 + x0 - k    (shifts with the column)
  //   W / 2     → 52.5 + x0      (centres in the column)
  //   W - 2 * M → 89             (stays an invariant width)
  const W = 105 + 2 * x0;
  const PAGE_H = 148;
  const M = 8 + x0;
  const firstPage = pageIndex === 0;
  if (firstPage) drawChallanHeaderBox(doc, input, W, M);

  // ---- Items grid: # | Prod Name | Box | Pcs | Weight — fixed 10 rows/page ----
  // The body always spans exactly 10 evenly distributed rows (blank ruled
  // rows included), so the totals row, notice and signatures sit at a fixed
  // height and the page ends flush — like the printed booklet.
  // A line counts in exactly ONE quantity column: BOX-dispatched goods show
  // their box count and keep Pcs/Weight blank; piece-mapped (weight-priced)
  // lines print their weight in KG; everything else is a bare Pcs count.
  const kgText = (g: number): string => String(Number((g / 1000).toFixed(3)));
  const isBoxRow = (r: ChallanPdfInput['itemRows'][number]): boolean =>
    str(r.unitCode, '').toUpperCase() === 'BOX';
  const colX = [M, M + 7, M + 45, M + 56, M + 67, W - M];
  const headH = 6.5;
  const BODY_ROWS = 10;
  const rowH = 5.8;
  const drawGridHead = (top: number) => {
    doc.setFillColor(...WASH);
    doc.rect(colX[0], top, W - 2 * M, headH, 'F');
    doc.setDrawColor(...MUTED);
    doc.setLineWidth(0.3);
    doc.rect(colX[0], top, W - 2 * M, headH);
    doc.setFont(SANS, 'bold');
    doc.setFontSize(7);
    doc.setTextColor(...INK);
    doc.text('#', (colX[0] + colX[1]) / 2, top + headH - 2.1, { align: 'center' });
    doc.text('Prod Name', (colX[1] + colX[2]) / 2, top + headH - 2.1, { align: 'center' });
    doc.text('Box', (colX[2] + colX[3]) / 2, top + headH - 2.1, { align: 'center' });
    doc.text('Pcs', (colX[3] + colX[4]) / 2, top + headH - 2.1, { align: 'center' });
    doc.text('Weight (KG)', (colX[4] + colX[5]) / 2, top + headH - 2.1, { align: 'center' });
  };
  // Outer frame + column separators for one page's grid section.
  const strokeFrame = (top: number, bottom: number) => {
    doc.setDrawColor(...MUTED);
    doc.setLineWidth(0.3);
    doc.rect(colX[0], top, W - 2 * M, bottom - top);
    for (const gx of [colX[1], colX[2], colX[3], colX[4]]) {
      doc.setDrawColor(...LINE);
      doc.setLineWidth(0.25);
      doc.line(gx, top, gx, bottom);
    }
  };
  const rowRule = (top: number) => {
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.25);
    doc.line(colX[0], top + rowH, colX[5], top + rowH);
  };

  // Page 0 puts the grid flush under the info box — no gap between them;
  // continuation pages start it at the top margin (booklet style).
  const gridTop = firstPage ? 35 : 10; // 35 = boxTop(20) + boxH(15)
  drawGridHead(gridTop);
  let ty = gridTop + headH;

  // This page's slice of the item rows. Both booklet copies paginate in
  // lockstep because every copy spans the same pageCount.
  const pageRows = itemRows.slice(pageIndex * BODY_ROWS, (pageIndex + 1) * BODY_ROWS);

  doc.setFont(SANS, 'normal');
  doc.setFontSize(7.5);
  pageRows.forEach((r, k) => {
    const i = pageIndex * BODY_ROWS + k; // global row index for the # column
    const boxLine = isBoxRow(r);
    doc.setFont(SANS, 'normal');
    doc.setTextColor(...INK);
    // A return slip prints every quantity with a leading minus — anyone
    // holding the paper sees at a glance that these goods came BACK.
    const sign = isReturn ? '-' : '';
    doc.text(String(i + 1), (colX[0] + colX[1]) / 2, ty + 3.6, { align: 'center' });
    // Piece-mapped lines show their conversion on the slip itself: the
    // product name gets a second, smaller line "1 Pcs = 500 g" so the
    // reader sees both the transferred piece count (Pcs column) and how
    // that turns into the KG weight (Weight column) without the product
    // master at hand.
    const pcsNote = !boxLine && r.grams != null && r.gramsPerPc != null ? r.gramsPerPc : null;
    if (pcsNote !== null) {
      doc.text(str(r.productName, '-').substring(0, 30), colX[1] + 1.5, ty + 2.4);
      doc.setFontSize(5.5);
      doc.setTextColor(...MUTED);
      doc.text(`1 Pcs = ${Number(pcsNote.toFixed(3))} g`, colX[1] + 1.5, ty + 5.0);
      doc.setFontSize(7.5);
      doc.setTextColor(...INK);
    } else {
      doc.text(str(r.productName, '-').substring(0, 30), colX[1] + 1.5, ty + 3.6);
    }
    if (boxLine) {
      // Box-dispatched line: the count goes in the Box column; Pcs and
      // Weight stay blank (a dash) per the booklet's one-column rule.
      doc.text(`${sign}${String(r.quantity)}`.substring(0, 10), colX[3] - 1.5, ty + 3.6, { align: 'right' });
      doc.text('-', colX[4] - 1.5, ty + 3.6, { align: 'right' });
      doc.text('-', colX[5] - 1.5, ty + 3.6, { align: 'right' });
    } else {
      doc.text('-', colX[3] - 1.5, ty + 3.6, { align: 'right' });
      doc.text(`${sign}${String(r.quantity)}`.substring(0, 10), colX[4] - 1.5, ty + 3.6, { align: 'right' });
      if (r.grams !== null && r.grams !== undefined) {
        doc.setFont(SANS, 'bold');
        doc.text(`${sign}${kgText(r.grams)}`.substring(0, 10), colX[5] - 1.5, ty + 3.6, { align: 'right' });
        doc.setFont(SANS, 'normal');
      } else {
        doc.text('-', colX[5] - 1.5, ty + 3.6, { align: 'right' });
      }
    }
    rowRule(ty);
    ty += rowH;
  });
  // Blank ruled rows complete the fixed 10-row body (booklet style).
  for (let k = pageRows.length; k < BODY_ROWS; k++) {
    rowRule(ty);
    ty += rowH;
  }

  // More pages follow for this copy: close the frame and stop — totals,
  // notice and signatures belong to the last page only.
  if (pageIndex < pageCount - 1) {
    strokeFrame(gridTop, ty);
    return;
  }

  // Totals row: કુલ | Σ Box | Σ Pcs | Σ Weight (KG). Each column totals its
  // own lines only — a box-dispatched challan never leaks boxes into Pcs.
  const footH = 6;
  const boxTotal = itemRows.filter((r) => isBoxRow(r)).reduce((s, r) => s + r.quantity, 0);
  const pcsTotal = itemRows.filter((r) => !isBoxRow(r)).reduce((s, r) => s + r.quantity, 0);
  const gramsTotal = itemRows.filter((r) => !isBoxRow(r)).reduce((s, r) => s + (r.grams ?? 0), 0);
  doc.setFillColor(...WASH);
  doc.rect(colX[0], ty, W - 2 * M, footH, 'F');
  doc.setFont(SANS, 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...INK);
  guLabel(doc, 'કુલ', (colX[1] + colX[2]) / 2, ty + footH - 1.9, 7.5, 'center', 10);
  // A return slip's totals carry the same leading minus as its lines —
  // the paper reads "these amounts went back", not "these came out".
  const totalSign = isReturn ? '-' : '';
  doc.text(boxTotal > 0 ? `${totalSign}${boxTotal}` : '-', colX[3] - 1.5, ty + footH - 1.9, { align: 'right' });
  doc.text(pcsTotal > 0 ? `${totalSign}${pcsTotal}` : '-', colX[4] - 1.5, ty + footH - 1.9, { align: 'right' });
  doc.text(gramsTotal > 0 ? `${totalSign}${kgText(gramsTotal)}` : '-', colX[5] - 1.5, ty + footH - 1.9, { align: 'right' });
  strokeFrame(gridTop, ty + footH);
  ty += footH + 6; // breathing room between the table footer and the notice

  // ---- Fixed Gujarati notice (booklet wording), bulleted with open spacing.
  // All 5 lines share ONE glyph size: they are rasterised at a fixed pixel
  // font size and scaled by a single mm-per-px factor — the largest that
  // keeps the em under 8pt and fits the widest line inside the printable
  // width. (Per-line em normalisation would shrink lines with tall matras.)
  {
    const noticeMaxW = W - 2 * M - 3.2;
    const imgs = CHALLAN_NOTICE_GU.map((l) => gujaratiLineImagePx(l, 64));
    const widest = Math.max(...imgs.map((i) => (i ? i.wPx : 0)));
    const emCapMm = (8 * 25.4) / 72;
    const mmPerPx = Math.min(emCapMm / 64, widest > 0 ? noticeMaxW / widest : Infinity);
    for (let i = 0; i < CHALLAN_NOTICE_GU.length; i++) {
      const img = imgs[i];
      doc.setFillColor(...INK);
      doc.circle(M + 1, ty - 1.3, 0.45, 'F');
      if (img) {
        // Ink baseline lands exactly on the line's baseline: lines grow
        // upward from it, so matras never collide with the line above.
        doc.addImage(img.dataUrl, 'PNG', M + 3.2, ty - img.baselinePx * mmPerPx, img.wPx * mmPerPx, img.hPx * mmPerPx);
      }
      ty += 4.6;
    }
  }

  // ---- Signatures: માલ લેનારની સહી (far left) / માલ આપનારની સહી (far right),
  //      pinned to the bottom of the page so no dead space remains ----
  // The old addPage safety net is a clamp now: with the fixed 10-row body the
  // notice can never overflow, and in booklet mode a mid-copy addPage would
  // desync the two copies' shared pages.
  if (ty + 3 > PAGE_H - 3) ty = PAGE_H - 13;
  const sigY = Math.max(ty + 1, PAGE_H - 10);
  const leftSig = guLabel(doc, 'માલ લેનારની સહી', M, sigY, 7.5, 'left', 30);
  const leftSigEnd = M + (leftSig ? leftSig.w + 2 : 30);
  doc.setDrawColor(...MUTED);
  doc.setLineWidth(0.3);
  doc.line(leftSigEnd, sigY + 1, M + 44, sigY + 1);
  // Right: label first, then the sign line running to the right margin —
  // mirrored with the left side (label, then underscores).
  guLabel(doc, 'માલ આપનારની સહી', W - M - 18, sigY, 7.5, 'right', 30);
  doc.line(W - M - 16, sigY + 1, W - M, sigY + 1);
}

/** Shared footer stamp text: brand + slip kind + challan reference. */
function challanFooterLabel(input: ChallanPdfInput): string {
  return `Maruti Infotech - ${input.direction === 'return' ? 'Return' : 'Delivery'} Challan ${str(input.primaryMovement.reference_id)}`;
}

export function buildChallanPdf(input: ChallanPdfInput): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a6' });
  const pageCount = challanPageCount(input.itemRows.length);
  for (let p = 0; p < pageCount; p++) {
    if (p > 0) doc.addPage();
    drawChallanCopyPage(doc, input, 0, p, pageCount);
  }
  stampFooter(doc, challanFooterLabel(input), '', { h: 145, margin: 8, width: 105 }, []);
  drawWatermark(doc, input.logoDataUrl, 105, 148);
  return doc;
}

/**
 * Print challan as an A5 LANDSCAPE sheet carrying TWO copies side by side —
 * the left half goes to the customer, the right half stays with the shop.
 * Both copies share every A5 page (paginated in lockstep); a faint dashed
 * rule marks the cut line down the middle and the footers label each half.
 */
export function buildChallanBookletPdf(input: ChallanPdfInput): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a5', orientation: 'landscape' }); // 210 × 148
  const pageCount = challanPageCount(input.itemRows.length);
  const label = challanFooterLabel(input);
  for (let p = 0; p < pageCount; p++) {
    if (p > 0) doc.addPage();
    drawChallanCopyPage(doc, input, 0, p, pageCount); // left: customer copy
    drawChallanCopyPage(doc, input, 105, p, pageCount); // right: office copy
    // Dashed cut line between the two halves, clear of header and footer.
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.25);
    doc.setLineDashPattern([0.8, 0.9], 0);
    doc.line(105, 5, 105, 143);
    doc.setLineDashPattern([], 0);
  }
  // stampFooter/drawWatermark iterate every page themselves, so one call per
  // column stamps the whole booklet. `width` is only ever read as
  // `width - margin` (the right-aligned text edge), so the right copy passes
  // width 315 → right text lands at 315 - 113 = 202, its own right margin.
  stampFooter(doc, label, 'CUSTOMER COPY', { h: 145, margin: 8, width: 105 }, []);
  stampFooter(doc, label, 'OFFICE COPY', { h: 145, margin: 113, width: 315 }, []);
  drawWatermark(doc, input.logoDataUrl, 105, 148, 0);
  drawWatermark(doc, input.logoDataUrl, 105, 148, 105);
  return doc;
}

/**
 * Draws one landscape challan copy inside a 148.5 × 105 mm quadrant of an A4
 * landscape 2×2 sheet. Every element of the portrait booklet is retained:
 * header band, Gujarati info box, 10-row item grid, totals, 5-line notice,
 * both signature lines and footer stamp — only spacing and type scale adjust.
 */
function drawChallanLandscapeCell(
  doc: jsPDF,
  input: ChallanPdfInput,
  x0: number,
  y0: number,
  pageIndex: number,
  pageCount: number
): void {
  const isReturn = input.direction === 'return';
  const { business: biz, customer: cust, primaryMovement: mov, itemRows } = input;
  const cellW = 148.5;
  const cellH = 105;
  const v = cellH / 148; // vertical scale from the A6 portrait booklet
  const M = x0 + 7;
  const RIGHT = x0 + cellW - 7;
  const Y = (n: number) => y0 + n * v;
  const firstPage = pageIndex === 0;

  if (firstPage) {
    // ---- Header band: title left, Gujarati business name centre, phone right ----
    let y = Y(10);
    doc.setFont(SANS, 'bold');
    doc.setFontSize(8);
    doc.setTextColor(...MUTED);
    doc.text(isReturn ? 'RETURN CHALLAN' : 'DELIVERY CHALLAN', M, y);

    const bizGu = (biz.gujarati_name ?? '').trim();
    const bizGuImg = bizGu ? gujaratiInlineImage(bizGu, 13, cellW - 56) : null;
    if (bizGuImg) {
      doc.addImage(bizGuImg.dataUrl, 'PNG', x0 + (cellW - bizGuImg.w) / 2, Y(11.2), bizGuImg.w, bizGuImg.h);
    } else {
      doc.setFont(SANS, 'bold');
      doc.setFontSize(11);
      doc.setTextColor(...INK);
      doc.text(str(biz.business_name, 'Business').toUpperCase().substring(0, 34), x0 + cellW / 2, Y(15.2), { align: 'center' });
    }

    const phone = str(biz.phone, '');
    if (phone) {
      doc.setFont(SANS, 'bold');
      doc.setFontSize(8);
      doc.setTextColor(...INK);
      const orderNo = str(biz.order_number, '');
      if (orderNo) {
        const combined = `Ph.No : ${phone.substring(0, 18)}  |  Order No. : ${orderNo.substring(0, 18)}`;
        let hs = 8;
        while (doc.getTextWidth(combined) > RIGHT - M - 36 && hs > 6.5) {
          hs -= 0.5;
          doc.setFontSize(hs);
        }
        doc.text(combined, RIGHT, y, { align: 'right' });
      } else {
        const phoneText = phone.substring(0, 18);
        doc.text(phoneText, RIGHT, y, { align: 'right' });
        doc.text('Ph.No :', RIGHT - doc.getTextWidth(phoneText) - 3, y, { align: 'right' });
      }
    }

    // ---- Info box: customer (left) | challan number + date + time (right) ----
    const boxTop = Y(20);
    const boxH = 15 * v;
    const boxMid = M + 76;
    doc.setDrawColor(...INK);
    doc.setLineWidth(0.4);
    doc.rect(M, boxTop, RIGHT - M, boxH);
    doc.setLineWidth(0.25);
    doc.line(boxMid, boxTop, boxMid, boxTop + boxH);

    const guName = (cust.gujarati_name ?? '').trim();
    const custGuImg = guName ? gujaratiInlineImage(guName, 8, boxMid - M - 14) : null;
    const nameLbl = guLabel(doc, 'નામ:', M + 2.5, Y(24.6), 7.5, 'left', 12);
    const nameX = M + 2.5 + (nameLbl ? nameLbl.w + 1.5 : 9);
    doc.setFont(SANS, 'bold');
    doc.setFontSize(8);
    doc.setTextColor(...INK);
    if (custGuImg) {
      doc.addImage(custGuImg.dataUrl, 'PNG', nameX, Y(24.6) - (8 * 25.4) / 72 + (pdfLineHeight(8) - custGuImg.h) / 2, custGuImg.w, custGuImg.h);
    } else {
      doc.text(str(guName || cust.customer_name, 'Customer').substring(0, 38), nameX, Y(24.6));
    }
    const mobLbl = guLabel(doc, 'મોબાઈલ:', M + 2.5, Y(29.3), 7.5, 'left', 14);
    const mobX = M + 2.5 + (mobLbl ? mobLbl.w + 1.5 : 13);
    doc.setFont(SANS, 'normal');
    doc.setFontSize(7.5);
    doc.text(str(cust.mobile, '') || '-', mobX, Y(29.3));
    const addrLbl = guLabel(doc, 'સરનામું:', M + 2.5, Y(33.8), 7.5, 'left', 17);
    const addrX = M + 2.5 + (addrLbl ? addrLbl.w + 1.5 : 14);
    const addrText = str(cust.address, '') || str(cust.city, '-');
    doc.text(doc.splitTextToSize(addrText, boxMid - addrX - 2)[0] || addrText, addrX, Y(33.8));

    const noLbl = guLabel(doc, 'ચલન નં.:', boxMid + 2.5, Y(26), 7.5, 'left', 16);
    const noX = boxMid + 2.5 + (noLbl ? noLbl.w + 1.5 : 13);
    doc.setFont(MONO, 'bold');
    doc.setFontSize(10);
    doc.setTextColor(...INK);
    doc.text(str(mov.reference_id).substring(0, 16), noX, Y(26));
    const dateLbl = guLabel(doc, 'તારીખ:', boxMid + 2.5, Y(31.5), 7.5, 'left', 14);
    const dateX = boxMid + 2.5 + (dateLbl ? dateLbl.w + 1.5 : 7);
    doc.setFont(SANS, 'normal');
    const whenText = str(input.challanTime, '')
      ? `${str(input.challanDate)} | ${str(input.challanTime)}`
      : str(input.challanDate);
    let dateSize = 8;
    doc.setFontSize(dateSize);
    while (doc.getTextWidth(whenText) > RIGHT - dateX - 1.2 && dateSize > 6.5) {
      dateSize -= 0.5;
      doc.setFontSize(dateSize);
    }
    doc.text(whenText.substring(0, 24), dateX, Y(31.5));
  }

  // ---- Items grid: # | Prod Name | Box | Pcs | Weight — 10 fixed rows/page ----
  const kgText = (g: number): string => String(Number((g / 1000).toFixed(3)));
  const isBoxRow = (r: ChallanPdfInput['itemRows'][number]): boolean =>
    str(r.unitCode, '').toUpperCase() === 'BOX';
  const colX = [M, M + 11, M + 70, M + 92, M + 112, RIGHT];
  const headH = 6.5 * v;
  const BODY_ROWS = 10;
  const rowH = 5.8 * v;
  const gridTop = firstPage ? Y(35) : Y(10);
  const drawGridHead = (top: number) => {
    doc.setFillColor(...WASH);
    doc.rect(colX[0], top, RIGHT - M, headH, 'F');
    doc.setDrawColor(...MUTED);
    doc.setLineWidth(0.3);
    doc.rect(colX[0], top, RIGHT - M, headH);
    doc.setFont(SANS, 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(...INK);
    ['#', 'Prod Name', 'Box', 'Pcs', 'Weight (KG)'].forEach((h, i) => {
      doc.text(h, (colX[i] + colX[i + 1]) / 2, top + headH - 1.6, { align: 'center' });
    });
  };
  const strokeFrame = (top: number, bottom: number) => {
    doc.setDrawColor(...MUTED);
    doc.setLineWidth(0.3);
    doc.rect(colX[0], top, RIGHT - M, bottom - top);
    for (const gx of [colX[1], colX[2], colX[3], colX[4]]) {
      doc.setDrawColor(...LINE);
      doc.setLineWidth(0.25);
      doc.line(gx, top, gx, bottom);
    }
  };
  const rowRule = (top: number) => {
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.25);
    doc.line(colX[0], top + rowH, colX[5], top + rowH);
  };

  drawGridHead(gridTop);
  let ty = gridTop + headH;
  const pageRows = itemRows.slice(pageIndex * BODY_ROWS, (pageIndex + 1) * BODY_ROWS);
  doc.setFont(SANS, 'normal');
  doc.setFontSize(7);
  pageRows.forEach((r, k) => {
    const i = pageIndex * BODY_ROWS + k;
    const boxLine = isBoxRow(r);
    const sign = isReturn ? '-' : '';
    doc.setFont(SANS, 'normal');
    doc.setTextColor(...INK);
    doc.text(String(i + 1), (colX[0] + colX[1]) / 2, ty + rowH - 1.4, { align: 'center' });
    const pcsNote = !boxLine && r.grams != null && r.gramsPerPc != null ? r.gramsPerPc : null;
    if (pcsNote !== null) {
      doc.text(str(r.productName, '-').substring(0, 42), colX[1] + 1.5, ty + rowH * 0.42);
      doc.setFontSize(5);
      doc.setTextColor(...MUTED);
      doc.text(`1 Pcs = ${Number(pcsNote.toFixed(3))} g`, colX[1] + 1.5, ty + rowH * 0.88);
      doc.setFontSize(7);
      doc.setTextColor(...INK);
    } else {
      doc.text(str(r.productName, '-').substring(0, 42), colX[1] + 1.5, ty + rowH - 1.4);
    }
    if (boxLine) {
      doc.text(`${sign}${String(r.quantity)}`.substring(0, 10), colX[3] - 1.5, ty + rowH - 1.4, { align: 'right' });
      doc.text('-', colX[4] - 1.5, ty + rowH - 1.4, { align: 'right' });
      doc.text('-', colX[5] - 1.5, ty + rowH - 1.4, { align: 'right' });
    } else {
      doc.text('-', colX[3] - 1.5, ty + rowH - 1.4, { align: 'right' });
      doc.text(`${sign}${String(r.quantity)}`.substring(0, 10), colX[4] - 1.5, ty + rowH - 1.4, { align: 'right' });
      if (r.grams !== null && r.grams !== undefined) {
        doc.setFont(SANS, 'bold');
        doc.text(`${sign}${kgText(r.grams)}`.substring(0, 10), colX[5] - 1.5, ty + rowH - 1.4, { align: 'right' });
        doc.setFont(SANS, 'normal');
      } else {
        doc.text('-', colX[5] - 1.5, ty + rowH - 1.4, { align: 'right' });
      }
    }
    rowRule(ty);
    ty += rowH;
  });
  for (let k = pageRows.length; k < BODY_ROWS; k++) {
    rowRule(ty);
    ty += rowH;
  }
  if (pageIndex < pageCount - 1) {
    strokeFrame(gridTop, ty);
    return;
  }

  // ---- Totals row ----
  const footH = 6 * v;
  const boxTotal = itemRows.filter((r) => isBoxRow(r)).reduce((s, r) => s + r.quantity, 0);
  const pcsTotal = itemRows.filter((r) => !isBoxRow(r)).reduce((s, r) => s + r.quantity, 0);
  const gramsTotal = itemRows.filter((r) => !isBoxRow(r)).reduce((s, r) => s + (r.grams ?? 0), 0);
  doc.setFillColor(...WASH);
  doc.rect(colX[0], ty, RIGHT - M, footH, 'F');
  doc.setFont(SANS, 'bold');
  doc.setFontSize(7);
  doc.setTextColor(...INK);
  guLabel(doc, 'કુલ', (colX[1] + colX[2]) / 2, ty + footH - 1.3, 7, 'center', 10);
  const totalSign = isReturn ? '-' : '';
  doc.text(boxTotal > 0 ? `${totalSign}${boxTotal}` : '-', colX[3] - 1.5, ty + footH - 1.3, { align: 'right' });
  doc.text(pcsTotal > 0 ? `${totalSign}${pcsTotal}` : '-', colX[4] - 1.5, ty + footH - 1.3, { align: 'right' });
  doc.text(gramsTotal > 0 ? `${totalSign}${kgText(gramsTotal)}` : '-', colX[5] - 1.5, ty + footH - 1.3, { align: 'right' });
  strokeFrame(gridTop, ty + footH);
  ty += footH + 4 * v;

  // ---- Fixed Gujarati notice (all 5 lines, same glyph scale) ----
  {
    const noticeMaxW = RIGHT - M - 3.2;
    const imgs = CHALLAN_NOTICE_GU.map((l) => gujaratiLineImagePx(l, 64));
    const widest = Math.max(...imgs.map((i) => (i ? i.wPx : 0)));
    const emCapMm = (6.5 * 25.4) / 72;
    const mmPerPx = Math.min(emCapMm / 64, widest > 0 ? noticeMaxW / widest : Infinity);
    for (let i = 0; i < CHALLAN_NOTICE_GU.length; i++) {
      const img = imgs[i];
      doc.setFillColor(...INK);
      doc.circle(M + 1, ty - 1.0, 0.38, 'F');
      if (img) {
        doc.addImage(img.dataUrl, 'PNG', M + 3.0, ty - img.baselinePx * mmPerPx, img.wPx * mmPerPx, img.hPx * mmPerPx);
      }
      ty += 3.4;
    }
  }

  // ---- Signatures: માલ લેનારની સહી / માલ આપનારની સહી ----
  const sigY = Math.max(ty + 1, y0 + cellH - 8);
  const leftSig = guLabel(doc, 'માલ લેનારની સહી', M, sigY, 7, 'left', 30);
  const leftSigEnd = M + (leftSig ? leftSig.w + 2 : 28);
  doc.setDrawColor(...MUTED);
  doc.setLineWidth(0.3);
  doc.line(leftSigEnd, sigY + 0.8, M + 62, sigY + 0.8);
  guLabel(doc, 'માલ આપનારની સહી', RIGHT - 18, sigY, 7, 'right', 30);
  doc.line(RIGHT - 16, sigY + 0.8, RIGHT, sigY + 0.8);
}

/**
 * A4 LANDSCAPE 2×2 booklet: four 148.5 × 105 mm quadrants with cut lines, of
 * which TWO are filled per print — top-left CUSTOMER COPY, top-right OFFICE
 * COPY — so one customer challan prints two copies at a time on one A4 sheet.
 * Every design element of the portrait booklet is preserved.
 */
export function buildChallanA4BookletPdf(input: ChallanPdfInput): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' }); // 297 × 210
  const pageCount = challanPageCount(input.itemRows.length);
  const label = challanFooterLabel(input);
  for (let p = 0; p < pageCount; p++) {
    if (p > 0) doc.addPage();
    drawChallanLandscapeCell(doc, input, 0, 0, p, pageCount);       // top-left: customer
    drawChallanLandscapeCell(doc, input, 148.5, 0, p, pageCount);   // top-right: office
    // 2×2 cut grid: vertical split and horizontal split.
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.25);
    doc.setLineDashPattern([0.8, 0.9], 0);
    doc.line(148.5, 3, 148.5, 207);
    doc.line(3, 105, 294, 105);
    doc.setLineDashPattern([], 0);
  }
  stampFooter(doc, label, 'CUSTOMER COPY', { h: 104, margin: 7, width: 141.5 }, []);
  stampFooter(doc, label, 'OFFICE COPY', { h: 104, margin: 155.5, width: 290 }, []);
  drawWatermark(doc, input.logoDataUrl, 148.5, 105, 0);
  drawWatermark(doc, input.logoDataUrl, 148.5, 105, 148.5);
  return doc;
}

// ---------------------------------------------------------------------------
// CUSTOMER MOVEMENT LEDGER (deliveries + returns, client-shareable statement)
// ---------------------------------------------------------------------------
export interface MovementLedgerPdfInput {
  business: BusinessSettings;
  customerName: string;
  customerMeta: string;
  periodLabel: string;
  rows: Array<{
    date: string;
    docNo: string;
    type: string;
    productName: string;
    qty: string;
    unitCode: string;
    weight: string;
  }>;
  totals: Array<{
    productName: string;
    dispatched: string;
    returned: string;
    net: string;
    unitCode: string;
    netWeight: string;
  }>;
  /** Current business logo data URL (PNG/JPEG). Drawn as a centred watermark
      on every page when present. */
  logoDataUrl?: string;
  /** Gujarati nickname of the ledger customer, printed under the header. */
  customerGujaratiName?: string;
}

export function buildMovementLedgerPdf(input: MovementLedgerPdfInput): jsPDF {
  const { business: biz } = input;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const bizPhone = str(biz.phone, '');
  const bizOrder = str(biz.order_number, '');

  let y = businessHeader(doc, {
    name: str(biz.business_name, 'Business'),
    sub: '',
    address: `${str(biz.address, '')} ${str(biz.city, '')}, ${str(biz.state, '')} - ${str(biz.postal_code, '')}, India`.trim(),
    metaLines: [
      ...(bizPhone ? [`Contact: ${bizPhone}`] : []),
      ...(bizOrder ? [`Order No: ${bizOrder}`] : [])
    ],
    stamp: 'MOVEMENT LEDGER',
    metaRight: [
      ['Customer:', str(input.customerName).substring(0, 30)],
      ['Period:', str(input.periodLabel).substring(0, 30)],
    ]
  }, { width: PAGE_W, margin: MARGIN, compact: true, top: 12, fontScale: PRINT_FONT.header });

  // Gujarati nickname REPLACES the English name inline (same line, same size).
  const ledgerGu = (input.customerGujaratiName ?? '').trim();
  const ledgerGuImg = ledgerGu ? gujaratiInlineImage(ledgerGu, PRINT_FONT.body) : null;
  y = sectionCustomerLine(doc, y, input.customerName, input.customerMeta, ledgerGuImg, PRINT_FONT.label);
  doc.setFont(SANS, 'normal');
  doc.setFontSize(PRINT_FONT.meta);
  doc.setTextColor(...MUTED);
  y += 1;

  autoTable(doc, {
    startY: y,
    margin: { left: MARGIN, right: MARGIN },
    head: [['Date', 'Challan / Slip No.', 'Type', 'Product', 'Qty', 'UOM', 'Weight']],
    body: input.rows.length > 0
      ? input.rows.map((r) => [r.date, r.docNo, r.type, r.productName, r.qty, r.unitCode, r.weight])
      : [['', '', '', 'No movements in the selected period', '', '', '']],
    theme: 'grid',
    styles: { font: MONO, fontSize: PRINT_FONT.body, textColor: INK, cellPadding: 1.8, lineColor: LINE, lineWidth: 0.25 },
    headStyles: { fontStyle: 'bold', textColor: [255, 255, 255], fillColor: INK },
    columnStyles: {
      0: { cellWidth: 22 },
      1: { cellWidth: 24 },
      2: { cellWidth: 19 },
      4: { halign: 'right', fontStyle: 'bold' },
      5: { cellWidth: 12, halign: 'left' },
      6: { cellWidth: 24, halign: 'right' }
    }
  });
  y = tableEndY(doc) + 6;

  if (input.totals.length > 0) {
    y = sectionLabel(doc, 'Product-wise Totals', y, MARGIN, PRINT_FONT.label);
    autoTable(doc, {
      startY: y,
      margin: { left: MARGIN, right: MARGIN },
      head: [['Product', 'Dispatched', 'Returned', 'Net Held', 'Unit', 'Net Weight']],
      body: input.totals.map((x) => [
        x.productName, x.dispatched, x.returned, x.net, x.unitCode, x.netWeight
      ]),
      theme: 'grid',
      styles: { font: MONO, fontSize: PRINT_FONT.body, textColor: INK, cellPadding: 1.8, lineColor: LINE, lineWidth: 0.25 },
      headStyles: { fontStyle: 'bold', textColor: [255, 255, 255], fillColor: INK },
      footStyles: { fontStyle: 'bold', textColor: INK, fillColor: [255, 255, 255] },
      columnStyles: {
        0: { cellWidth: 76 },
        1: { cellWidth: 22, halign: 'right' },
        2: { cellWidth: 22, halign: 'right' },
        3: { cellWidth: 22, halign: 'right', fontStyle: 'bold' },
        4: { cellWidth: 14 },
        5: { cellWidth: 26, halign: 'right' }
      }
    });
    y = tableEndY(doc) + 6;
  }

  const footerExtras = [
    formatAddress(biz.address, biz.city, biz.state, biz.postal_code ? `${biz.postal_code}, India` : 'India'),
    ...(bizPhone ? [`Contact: ${bizPhone}`] : []),
  ];
  stampFooter(doc, `Maruti Infotech - Movement Ledger ${str(input.customerName).substring(0, 30)}`, '', { h: 290, margin: MARGIN, width: PAGE_W }, footerExtras);
  drawWatermark(doc, input.logoDataUrl, 210, 297);
  return doc;
}

// ---------------------------------------------------------------------------
// PARTY PAYMENT REPORT (one PDF, every party — collections overview)
// ---------------------------------------------------------------------------
export interface PartyPaymentPdfInput {
  business: BusinessSettings;
  /** Display date of the report itself, e.g. '15-01-2026' (printed top-right). */
  reportDate: string;
  /** When the report covers a date range: '01-01-2026 to 31-01-2026' (printed
      under the report date). Absent = all-time. */
  periodLabel?: string;
  /** One row per party — pre-sorted (name A→Z) by buildPartyPaymentRows. */
  rows: Array<{
    customerName: string;
    customerNumber: string;
    mobile: string;
    billCount: number;
    totalBilled: number;
    totalPaid: number;
    balance: number;
  }>;
  /** Current business logo data URL (PNG/JPEG). Drawn as a centred watermark. */
  logoDataUrl?: string;
}

export function buildPartyPaymentReportPdf(input: PartyPaymentPdfInput): jsPDF {
  const { business: biz } = input;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const bizPhone = str(biz.phone, '');
  const bizOrder = str(biz.order_number, '');

  businessHeader(doc, {
    name: str(biz.business_name, 'Business'),
    sub: '',
    address: `${str(biz.address, '')} ${str(biz.city, '')}, ${str(biz.state, '')} - ${str(biz.postal_code, '')}, India`.trim(),
    metaLines: [
      ...(bizPhone ? [`Contact: ${bizPhone}`] : []),
      ...(bizOrder ? [`Order No: ${bizOrder}`] : [])
    ],
    stamp: 'PARTY PAYMENT REPORT',
    metaRight: [
      ['Report Date:', str(input.reportDate)],
      ...(input.periodLabel ? [['Period:', str(input.periodLabel)] as [string, string]] : []),
      ['Parties:', String(input.rows.length)]
    ]
  }, { width: PAGE_W, margin: MARGIN, compact: true, top: 12, fontScale: PRINT_FONT.header });

  autoTable(doc, {
    startY: 36,
    margin: { left: MARGIN, right: MARGIN },
    head: [['#', 'Party Name', 'Mobile', 'Bills', 'Total Billed', 'Total Paid', 'Balance']],
    body: input.rows.length > 0
      ? input.rows.map((r, i) => [
          String(i + 1),
          r.customerName,
          str(r.mobile, '-'),
          String(r.billCount),
          rs(r.totalBilled),
          rs(r.totalPaid),
          rs(r.balance)
        ])
      : [['', '', '', '', 'No parties to report yet', '', '']],
    foot: [[
      { content: 'TOTAL', colSpan: 4, styles: { halign: 'right', fontStyle: 'bold', fillColor: [255, 255, 255] } },
      {
        content: rs(input.rows.reduce((s, r) => s + r.totalBilled, 0)),
        styles: { fontStyle: 'bold', fillColor: [255, 255, 255] }
      },
      {
        content: rs(input.rows.reduce((s, r) => s + r.totalPaid, 0)),
        styles: { fontStyle: 'bold', fillColor: [255, 255, 255] }
      },
      {
        content: rs(input.rows.reduce((s, r) => s + r.balance, 0)),
        styles: { fontStyle: 'bold', fillColor: [255, 255, 255] }
      }
    ]],
    theme: 'grid',
    styles: { font: MONO, fontSize: PRINT_FONT.body, textColor: INK, cellPadding: 1.8, lineColor: LINE, lineWidth: 0.25 },
    headStyles: { fontStyle: 'bold', textColor: [255, 255, 255], fillColor: INK },
    footStyles: { fontStyle: 'bold', textColor: INK, fillColor: [255, 255, 255] },
    columnStyles: {
      0: { cellWidth: 8, halign: 'center' },
      1: { cellWidth: 39 },
      2: { cellWidth: 31 },
      3: { cellWidth: 11, halign: 'center' },
      4: { cellWidth: 31, halign: 'right' },
      5: { cellWidth: 31, halign: 'right' },
      6: { cellWidth: 31, halign: 'right', fontStyle: 'bold' }
    }
  });

  const footerExtras = [
    formatAddress(biz.address, biz.city, biz.state, biz.postal_code ? `${biz.postal_code}, India` : 'India'),
    ...(bizPhone ? [`Contact: ${bizPhone}`] : []),
  ];
  stampFooter(doc, `${str(biz.business_name, 'Business')} - Party Payment Report`, '', { h: 290, margin: MARGIN, width: PAGE_W }, footerExtras);
  drawWatermark(doc, input.logoDataUrl, 210, 297);
  return doc;
}

export function docToBase64(doc: jsPDF): string {
  const buf = doc.output('arraybuffer') as ArrayBuffer;
  const bytes = new Uint8Array(buf);
  let binary = '';
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}
