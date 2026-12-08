import React, { useState, useMemo } from 'react';
import { Invoice, InvoiceItem, InvoicePayment, InvoiceCustomerInventoryAllocation } from '../../types/database';
import { useAccountingStore } from '../../store/accountingStore';
import { buildInvoiceModeDoc, invoiceDocFilename, docToBase64, InvoiceDocMode } from '../../utils/invoiceDocs';
import { invoiceDisplayNumber } from '../../utils/invoiceNumber';
import { invoiceNetPayable } from '../../utils/invoiceDiscount';
import { formatDateDMY } from '../../utils/calculations';
import { printPdfDocument } from '../../utils/printDocument';
import type jsPDF from 'jspdf';
import { Printer, X, CheckCircle, Download, Pencil, Trash2 } from 'lucide-react';
import { Badge } from '../common/Badge';
import { PdfPreview } from '../common/PdfPreview';
import { ReasonPromptModal } from '../common/ReasonPromptModal';
import { Button, Toolbar } from '../ui';
import { useT } from '../../i18n';

interface InvoicePrintViewProps {
  invoice: Invoice;
  items: InvoiceItem[];
  payments: InvoicePayment[];
  allocations: InvoiceCustomerInventoryAllocation[];
  /** Which document the preview shows: the tax invoice, the challan ledger,
      or BOTH merged into one document. Defaults to the invoice. */
  mode?: InvoiceDocMode;
  onClose?: () => void;
  onFinalize?: () => void;
  onCancel?: (reason: string) => void;
  onOpenPayment?: () => void;
  /** Opens the invoice editor (number stays frozen). */
  onEdit?: () => void;
  /** Hard-deletes the invoice (parent confirms first). */
  onDelete?: () => void;
}

export const InvoicePrintView: React.FC<InvoicePrintViewProps> = ({
  invoice,
  items,
  payments,
  allocations,
  mode = 'invoice',
  onClose,
  onFinalize,
  onCancel,
  onOpenPayment,
  onEdit,
  onDelete
}) => {
  const { t } = useT();
  const { customerInventoryMovements, uoms, getPieceWeightMapping, businessSettings, customers } = useAccountingStore();
  const activePayments = payments.filter((p) => p.status === 'ACTIVE');
  const totalPaid = activePayments.reduce((sum, p) => sum + p.amount, 0);
  const outstanding = invoice.status === 'CANCELLED' ? 0 : Math.max(0, invoiceNetPayable(invoice) - totalPaid);

  // The ONE document object behind preview, download and print — they cannot
  // drift apart because they are literally the same bytes. InvoicePrintView
  // (modal preview) and the Invoices table's direct actions share this builder.
  // Reactive slices stay in the dependency list so zustand updates re-render
  // and rebuild the document.
  const doc: jsPDF = useMemo(
    () => buildInvoiceModeDoc(invoice, items, payments, allocations, mode, useAccountingStore.getState()),
    [invoice, items, payments, allocations, mode, customerInventoryMovements, uoms, getPieceWeightMapping, businessSettings, customers]
  );

  const [downloading, setDownloading] = useState(false);
  const [cancelPromptOpen, setCancelPromptOpen] = useState(false);
  const handleDownloadPDF = async () => {
    const filename = invoiceDocFilename(invoice, mode);
    // Web fallback: direct jsPDF download. Electron: save dialog to chosen folder.
    if (!window.electronAPI?.files?.savePDFBytes) {
      doc.save(filename);
      return;
    }
    setDownloading(true);
    try {
      await window.electronAPI.files.savePDFBytes(filename, docToBase64(doc));
    } finally {
      setDownloading(false);
    }
  };

  // Prints the preview's exact PDF bytes. The shared helper rasterises those
  // bytes and prints the pages on white sheets, so the paper matches the PDF
  // the Download button saves (no plugin-rendered viewer surface).
  // No desktop shell: system print of the embedded PDF page.
  const handlePrint = async () => {
    if (!window.electronAPI?.printing) {
      window.print();
      return;
    }
    const result = await printPdfDocument(doc, { silent: false });
    // A cancelled print dialog reports PRINT_FAILED — stay silent for that.
    if (result && !result.ok && result.error && result.error !== 'PRINT_FAILED') {
      window.alert(`Print failed: ${result.error}`);
    }
  };

  const statusVariant = {
    DRAFT: 'warning' as const,
    FINALIZED: 'success' as const,
    CANCELLED: 'danger' as const
  };

  return (
    <div className="space-y-6">
      {/* Control bar (hidden during print) */}
      <Toolbar>
        <div className="flex items-center gap-3">
          <Badge variant={statusVariant[invoice.status]} size="md">
            {invoice.status}
          </Badge>
          <span className="text-xs text-muted-foreground font-mono">
            {t('printBar.invCreated', { number: invoiceDisplayNumber(invoice), date: formatDateDMY(invoice.created_at) })}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {invoice.status === 'DRAFT' && onFinalize && (
            <Button variant="success" size="sm" onClick={onFinalize}>
              <CheckCircle className="w-3.5 h-3.5" />
              {t('printBar.finalize')}
            </Button>
          )}

          {invoice.status === 'FINALIZED' && outstanding > 0 && onOpenPayment && (
            <Button variant="primary" size="sm" onClick={onOpenPayment}>
              {t('printBar.recordPayment')}
            </Button>
          )}

          {invoice.status !== 'CANCELLED' && onCancel && (
            <Button
              variant="destructive-outline"
              size="sm"
              onClick={() => setCancelPromptOpen(true)}
            >
              {t('printBar.cancelInvoice')}
            </Button>
          )}

          {invoice.status !== 'CANCELLED' && onEdit && (
            <Button variant="secondary" size="sm" onClick={onEdit}>
              <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
              {t('printBar.edit')}
            </Button>
          )}

          {onDelete && (
            <Button variant="destructive-outline" size="sm" onClick={onDelete}>
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              {t('printBar.delete')}
            </Button>
          )}

          <Button variant="primary" size="sm" onClick={handleDownloadPDF} disabled={downloading} aria-label={t('printBar.downloadPdfAria')} className="px-3.5">
            <Download className="w-4 h-4" aria-hidden="true" />
            {downloading ? t('printBar.preparingPdf') : t('printBar.downloadPdf')}
          </Button>

          <Button variant="secondary" size="sm" onClick={handlePrint} className="px-3.5">
            <Printer className="w-4 h-4 text-muted-foreground" />
            {t('printBar.print')}
          </Button>

          {onClose && (
            <Button variant="icon-ghost" size="icon" onClick={onClose} aria-label={t('printBar.closePreview')} title={t('printBar.closeTitle')}>
              <X className="w-5 h-5" aria-hidden="true" />
            </Button>
          )}
        </div>
      </Toolbar>

      {/* Printable document — the EXACT jsPDF output that Download saves and
          the printer receives. One source of truth: the on-screen preview,
          the saved file and the paper are the same bytes, so they can never
          drift apart. */}
      <PdfPreview
        doc={doc}
        ariaLabel={mode === 'ledger' ? `Challan ledger ${invoiceDisplayNumber(invoice)}` : `Tax invoice ${invoiceDisplayNumber(invoice)}`}
      />

      {onCancel && (
        <ReasonPromptModal
          isOpen={cancelPromptOpen}
          title={t('printBar.cancelInvoice')}
          subtitle={`Invoice #${invoiceDisplayNumber(invoice)}`}
          prompt={t('printBar.cancelReason')}
          confirmLabel={t('printBar.cancelInvoice')}
          onClose={() => setCancelPromptOpen(false)}
          onConfirm={onCancel}
        />
      )}
    </div>
  );
};
