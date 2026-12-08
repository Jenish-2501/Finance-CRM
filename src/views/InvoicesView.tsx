import React, { Fragment, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAccountingStore } from '../store/accountingStore';
import { Invoice, InvoiceStatus } from '../types/database';
import { formatINR, formatBoxPcsQty, BoxPcsDisplay, formatDateDMY } from '../utils/calculations';
import { buildInvoiceLedgerModel } from '../utils/invoiceLedger';
import { buildInvoiceModeDoc, invoiceDocFilename, docToBase64, InvoiceDocMode } from '../utils/invoiceDocs';
import { invoiceDisplayNumber } from '../utils/invoiceNumber';
import { invoiceDiscountAmount, invoiceNetPayable } from '../utils/invoiceDiscount';
import { printPdfDocument } from '../utils/printDocument';
import {
  Search,
  Eye,
  Download,
  Printer,
  MoreVertical,
  ChevronDown,
  ChevronRight,
  Pencil,
  Trash2
} from 'lucide-react';
import { Badge } from '../components/common/Badge';
import { Modal } from '../components/common/Modal';
import { QuantityCell } from '../components/common/QuantityCell';
import { Button, PageHeader, SearchInput, TableShell, Table, THead, TBody, TR, TH, TD } from '../components/ui';
import { InvoicePrintView } from '../components/invoice/InvoicePrintView';
import { InvoiceEditModal } from '../components/invoice/InvoiceEditModal';
import { useT } from '../i18n';

interface InvoicesViewProps {
  selectedInvoiceId?: string | null;
  onOpenPaymentModal?: (invoiceId: string) => void;
  onNavigateToBilling?: () => void;
}

// Inline quantity for the expanded per-product net strip. Whole quantities stay
// a single text node ("70 PCS"); a mixed BOX/PCS split keeps its second line.
function inlineQty(qty: number, unit: string, box: BoxPcsDisplay | null) {
  const text = formatBoxPcsQty(qty, unit, box);
  if (!text.includes('\n')) return text;
  return <span className="whitespace-pre-line">{text}</span>;
}

// One row's action menu: document downloads/prints (challan ledger, tax
// invoice, or both merged) plus edit/cancel/delete. The menu is portalled to
// document.body and positioned from the button: rendering it inside the table
// cell let the table's `overflow-x-auto` clip it, so it opened underneath the
// table instead of in front of it.
const InvoiceActionsCell: React.FC<{
  menuLabel: string;
  items: Array<{ key: string; label: string; icon: React.ReactNode; onClick: () => void }>;
}> = ({ menuLabel, items }) => {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState<{ top?: number; bottom?: number; right: number } | null>(null);

  // Place below the button, flipping above it when there is no room below.
  const place = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const estimatedHeight = Math.min(items.length * 40 + 8, 360);
    const roomBelow = window.innerHeight - rect.bottom;
    const top = roomBelow >= estimatedHeight || roomBelow >= rect.top ? rect.bottom + 4 : undefined;
    setPosition({
      top,
      bottom: top === undefined ? window.innerHeight - rect.top + 4 : undefined,
      right: Math.max(8, window.innerWidth - rect.right)
    });
  };

  // A page scroll or resize would leave a fixed menu floating away from its
  // button — close it rather than showing it in the wrong place.
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);

  return (
    <>
      <Button
        ref={buttonRef}
        variant="secondary"
        size="icon"
        onClick={() => {
          if (!open) place();
          setOpen((v) => !v);
        }}
        aria-label={menuLabel}
        aria-expanded={open}
        title={menuLabel}
      >
        <MoreVertical className="w-3.5 h-3.5" />
      </Button>
      {open && position &&
        createPortal(
          <>
            <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} aria-hidden="true" />
            <div
              className="fixed z-50 w-60 max-h-[70vh] overflow-y-auto rounded-md border border-border bg-card shadow-lg py-1 text-xs"
              style={{ top: position.top, bottom: position.bottom, right: position.right }}
              role="menu"
            >
              {items.map((it) => (
                <button
                  key={it.key}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    it.onClick();
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-muted transition-colors"
                >
                  {it.icon}
                  <span>{it.label}</span>
                </button>
              ))}
            </div>
          </>,
          document.body
        )}
    </>
  );
};

