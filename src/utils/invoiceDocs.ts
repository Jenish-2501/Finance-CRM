// ---------------------------------------------------------------------------
// Invoice document assembly — ONE source of truth for every exit path
// (print-preview modal, table download actions, table print actions), so the
// bytes can never drift apart between them.
//
// mode 'invoice' → the tax invoice / cash memo
// mode 'ledger'  → the challan ledger (per-invoice justification sheet)
// mode 'both'    → ONE merged document: ledger pages first, invoice appended
// ---------------------------------------------------------------------------
import type jsPDF from 'jspdf';
import { invoiceDisplayNumber } from './invoiceNumber';
import { Invoice, InvoiceItem, InvoicePayment, InvoiceCustomerInventoryAllocation } from '../types/database';
import { useAccountingStore } from '../store/accountingStore';
import { buildInvoicePdf, buildInvoiceLedgerPdf, buildInvoiceWithLedgerPdf, docToBase64 } from './pdfDocuments';
import { buildInvoiceLedgerModel } from './invoiceLedger';

export type InvoiceDocMode = 'invoice' | 'ledger' | 'both';

type StoreState = ReturnType<typeof useAccountingStore.getState>;

export function buildInvoiceModeDoc(
  invoice: Invoice,
  items: InvoiceItem[],
  payments: InvoicePayment[],
  allocations: InvoiceCustomerInventoryAllocation[],
  mode: InvoiceDocMode,
  state: StoreState
): jsPDF {
  // Gujarati nickname under the legal name: frozen snapshot first, live
  // master record as fallback for invoices billed before it was captured.
  const customerGuName =
    invoice.customer_snapshot.gujarati_name?.trim() ||
    state.customers[invoice.customer_id]?.gujarati_name?.trim() ||
    '';
  const logoDataUrl = state.businessSettings.logo_data ?? undefined;

  const invoiceInput = {
    invoice,
    // Piece-mapped products print their conversion on the tax invoice lines:
    // "1 Pcs = N g" under the name when the line is billed in the mapped
    // product's PCS or KG unit (matches the challan ledger's note rule).
    items: items.map((it) => {
      const mapping = state.getPieceWeightMapping(it.product_id);
      const pcsOrKg = mapping && (it.unit_id === mapping.pcsUnitId || it.unit_id === mapping.kgUnitId);
      // Pre-v24 bills carry a null hsn_snapshot — the product's current HSN
      // (migration 0024 backfilled it identically) fills the HSN column.
      const hsn = it.hsn_snapshot || state.products[it.product_id]?.hsn_code || '';
      // Box-packed lines billed in BOX print "50 BOX" + "3 PCS" instead of a
      // fractional "50.15 BOX" — display only, the stored qty/rupees stay BOX.
      const box = state.getBoxMapping(it.product_id);
      const boxPcs =
        box && it.unit_id === box.boxUnitId
          ? {
              pcsPerBox: box.pcsPerBox,
              boxUnitCode: state.uoms[box.boxUnitId]?.code || 'BOX',
              pcsUnitCode: state.uoms[box.pcsUnitId]?.code || 'PCS'
            }
          : undefined;
      return {
        ...it,
        hsn_snapshot: hsn,
        ...(pcsOrKg ? { gramsPerPiece: mapping.gramsPerPiece } : {}),
        ...(boxPcs ? { boxPcs } : {})
      };
    }),
    payments,
    allocations,
    logoDataUrl,
    customerGujaratiName: customerGuName || undefined,
    // Invoices billed before business_snapshot carried the order number still
    // print it — the live settings fill the gap (frozen snapshot wins).
    businessOrderNumber: state.businessSettings.order_number?.trim() || undefined
  };

  if (mode === 'invoice') return buildInvoicePdf(invoiceInput);

  const ledgerInput = {
    model: buildInvoiceLedgerModel({
      invoice,
      items,
      allocations,
      movements: state.customerInventoryMovements,
      products: state.products,
      uoms: state.uoms,
      productUnits: state.productUnits,
      getPieceWeightMapping: state.getPieceWeightMapping,
      getBoxMapping: state.getBoxMapping,
      // Whole-customer slices for the month-wise previous-outstanding section.
      customerInvoices: Object.values(state.invoices).filter((i) => i.customer_id === invoice.customer_id),
      customerPayments: Object.values(state.invoicePayments)
    }),
    invoice,
    business: state.businessSettings,
    // CASH_MEMO: no GST identity on the ledger either — the customer's
    // GSTIN never prints (the mobile/city contact line stays).
    customerMeta: [
      ...(invoice.document_type === 'CASH_MEMO' || !invoice.customer_snapshot.gst_number
        ? []
        : [`GSTIN: ${invoice.customer_snapshot.gst_number}`]),
      invoice.customer_snapshot.mobile ? `Mobile: ${invoice.customer_snapshot.mobile}` : '',
      invoice.customer_snapshot.city || ''
    ].filter(Boolean).join('  |  '),
    customerNumber: state.customers[invoice.customer_id]?.customer_number,
    customerGujaratiName: customerGuName || undefined,
    logoDataUrl
  };

  if (mode === 'ledger') return buildInvoiceLedgerPdf(ledgerInput);
  return buildInvoiceWithLedgerPdf(ledgerInput, invoiceInput);
}

export function invoiceDocFilename(invoice: Invoice, mode: InvoiceDocMode): string {
  const safeNumber = invoiceDisplayNumber(invoice).replace(/[^a-z0-9-_]+/gi, '-');
  const isCash = invoice.document_type === 'CASH_MEMO';
  if (mode === 'ledger') return `ChallanLedger-${safeNumber}.pdf`;
  if (mode === 'both') return isCash ? `CashMemo-Ledger-${safeNumber}.pdf` : `Invoice-Ledger-${safeNumber}.pdf`;
  return isCash ? `CashMemo-${safeNumber}.pdf` : `Invoice-${safeNumber}.pdf`;
}

export { docToBase64 };
