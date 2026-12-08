import React, { useEffect, useState } from 'react';
import { useAccountingStore } from '../store/accountingStore';
import { PaymentMethod } from '../types/database';
import { formatINR, roundCurrency, kolkataCalendarDay, allocateBulkAmount, formatDateDMY } from '../utils/calculations';
import { invoiceDisplayNumber } from '../utils/invoiceNumber';
import {
  Layers,
  Search,
  AlertCircle
} from 'lucide-react';
import { Modal } from '../components/common/Modal';
import { ReasonPromptModal } from '../components/common/ReasonPromptModal';
import { Badge } from '../components/common/Badge';
import { Alert, Button, Input, DateInput, Label, PageHeader, SearchInput, Select, TableShell, Table, THead, TBody, TR, TH, TD } from '../components/ui';
import { useT } from '../i18n';

interface PaymentsViewProps {
  initialInvoiceId?: string | null;
  onOpenInvoice?: (invoiceId: string) => void;
}

// Payment recording is BULK-FIRST (the only path): money arrives as one
// milestone and is spread across the customer's selected bills oldest-first.
// The per-invoice Collect shortcut opens this same modal with that bill
// pre-ticked. Single-bill entry is just a bulk receipt of one.
export const PaymentsView: React.FC<PaymentsViewProps> = ({
  initialInvoiceId = null,
  onOpenInvoice
}) => {
  const { t } = useT();
  const {
    invoicePayments,
    invoices,
    customers,
    createBulkInvoicePayment,
    cancelInvoicePayment,
    getInvoiceOutstanding
  } = useAccountingStore();

  const [searchQuery, setSearchQuery] = useState('');
  const [isBulkOpen, setIsBulkOpen] = useState(false);
  const [bulkError, setBulkError] = useState('');
  // Payment awaiting a reversal reason (window.prompt is unsupported in Electron).
  const [cancelPaymentId, setCancelPaymentId] = useState<string | null>(null);

  // Bulk form state
  const [bulkCustomerId, setBulkCustomerId] = useState('');
  const [bulkSelected, setBulkSelected] = useState<Set<string>>(new Set());
  const [bulkAmount, setBulkAmount] = useState<number>(0);
  const [bulkMethod, setBulkMethod] = useState<PaymentMethod>('BANK_TRANSFER');
  const [bulkDate, setBulkDate] = useState(kolkataCalendarDay(new Date()));
  const [bulkReference, setBulkReference] = useState('');
  const [bulkNotes, setBulkNotes] = useState('');

  const finalizedInvoicesWithOutstanding = Object.values(invoices).filter((i) => {
    if (i.status !== 'FINALIZED') return false;
    const { outstanding } = getInvoiceOutstanding(i.id);
    return outstanding > 0;
  });

  // Settlement order everywhere in the bulk flow: oldest bill first (by
  // date, then number) — the order a collector closes them in.
  const byOldestFirst = (a: (typeof invoices)[string], b: (typeof invoices)[string]) =>
    a.invoice_date.slice(0, 10).localeCompare(b.invoice_date.slice(0, 10)) ||
    a.invoice_number.localeCompare(b.invoice_number, undefined, { numeric: true });

  const customersWithDues = Object.values(customers).filter(
    (c) => c.is_active && finalizedInvoicesWithOutstanding.some((i) => i.customer_id === c.id)
  );
  const bulkBills = bulkCustomerId
    ? finalizedInvoicesWithOutstanding.filter((i) => i.customer_id === bulkCustomerId).sort(byOldestFirst)
    : [];
  const bulkSelectedTotal = roundCurrency(
    bulkBills
      .filter((i) => bulkSelected.has(i.id))
      .reduce((s, i) => roundCurrency(s + getInvoiceOutstanding(i.id).outstanding), 0)
  );
  // Same FIFO math the store applies on save, so the preview is the truth.
  const bulkAllocation = allocateBulkAmount(
    bulkBills
      .filter((i) => bulkSelected.has(i.id))
      .map((i) => ({ id: i.id, outstanding: getInvoiceOutstanding(i.id).outstanding })),
    Number(bulkAmount)
  );

  const prefillReferenceAndNotes = () => {
    setBulkReference(`REF-${Math.floor(100000 + Math.random() * 900000)}`);
    setBulkNotes('Bulk receipt remittance');
  };

  const handleOpenBulk = () => {
    setBulkError('');
    setBulkCustomerId('');
    setBulkSelected(new Set());
    setBulkAmount(0);
    setBulkMethod('BANK_TRANSFER');
    setBulkDate(kolkataCalendarDay(new Date()));
    prefillReferenceAndNotes();
    setIsBulkOpen(true);
  };

  // Collect shortcut (Invoices kebab → Collect): open the bulk modal with
  // THIS bill's customer preselected and the bill pre-ticked, amount =
  // its outstanding. Re-fires when the shortcut is used while this view
  // is already mounted.
  useEffect(() => {
    if (!initialInvoiceId) return;
    const inv = useAccountingStore.getState().invoices[initialInvoiceId];
    if (!inv || inv.status !== 'FINALIZED') return;
    const { outstanding } = getInvoiceOutstanding(initialInvoiceId);
    setBulkError('');
    setBulkCustomerId(inv.customer_id);
    setBulkSelected(outstanding > 0 ? new Set([initialInvoiceId]) : new Set());
    setBulkAmount(outstanding > 0 ? outstanding : 0);
    setBulkMethod('BANK_TRANSFER');
    setBulkDate(kolkataCalendarDay(new Date()));
    prefillReferenceAndNotes();
    setIsBulkOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialInvoiceId]);

  const handleBulkCustomer = (customerId: string) => {
    setBulkCustomerId(customerId);
    setBulkSelected(new Set());
    setBulkAmount(0);
    setBulkError('');
  };

  // Ticking a bill re-syncs the amount toward the selected total — the
  // common case is "receive exactly what these bills total"; type it down
  // for a short receipt and the next unpaid bill takes the remainder.
  const handleBulkToggle = (invId: string, outstanding: number) => {
    const removing = bulkSelected.has(invId);
    setBulkSelected((prev) => {
      const next = new Set(prev);
      if (removing) next.delete(invId);
      else next.add(invId);
      return next;
    });
    setBulkAmount((prev) => roundCurrency(removing ? prev - outstanding : prev + outstanding));
  };

  const handleBulkAll = () => {
    setBulkSelected(new Set(bulkBills.map((i) => i.id)));
    setBulkAmount(bulkSelectedTotal);
  };

  const handleBulkNone = () => {
    setBulkSelected(new Set());
    setBulkAmount(0);
  };

  const handleSaveBulkPayment = (e: React.FormEvent) => {
    e.preventDefault();
    setBulkError('');
    if (!bulkCustomerId) {
      setBulkError(t('payments.bulkErrNoCustomer'));
      return;
    }
    if (bulkSelected.size === 0) {
      setBulkError(t('payments.bulkErrNoInvoices'));
      return;
    }
    const res = createBulkInvoicePayment({
      customerId: bulkCustomerId,
      invoiceIds: [...bulkSelected],
      amount: Number(bulkAmount),
      paymentMethod: bulkMethod,
      referenceNumber: bulkReference.trim(),
      notes: bulkNotes.trim(),
      paymentDate: new Date(bulkDate).toISOString()
    });
    if (!res.success) {
      setBulkError(res.error || t('payments.errFailed'));
    } else {
      setIsBulkOpen(false);
    }
  };

  const handleCancelPayment = (paymentId: string) => {
    setCancelPaymentId(paymentId);
  };

  const confirmCancelPayment = (reason: string) => {
    if (!cancelPaymentId) return;
    const result = cancelInvoicePayment(cancelPaymentId, reason);
    if (!result.success) {
      window.alert(result.error || t('payments.errFailed'));
    }
  };

  const allPayments = Object.values(invoicePayments).sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );

  const filteredPayments = allPayments.filter((p) => {
    const inv = invoices[p.invoice_id];
    const q = searchQuery.toLowerCase();
    return (
      p.reference_number.toLowerCase().includes(q) ||
      (inv && invoiceDisplayNumber(inv).toLowerCase().includes(q)) ||
      (inv && inv.customer_snapshot.customer_name.toLowerCase().includes(q))
    );
  });

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <PageHeader
        title={t('payments.title')}
        actions={
          <>
            <SearchInput
              icon={<Search className="w-4 h-4" />}
              type="text"
              placeholder={t('payments.searchPh')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <Button variant="primary" size="md" onClick={handleOpenBulk}>
              <Layers className="w-3.5 h-3.5" />
              <span>{t('payments.bulk')}</span>
            </Button>
          </>
        }
      />

      {/* Payments Register Table */}
      <TableShell>
        <div className="overflow-x-auto">
          <Table className="text-left border-collapse">
            <caption className="sr-only">{t('payments.caption')}</caption>
            <THead>
              <TR className="hover:bg-transparent">
                <TH scope="col">{t('payments.thDate')}</TH>
                <TH scope="col">{t('payments.thInvoice')}</TH>
                <TH scope="col">{t('payments.thCustomer')}</TH>
                <TH scope="col">{t('payments.thMethod')}</TH>
                <TH scope="col">{t('payments.thRef')}</TH>
                <TH scope="col" className="text-right">{t('payments.thAmount')}</TH>
                <TH scope="col" className="text-center">{t('payments.thStatus')}</TH>
                <TH scope="col" className="text-right px-4">{t('payments.thActions')}</TH>
              </TR>
            </THead>
            <TBody>
              {filteredPayments.length === 0 ? (
                <tr>
                  <TD colSpan={8} className="py-8 text-center text-muted-foreground">
                    {t('payments.empty')}
                  </TD>
                </tr>
              ) : (
                filteredPayments.map((pay) => {
                  const inv = invoices[pay.invoice_id];
                  const isCancelled = pay.status === 'CANCELLED';

                  return (
                    <TR key={pay.id} className="font-mono text-[11px]">
                      <TD className="text-muted-foreground">
                        {formatDateDMY(pay.payment_date)}
                      </TD>

                      <TD className="font-semibold">
                        {inv ? (
                          <button
                            onClick={() => onOpenInvoice && onOpenInvoice(inv.id)}
                            className="hover:underline flex items-center gap-1 text-foreground font-bold"
                          >
                            <span>{invoiceDisplayNumber(inv)}</span>
                          </button>
                        ) : (
                          t('payments.unknownInvoice')
                        )}
                      </TD>

                      <TD className="font-sans">
                        {inv?.customer_snapshot?.customer_name || t('common.na')}
                      </TD>

                      <TD>
                        <Badge variant="neutral">{pay.payment_method}</Badge>
                      </TD>

                      <TD className="text-muted-foreground">
                        <div>{pay.reference_number || t('common.na')}</div>
                        {pay.notes && <div className="text-[10px] text-muted-foreground truncate max-w-xs">{pay.notes}</div>}
                      </TD>

                      <TD className="text-right font-bold text-emerald-800 dark:text-emerald-300">
                        <span className={isCancelled ? 'line-through text-muted-foreground' : ''}>
                          {formatINR(pay.amount)}
                        </span>
                      </TD>

                      <TD className="text-center">
                        <Badge variant={isCancelled ? 'danger' : 'success'}>
                          {pay.status}
                        </Badge>
                      </TD>

                      <TD className="text-right">
                        {!isCancelled && (
                          <Button variant="ghost" size="sm" onClick={() => handleCancelPayment(pay.id)} title={t('payments.cancelTitle')}>
                            {t('payments.cancelBtn')}
                          </Button>
                        )}
                      </TD>
                    </TR>
                  );
                })
              )}
            </TBody>
          </Table>
        </div>
      </TableShell>

      {/* Bulk Collection Modal — one receipt amount across several bills */}
      <Modal
        isOpen={isBulkOpen}
        onClose={() => setIsBulkOpen(false)}
        title={t('payments.bulkTitle')}
        subtitle={t('payments.bulkSubtitle')}
        maxWidth="lg"
      >
        <form onSubmit={handleSaveBulkPayment} className="space-y-4 text-xs">
          {bulkError && (
            <Alert tone="destructive">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{bulkError}</span>
              </div>
            </Alert>
          )}

          <div>
            <Label className="block mb-1">{t('payments.bulkCustomer')}</Label>
            <Select
              value={bulkCustomerId}
              onChange={(e) => handleBulkCustomer(e.target.value)}
              className="w-full font-mono"
            >
              <option value="">{t('payments.bulkChooseCustomer')}</option>
              {customersWithDues.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.customer_number} • {c.customer_name}
                </option>
              ))}
            </Select>
          </div>

          {bulkCustomerId && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <Label>{t('payments.bulkBills')}</Label>
                <div className="flex gap-1">
                  <Button type="button" variant="ghost" size="sm" onClick={handleBulkAll}>
                    {t('payments.bulkSelectAll')}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={handleBulkNone}>
                    {t('payments.bulkClear')}
                  </Button>
                </div>
              </div>
              <div className="border border-border rounded max-h-56 overflow-y-auto divide-y divide-border">
                {bulkBills.length === 0 ? (
                  <div className="py-6 text-center text-muted-foreground">{t('payments.bulkNoBills')}</div>
                ) : (
                  bulkBills.map((inv) => {
                    const { outstanding } = getInvoiceOutstanding(inv.id);
                    return (
                      <label
                        key={inv.id}
                        className="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-muted/50"
                      >
                        <input
                          type="checkbox"
                          checked={bulkSelected.has(inv.id)}
                          onChange={() => handleBulkToggle(inv.id, outstanding)}
                          className="w-4 h-4 accent-emerald-600"
                        />
                        <span className="font-mono font-bold">{invoiceDisplayNumber(inv)}</span>
                        <span className="text-muted-foreground">
                          {formatDateDMY(inv.invoice_date)}
                        </span>
                        <span className="ml-auto font-mono font-semibold text-amber-800 dark:text-amber-300">
                          {formatINR(outstanding)}
                        </span>
                      </label>
                    );
                  })
                )}
              </div>
              <div className="mt-2 font-mono text-[11px] text-right">
                <span className="text-muted-foreground">{t('payments.bulkSelectedTotal')}: </span>
                <span className="font-bold text-foreground">{formatINR(bulkSelectedTotal)}</span>
              </div>
            </div>
          )}

          {bulkSelected.size > 0 && bulkAllocation.length > 0 && (
            <div className="p-3 bg-muted border border-border rounded font-mono text-[11px] space-y-1">
              <div className="text-muted-foreground">{t('payments.bulkAllocation')}</div>
              {bulkAllocation.map((a) => (
                <div key={a.id} className="flex items-center justify-between">
                  <span>#{invoiceDisplayNumber(invoices[a.id])}</span>
                  <span className="flex items-center gap-2">
                    {formatINR(a.amount)}
                    <Badge variant={a.fullySettled ? 'success' : 'neutral'}>
                      {a.fullySettled ? t('payments.bulkClosed') : t('payments.bulkPartial')}
                    </Badge>
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="block mb-1">{t('payments.bulkAmount')}</Label>
              <Input
                type="number"
                step="0.01"
                min="0"
                max={bulkSelectedTotal || undefined}
                required
                value={bulkAmount}
                onChange={(e) => setBulkAmount(Number(e.target.value))}
                className="w-full font-mono font-bold"
              />
              <span className="text-[10px] text-muted-foreground">{t('payments.bulkShortfall')}</span>
            </div>

            <div>
              <Label className="block mb-1">{t('payments.method')}</Label>
              <Select
                value={bulkMethod}
                onChange={(e) => setBulkMethod(e.target.value as PaymentMethod)}
                className="w-full font-mono"
              >
                <option value="BANK_TRANSFER">BANK TRANSFER (NEFT/RTGS)</option>
                <option value="UPI">UPI (Unified Payments Interface)</option>
                <option value="CHEQUE">CHEQUE</option>
                <option value="CASH">CASH</option>
                <option value="OTHER">OTHER</option>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="block mb-1">{t('payments.receiptDate')}</Label>
              <DateInput
                value={bulkDate}
                onChange={setBulkDate}
                className="w-full font-mono"
                ariaLabel="Receipt date"
              />
            </div>

            <div>
              <Label className="block mb-1">{t('payments.refLabel')}</Label>
              <Input
                type="text"
                required
                value={bulkReference}
                onChange={(e) => setBulkReference(e.target.value)}
                className="w-full font-mono"
                placeholder={t('payments.refPh')}
              />
            </div>
          </div>

          <div>
            <Label className="block mb-1">{t('payments.notes')}</Label>
            <Input
              type="text"
              value={bulkNotes}
              onChange={(e) => setBulkNotes(e.target.value)}
              className="w-full"
              placeholder={t('payments.notesPh')}
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button type="button" variant="secondary" size="sm" onClick={() => setIsBulkOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm">
              {t('payments.post')}
            </Button>
          </div>
        </form>
      </Modal>

      <ReasonPromptModal
        isOpen={cancelPaymentId !== null}
        title={t('payments.cancelTitle')}
        prompt={t('payments.reverseReason')}
        confirmLabel={t('payments.cancelConfirm')}
        onClose={() => setCancelPaymentId(null)}
        onConfirm={confirmCancelPayment}
      />
    </div>
  );
};