export const InvoicesView: React.FC<InvoicesViewProps> = ({
  selectedInvoiceId = null,
  onOpenPaymentModal,
  onNavigateToBilling
}) => {
  const { t } = useT();
  const {
    invoices,
    invoiceItems,
    invoiceAllocations,
    invoicePayments,
    finalizeInvoice,
    cancelInvoice,
    deleteInvoice,
    getInvoiceOutstanding
  } = useAccountingStore();

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | InvoiceStatus>('ALL');
  const [activeInvoiceId, setActiveInvoiceId] = useState<string | null>(selectedInvoiceId);
  const [editingInvoiceId, setEditingInvoiceId] = useState<string | null>(null);
  // Expandable row: which invoice's challan trail is open under its row.
  const [expandedInvoiceId, setExpandedInvoiceId] = useState<string | null>(null);

  const allInvoices = Object.values(invoices).sort(
    (a, b) => new Date(b.invoice_date).getTime() - new Date(a.invoice_date).getTime()
  );

  const filteredInvoices = allInvoices.filter((inv) => {
    const matchesSearch =
      inv.invoice_number.toLowerCase().includes(searchQuery.toLowerCase()) ||
      invoiceDisplayNumber(inv).toLowerCase().includes(searchQuery.toLowerCase()) ||
      inv.customer_snapshot.customer_name.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesStatus = statusFilter === 'ALL' || inv.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  const activeInvoice = activeInvoiceId ? invoices[activeInvoiceId] : null;
  const activeItems = activeInvoiceId
    ? Object.values(invoiceItems).filter((i) => i.invoice_id === activeInvoiceId)
    : [];
  const activeAllocations = activeInvoiceId
    ? Object.values(invoiceAllocations).filter((a) => a.invoice_id === activeInvoiceId)
    : [];
  const activePayments = activeInvoiceId
    ? Object.values(invoicePayments).filter((p) => p.invoice_id === activeInvoiceId)
    : [];

  const handleFinalize = (id: string) => {
    finalizeInvoice(id);
  };

  const handleCancel = (id: string, reason: string) => {
    const result = cancelInvoice(id, reason);
    if (!result.success) {
      window.alert(result.error || t('invoices.errSave'));
    }
  };

  const handleDelete = (inv: Invoice) => {
    if (!window.confirm(t('invoices.deleteConfirm', { number: invoiceDisplayNumber(inv) }))) return;
    const result = deleteInvoice(inv.id);
    if (!result.success) {
      window.alert(result.error || t('invoices.errSave'));
      return;
    }
    if (activeInvoiceId === inv.id) setActiveInvoiceId(null);
    if (editingInvoiceId === inv.id) setEditingInvoiceId(null);
  };

  // Direct document actions — same builder/bytes as the preview modal.
  const buildDocFor = (inv: Invoice, mode: InvoiceDocMode) => {
    const state = useAccountingStore.getState();
    const items = Object.values(state.invoiceItems).filter((i) => i.invoice_id === inv.id);
    const pays = Object.values(state.invoicePayments).filter((p) => p.invoice_id === inv.id);
    const allocs = Object.values(state.invoiceAllocations).filter((a) => a.invoice_id === inv.id);
    return buildInvoiceModeDoc(inv, items, pays, allocs, mode, state);
  };

  // Challan trail behind an invoice — the SAME pure model the ledger PDF is
  // drawn from (deliveries + accepted returns in movement units, KG for
  // piece-mapped rows), grouped challan-by-challan so a multi-line challan
  // shares one Date / Challan / Type cell, mirroring the paper.
  const challanDetailFor = (inv: Invoice) => {
    const s = useAccountingStore.getState();
    const model = buildInvoiceLedgerModel({
      invoice: inv,
      items: Object.values(s.invoiceItems).filter((i) => i.invoice_id === inv.id),
      allocations: Object.values(s.invoiceAllocations).filter((a) => a.invoice_id === inv.id),
      movements: s.customerInventoryMovements,
      products: s.products,
      uoms: s.uoms,
      productUnits: s.productUnits,
      getPieceWeightMapping: s.getPieceWeightMapping,
      getBoxMapping: s.getBoxMapping
    });
    const groups: Array<{ key: string; rows: typeof model.rows }> = [];
    for (const r of model.rows) {
      const key = `${r.challanRef}|${r.kind}|${r.date}`;
      const last = groups[groups.length - 1];
      if (last && last.key === key) last.rows.push(r);
      else groups.push({ key, rows: [r] });
    }
    return { model, groups };
  };

  const handleDownload = async (inv: Invoice, mode: InvoiceDocMode) => {
    const doc = buildDocFor(inv, mode);
    const filename = invoiceDocFilename(inv, mode);
    // Web fallback: direct jsPDF download. Electron: save dialog to chosen folder.
    if (!window.electronAPI?.files?.savePDFBytes) {
      doc.save(filename);
      return;
    }
    await window.electronAPI.files.savePDFBytes(filename, docToBase64(doc));
  };

  const handlePrint = async (inv: Invoice, mode: InvoiceDocMode) => {
    const doc = buildDocFor(inv, mode);
    if (!window.electronAPI?.printing) {
      window.print();
      return;
    }
    // Same raster path as the preview toolbar and the delivery challan: print
    // the PDF bytes themselves, not an HTML re-render of the screen.
    const result = await printPdfDocument(doc, { silent: false });
    if (result && !result.ok && result.error && result.error !== 'PRINT_FAILED') {
      window.alert(`Print failed: ${result.error}`);
    }
  };

  const menuItemsFor = (inv: Invoice, outstanding: number) => {
    return [
      {
        key: 'dl-ledger',
        label: t('invoices.dlLedger'),
        icon: <Download className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />,
        onClick: () => void handleDownload(inv, 'ledger')
      },
      {
        key: 'dl-invoice',
        label: t('invoices.dlInvoice'),
        icon: <Download className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />,
        onClick: () => void handleDownload(inv, 'invoice')
      },
      {
        key: 'dl-both',
        label: t('invoices.dlBoth'),
        icon: <Download className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />,
        onClick: () => void handleDownload(inv, 'both')
      },
      {
        key: 'pr-ledger',
        label: t('invoices.prLedger'),
        icon: <Printer className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />,
        onClick: () => void handlePrint(inv, 'ledger')
      },
      {
        key: 'pr-invoice',
        label: t('invoices.prInvoice'),
        icon: <Printer className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />,
        onClick: () => void handlePrint(inv, 'invoice')
      },
      {
        key: 'pr-both',
        label: t('invoices.prBoth'),
        icon: <Printer className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />,
        onClick: () => void handlePrint(inv, 'both')
      },
      ...(inv.status !== 'CANCELLED'
        ? [
            {
              key: 'edit',
              label: t('invoices.edit'),
              icon: <Pencil className="w-3.5 h-3.5 text-muted-foreground" aria-hidden="true" />,
              onClick: () => {
                setActiveInvoiceId(null);
                setEditingInvoiceId(inv.id);
              }
            }
          ]
        : []),
      {
        key: 'delete',
        label: t('invoices.delete'),
        icon: <Trash2 className="w-3.5 h-3.5 text-destructive" aria-hidden="true" />,
        onClick: () => handleDelete(inv)
      },
      ...(inv.status === 'FINALIZED' && outstanding > 0 && onOpenPaymentModal
        ? [
            {
              key: 'collect',
              label: t('invoices.collect'),
              icon: <span className="w-3.5 text-center font-mono font-bold" aria-hidden="true">₹</span>,
              onClick: () => onOpenPaymentModal(inv.id)
            }
          ]
        : [])
    ];
  };

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <PageHeader
        title={t('invoices.title')}
        subtitle={t('invoices.subtitle')}
        actions={
          <>
            <SearchInput
              icon={<Search className="w-4 h-4" />}
              type="text"
              placeholder={t('invoices.searchPh')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <div className="flex items-center border border-input rounded-md bg-card p-0.5 text-xs font-mono">
              {(['ALL', 'FINALIZED', 'DRAFT', 'CANCELLED'] as const).map((st) => (
                <button
                  key={st}
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1 rounded transition-colors ${
                    statusFilter === st
                      ? 'bg-primary text-primary-foreground font-semibold'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
            {onNavigateToBilling && (
              <Button variant="primary" size="md" onClick={onNavigateToBilling}>
                {t('invoices.create')}
              </Button>
            )}
          </>
        }
      />

      {/* Invoices Table */}
      <TableShell>
        <div className="overflow-x-auto">
          <Table className="text-left border-collapse">
            <caption className="sr-only">{t('invoices.caption')}</caption>
            <THead>
              <TR className="hover:bg-transparent">
                <TH scope="col" className="w-8" />
                <TH scope="col" className="py-3">{t('invoices.thNumber')}</TH>
                <TH scope="col">{t('invoices.thDate')}</TH>
                <TH scope="col">{t('invoices.thCustomer')}</TH>
                <TH scope="col">{t('invoices.thStatus')}</TH>
                <TH scope="col" className="text-right">{t('invoices.thGrand')}</TH>
                <TH scope="col" className="text-right">{t('invoices.thPaid')}</TH>
                <TH scope="col" className="text-right">{t('invoices.thOutstanding')}</TH>
                <TH scope="col" className="text-right px-4">{t('invoices.thActions')}</TH>
              </TR>
            </THead>
            <TBody>
              {filteredInvoices.length === 0 ? (
                <tr>
                  <TD colSpan={9} className="py-8 text-center text-muted-foreground">
                    {t('invoices.empty')}
                  </TD>
                </tr>
              ) : (
                filteredInvoices.map((inv) => {
                  const { totalPaid, outstanding } = getInvoiceOutstanding(inv.id);
                  const statusVariant = {
                    DRAFT: 'warning' as const,
                    FINALIZED: 'success' as const,
                    CANCELLED: 'danger' as const
                  };
                  const expanded = expandedInvoiceId === inv.id;
                  const detail = expanded ? challanDetailFor(inv) : null;

                  return (
                    <Fragment key={inv.id}>
                      <TR
                        className="group cursor-pointer"
                        onClick={() => setActiveInvoiceId(inv.id)}
                      >
                        <TD
                          className="text-center"
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedInvoiceId(expanded ? null : inv.id);
                          }}
                        >
                          <button
                            type="button"
                            aria-label={t('invoices.expand')}
                            aria-expanded={expanded}
                            title={t('invoices.expand')}
                            className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                          >
                            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                          </button>
                        </TD>
                        <TD className="font-mono font-bold group-hover:text-foreground">
                          {invoiceDisplayNumber(inv)}
                        </TD>

                      <TD className="font-mono text-muted-foreground text-[11px]">
                        {formatDateDMY(inv.invoice_date)}
                      </TD>

                      <TD>
                        <div className="font-semibold text-foreground">
                          {inv.customer_snapshot.customer_name}
                        </div>
                        <div className="text-[10px] font-mono text-muted-foreground">
                          GST: {inv.customer_snapshot.gst_number || 'Unregistered'}
                        </div>
                      </TD>

                      <TD>
                        <Badge variant={statusVariant[inv.status]}>{inv.status}</Badge>
                      </TD>

                      <TD className="text-right font-mono font-bold">
                        <div>{formatINR(inv.grand_total)}</div>
                        {invoiceDiscountAmount(inv) > 0 && (
                          <div className="text-[10px] font-normal text-muted-foreground">
                            Pay {formatINR(invoiceNetPayable(inv))} ({inv.discount_percent ?? 0}% off)
                          </div>
                        )}
                      </TD>

                      <TD className="text-right font-mono text-emerald-800 dark:text-emerald-300">
                        {formatINR(totalPaid)}
                      </TD>

                      <TD className="text-right font-mono font-bold">
                        <span
                          className={
                            inv.status === 'CANCELLED'
                              ? 'text-muted-foreground line-through'
                              : outstanding > 0
                              ? 'text-amber-800 dark:text-amber-300'
                              : 'text-emerald-800 dark:text-emerald-300'
                          }
                        >
                          {formatINR(outstanding)}
                        </span>
                      </TD>

                      <TD className="text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            variant="secondary"
                            size="icon"
                            onClick={() => setActiveInvoiceId(inv.id)}
                            title={t('invoices.view')}
                            aria-label={t('invoices.view')}
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </Button>

                          <InvoiceActionsCell
                            menuLabel={t('invoices.actionsMenu')}
                            items={menuItemsFor(inv, outstanding)}
                          />
                        </div>
                      </TD>
                      </TR>

                      {/* Expanded row: every challan that shaped this bill,
                          grouped per challan — same reading rules as the
                          printed ledger (merged Date/Challan/Type cells,
                          returns lead with −). */}
                      {expanded && detail && (
                        <TR className="bg-muted/40">
                          <TD colSpan={9} className="p-0">
                            <div className="px-4 py-3">
                              <div className="overflow-x-auto">
                                <Table className="text-left border-collapse">
                                  <caption className="sr-only">{t('invoices.expand')}</caption>
                                  <THead>
                                    <TR className="hover:bg-transparent">
                                      <TH scope="col">{t('invoices.expChallan')}</TH>
                                      <TH scope="col">{t('invoices.expDate')}</TH>
                                      <TH scope="col">{t('invoices.expType')}</TH>
                                      <TH scope="col">{t('invoices.expProduct')}</TH>
                                      <TH scope="col" className="text-right">{t('invoices.expQty')}</TH>
                                      <TH scope="col" className="text-right">{t('invoices.expWeight')}</TH>
                                    </TR>
                                  </THead>
                                  <TBody>
                                    {detail.groups.map((g) => {
                                      const head = g.rows[0];
                                      return (
                                        <Fragment key={g.key}>
                                          <TR>
                                            <TD rowSpan={g.rows.length} className="font-mono text-[11px] font-semibold align-top">
                                              {head.challanRef}
                                              {head.broughtForward && (
                                                <span className="block text-[10px] font-normal text-muted-foreground">
                                                  {t('invoices.expBroughtForward')}
                                                </span>
                                              )}
                                            </TD>
                                            <TD rowSpan={g.rows.length} className="font-mono text-[11px] text-muted-foreground align-top">
                                              {formatDateDMY(head.date)}
                                            </TD>
                                            <TD rowSpan={g.rows.length} className="align-top">
                                              <Badge variant={head.kind === 'RETURN' ? 'warning' : 'success'} size="sm">
                                                {head.kind === 'RETURN' ? t('invoices.expReturn') : t('invoices.expDelivery')}
                                              </Badge>
                                            </TD>
                                            <TD>
                                              <div className="font-semibold">{head.productName}</div>
                                            </TD>
                                            <TD className="text-right font-mono font-bold whitespace-nowrap">
                                              <QuantityCell
                                                qty={head.quantity}
                                                unit={head.unitCode}
                                                box={head.boxPcs}
                                                prefix={head.kind === 'RETURN' ? '− ' : ''}
                                              />
                                            </TD>
                                            <TD className="text-right font-mono text-[11px] whitespace-nowrap">
                                              {head.weightKg !== null ? `${head.kind === 'RETURN' ? '− ' : ''}${head.weightKg}` : '—'}
                                            </TD>
                                          </TR>
                                          {g.rows.slice(1).map((r, idx) => (
                                            <TR key={`${g.key}-${idx}`}>
                                              <TD>
                                                <div className="font-semibold">{r.productName}</div>
                                              </TD>
                                              <TD className="text-right font-mono font-bold whitespace-nowrap">
                                                <QuantityCell
                                                  qty={r.quantity}
                                                  unit={r.unitCode}
                                                  box={r.boxPcs}
                                                  prefix={r.kind === 'RETURN' ? '− ' : ''}
                                                />
                                              </TD>
                                              <TD className="text-right font-mono text-[11px] whitespace-nowrap">
                                                {r.weightKg !== null ? `${r.kind === 'RETURN' ? '− ' : ''}${r.weightKg}` : '—'}
                                              </TD>
                                            </TR>
                                          ))}
                                        </Fragment>
                                      );
                                    })}
                                  </TBody>
                                </Table>
                              </div>
                              {/* Per-product net: what this bill actually charged for. */}
                              {detail.model.summaries.length > 0 && (
                                <div className="mt-2 font-mono text-[11px] text-muted-foreground">
                                  <span className="uppercase tracking-wide text-[10px] font-semibold">
                                    {t('invoices.expNetCaption')}:{' '}
                                  </span>
                                  {detail.model.summaries.map((sm) => (
                                    <span key={sm.productId} className="inline-block mr-4">
                                      {sm.productName}: {t('invoices.expDelivered')} {inlineQty(sm.deliveredQty, sm.unitCode, sm.boxPcs)} • {t('invoices.expReturned')} {inlineQty(sm.returnedQty, sm.unitCode, sm.boxPcs)} • {t('invoices.expNet')} {inlineQty(sm.netQty, sm.unitCode, sm.boxPcs)}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          </TD>
                        </TR>
                      )}
                    </Fragment>
                  );
                })
              )}
            </TBody>
          </Table>
        </div>
      </TableShell>

      {/* Invoice Full Detail & Printable View Modal */}
      {activeInvoice && (
        <Modal
          isOpen={Boolean(activeInvoiceId)}
          onClose={() => setActiveInvoiceId(null)}
          title={t('invoices.modalTitle', { number: invoiceDisplayNumber(activeInvoice) })}
          subtitle={t('invoices.modalSubtitle', { name: activeInvoice.customer_snapshot.customer_name })}
          maxWidth="full"
        >
          <InvoicePrintView
            invoice={activeInvoice}
            items={activeItems}
            payments={activePayments}
            allocations={activeAllocations}
            onClose={() => setActiveInvoiceId(null)}
            onFinalize={() => handleFinalize(activeInvoice.id)}
            onCancel={(reason) => handleCancel(activeInvoice.id, reason)}
            onEdit={
              activeInvoice.status !== 'CANCELLED'
                ? () => {
                    setEditingInvoiceId(activeInvoice.id);
                    setActiveInvoiceId(null);
                  }
                : undefined
            }
            onDelete={() => handleDelete(activeInvoice)}
            onOpenPayment={
              onOpenPaymentModal
                ? () => {
                    const id = activeInvoice.id;
                    setActiveInvoiceId(null);
                    onOpenPaymentModal(id);
                  }
                : undefined
            }
          />
        </Modal>
      )}

      {/* Invoice editor — the number is frozen; only content changes. */}
      {editingInvoiceId && invoices[editingInvoiceId] && (
        <Modal
          isOpen={Boolean(editingInvoiceId)}
          onClose={() => setEditingInvoiceId(null)}
          title={t('invoices.editTitle', { number: invoiceDisplayNumber(invoices[editingInvoiceId]) })}
          subtitle={invoices[editingInvoiceId].customer_snapshot.customer_name}
          maxWidth="4xl"
        >
          <InvoiceEditModal
            invoice={invoices[editingInvoiceId]}
            items={Object.values(invoiceItems).filter((i) => i.invoice_id === editingInvoiceId)}
            allocations={Object.values(invoiceAllocations).filter(
              (a) => a.invoice_id === editingInvoiceId
            )}
            onClose={() => setEditingInvoiceId(null)}
          />
        </Modal>
      )}
    </div>
  );
};
