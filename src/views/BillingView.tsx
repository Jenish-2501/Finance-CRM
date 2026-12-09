import React, { Fragment, useEffect, useState } from 'react';
import { useAccountingStore } from '../store/accountingStore';
import { formatINR, roundCurrency, calculateInvoiceTotals, calculateLineItemFinancials, getFyForDate, getCustomerStateCode, kolkataCalendarDay, formatDateDMY } from '../utils/calculations';
import { resolveDiscountInput, applyInvoiceDiscount } from '../utils/invoiceDiscount';
import { allocateFirmQuantities, isWeightUnit } from '../utils/firmSplit';
import { selectableCustomers } from '../utils/customerStatus';
import {
  CheckCircle,
  AlertCircle,
  Building,
  Calendar,
  Printer
} from 'lucide-react';
import { Badge } from '../components/common/Badge';
import { PageHeader, Alert, Button, Card, Input, DateInput, Label, TableShell, Table, THead, TBody, TR, TH, TD, Textarea } from '../components/ui';
import { CustomerPicker, firstCustomerId } from '../components/common/CustomerPicker';
import { QuantityCell } from '../components/common/QuantityCell';
import { useT } from '../i18n';

// Billing period survives switching tabs: saved locally on every change and
// restored when the wizard mounts again.
const BILLING_PERIOD_KEY = 'acculedger-billing-period';
interface SavedBillingPeriod { from: string; to: string }
const readSavedBillingPeriod = (): SavedBillingPeriod => {
  const fallback: SavedBillingPeriod = { from: '2026-01-01', to: kolkataCalendarDay(new Date()) };
  try {
    const raw = window.localStorage.getItem(BILLING_PERIOD_KEY);
    if (!raw) return fallback;
    const saved = JSON.parse(raw) as Partial<SavedBillingPeriod>;
    const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
    return {
      from: isDay(saved.from) ? saved.from : fallback.from,
      to: isDay(saved.to) ? saved.to : fallback.to
    };
  } catch {
    return fallback;
  }
};

interface BillingViewProps {
  initialCustomerId?: string;
  /** openPreview: also open the print preview (print icon path). */
  onInvoiceCreated: (invoiceId: string, openPreview?: boolean) => void;
}

// Challan-based period billing: pick a from/to window and the invoice is
// generated on the NET of every delivery and return challan inside it
// (500 PCS delivered - 200 PCS returned = 300 PCS billed). Returns never
// touch money directly — they reduce the bill. The invoice's allocations
// link both kinds of challan, so the per-invoice ledger document is
// reproducible forever (Invoices view: Download/Print Ledger).
export const BillingView: React.FC<BillingViewProps> = ({
  initialCustomerId = 'cust-1',
  onInvoiceCreated
}) => {
  const { t } = useT();
  const {
    customers,
    invoices,
    invoiceAllocations,
    customerInventoryMovements,
    businessSettings,
    invoiceSeries,
    previewPeriodNetting,
    createInvoiceFromPeriod,
    createInvoicesForFirms
  } = useAccountingStore();

  const [selectedCustomerId, setSelectedCustomerId] = useState<string>(initialCustomerId);
  // Fall back to the first real customer when the incoming id is gone
  // (e.g. seed-only 'cust-1' in a live database).
  const pickerCustomers = selectableCustomers(
    customers, customerInventoryMovements, invoiceAllocations, invoices
  );
  const effectiveCustomerId = firstCustomerId(pickerCustomers, selectedCustomerId);
  const [billingPeriodStart, setBillingPeriodStart] = useState(() => readSavedBillingPeriod().from);
  const [billingPeriodEnd, setBillingPeriodEnd] = useState(() => readSavedBillingPeriod().to);
  useEffect(() => {
    try {
      window.localStorage.setItem(
        BILLING_PERIOD_KEY,
        JSON.stringify({ from: billingPeriodStart, to: billingPeriodEnd })
      );
    } catch {
      // Private browsing / storage disabled must not block billing.
    }
  }, [billingPeriodStart, billingPeriodEnd]);
  const [otherCharges, setOtherCharges] = useState(0);
  // Whole-bill concession, entered either as a percentage or as rupees. The
  // last field touched is the source of truth; the other one is derived.
  const [discountInput, setDiscountInput] = useState(0);
  const [discountMode, setDiscountMode] = useState<'percent' | 'amount'>('percent');
  const [billingNotes, setBillingNotes] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(() => kolkataCalendarDay(new Date()));
  // Blank = auto next number; typed = reuse a gap left by a deleted invoice.
  const [invoiceNumberOverride, setInvoiceNumberOverride] = useState('');
  const [splitAcrossFirms, setSplitAcrossFirms] = useState(false);
  const [firmShares, setFirmShares] = useState<Record<string, number>>({});
  // Manual quantity overrides keyed by `${firmId}::${lineIndex}` — only used
  // when the percentage-based whole-unit split needs a human decision.
  const [firmQtyOverrides, setFirmQtyOverrides] = useState<Record<string, number>>({});
  const [isCreating, setIsCreating] = useState(false);
  const [isFinalizeImmediately, setIsFinalizeImmediately] = useState(true);
  // Cash sale: cash memo on its own CM series — zero GST, no tax invoice
  // number consumed. Lifecycle matches a GST invoice: the customer's payment
  // is collected afterwards from the Payments tab (in cash).
  const [cashSale, setCashSale] = useState(false);
  const [creationError, setCreationError] = useState('');

  const customer = customers[effectiveCustomerId];

  // Live netting for the selected customer + window. Products whose net is
  // zero or negative stay off the invoice — their unattached returns carry
  // forward to the next period automatically.
  const netting = previewPeriodNetting(effectiveCustomerId, billingPeriodStart, billingPeriodEnd);
  const billableLines = netting.billableLines;
  const unpriced = billableLines.filter((l) => !(l.rate > 0));

  // Live GST labels: total rate from settings, split equally into CGST/SGST.
  // A cash sale bills at rate 0 — estimates mirror that.
  const halfGstRate = businessSettings.default_gst_rate / 2;
  const estGstRate = cashSale ? 0 : businessSettings.default_gst_rate;

  // Pre-calculate invoice totals preview (mirrors the store's per-line math —
  // SAME calculateLineItemFinancials call, so the inclusive/exclusive price
  // mode and every rounding match the created invoice exactly).
  const estimatedTotals = calculateInvoiceTotals(
    billableLines.map((line) => {
      const fin = calculateLineItemFinancials(
        line.billQty,
        line.rate,
        0,
        estGstRate,
        0,
        businessSettings.state_code,
        customer ? getCustomerStateCode(customer) : '24',
        businessSettings.gst_price_mode
      );
      return {
        quantity: line.billQty,
        unit_price: line.rate,
        discount: 0,
        taxable_amount: fin.taxableAmount,
        cgst: fin.cgst,
        sgst: fin.sgst,
        igst: fin.igst
      };
    }),
    otherCharges
  );
  // Discount is on the pre-GST taxable value; GST is charged on what remains.
  const appliedDiscount = resolveDiscountInput(
    discountInput,
    discountMode,
    estimatedTotals.taxableAmount
  );
  const appliedDiscountPercent = appliedDiscount.percent;
  const estimatedDiscountAmount = appliedDiscount.amount;
  const discountedTotals = applyInvoiceDiscount(
    estimatedTotals,
    appliedDiscountPercent,
    estimatedDiscountAmount
  );
  const previewTotals = {
    ...estimatedTotals,
    taxableAmount: discountedTotals.taxableAmount,
    cgst: discountedTotals.cgst,
    sgst: discountedTotals.sgst,
    igst: discountedTotals.igst
  };
  const estimatedRawPayable = discountedTotals.grandTotal;
  const estimatedNetPayable = Math.round(estimatedRawPayable);
  const estimatedRoundAdjustment = roundCurrency(estimatedNetPayable - estimatedRawPayable);

  const handleGenerateInvoice = (openPreview = false) => {
    if (isCreating) return; // double-submit guard: one number per click
    setCreationError('');
    if (unpriced.length > 0) {
      setCreationError(
        t('billing.errMissingPrice', { products: unpriced.map((l) => l.productName).join(', ') })
      );
      return;
    }
    if (billableLines.length === 0) {
      setCreationError(t('billing.errNothingBillable'));
      return;
    }
    const manualNumber = invoiceNumberOverride.trim();
    if (manualNumber) {
      const fy = getFyForDate(new Date(`${invoiceDate}T12:00:00`).toISOString());
      if (Object.values(invoices).some((i) => i.fy === fy && i.invoice_number === manualNumber)) {
        setCreationError(`Invoice number ${manualNumber} already exists in FY ${fy}.`);
        return;
      }
    }
    setIsCreating(true);
    if (splitAcrossFirms) {
      if (groupFirms.length <= 1 || !splitReady) {
        setIsCreating(false);
        setCreationError(
          qtyIssues.length > 0
            ? `Firm quantities must total the net bill: ${qtyIssues.join('; ')}`
            : 'Firm shares must add up to 100%.'
        );
        return;
      }
      const splits = activeFirms
        .map((firm) => ({
          customerId: firm.id,
          items: netting.billableLines
            .map((l, index) => {
              const quantity = qtyFor(firm.id, index);
              // Each firm's ledger carries its own share of every challan.
              const ratio = l.billQty > 0 ? quantity / l.billQty : 0;
              const movementAllocations = [...l.broughtForwardChallans, ...l.challans]
                .map((c) => ({
                  movementId: c.movementId,
                  allocatedQuantity: roundCurrency(c.quantity * ratio)
                }))
                .filter((a) => a.allocatedQuantity > 0);
              return {
                productId: l.productId,
                unitId: l.billingUnitId,
                quantity,
                unitPrice: l.rate,
                movementAllocations
              };
            })
            .filter((i) => i.quantity > 0)
        }))
        .filter((split) => split.items.length > 0);
      const expectedQuantity = roundCurrency(
        netting.billableLines.reduce(
          (sum, l) => sum + (isWeightUnit(l.billingUnitCode) ? roundCurrency(l.billQty) : Math.round(l.billQty)),
          0
        )
      );
      const result = createInvoicesForFirms({
        splits,
        billingPeriodStart,
        billingPeriodEnd,
        otherCharges: Number(otherCharges) || 0,
        discountPercent: appliedDiscountPercent,
        discountAmount: estimatedDiscountAmount,
        discountFirmId: effectiveCustomerId,
        notes: billingNotes,
        status: isFinalizeImmediately ? 'FINALIZED' : 'DRAFT',
        invoiceDate: new Date(`${invoiceDate}T12:00:00`).toISOString(),
        documentType: cashSale ? 'CASH_MEMO' : 'GST_INVOICE',
        expectedQuantity
      });
      setIsCreating(false);
      if (!result.success || result.invoiceIds.length === 0) {
        setCreationError(result.error || 'Could not create firm invoices.');
      } else {
        onInvoiceCreated(result.invoiceIds[0], openPreview);
      }
      return;
    }
    const result = createInvoiceFromPeriod({
      customerId: effectiveCustomerId,
      periodStart: billingPeriodStart,
      periodEnd: billingPeriodEnd,
      otherCharges: Number(otherCharges) || 0,
      discountPercent: appliedDiscountPercent,
      discountAmount: estimatedDiscountAmount,
      notes: billingNotes,
      status: isFinalizeImmediately ? 'FINALIZED' : 'DRAFT',
      invoiceDate: new Date(`${invoiceDate}T12:00:00`).toISOString(),
      documentType: cashSale ? 'CASH_MEMO' : 'GST_INVOICE',
      invoiceNumber: manualNumber || undefined
    });
    setIsCreating(false);

    if (!result.success || !result.invoiceId) {
      setCreationError(result.error || 'Failed to generate invoice.');
    } else {
      onInvoiceCreated(result.invoiceId, openPreview);
    }
  };

  // Next number follows the invoice date's FY (backdated bills draw from that
  // FY). Cash sales show the next number of the FY's own CM series.
  const previewFy = getFyForDate(new Date(`${invoiceDate}T12:00:00`).toISOString());
  const previewSeries = Object.values(invoiceSeries).find((s) => s.fy === previewFy);
  const previewCmSeries = Object.values(invoiceSeries).find((s) => s.fy === `CM-${previewFy}`);
  const previewNext = cashSale
    ? `CM-${previewCmSeries?.next_number ?? 1}`
    : previewSeries
      ? previewSeries.next_number
      : businessSettings.invoice_start_number;
  // Live guard: a typed number is checked as it is typed, before generation.
  const typedInvoiceNumber = invoiceNumberOverride.trim();
  const duplicateInvoiceNumber =
    typedInvoiceNumber.length > 0 &&
    Object.values(invoices).some(
      (i) => i.fy === previewFy && i.invoice_number === typedInvoiceNumber
    );

  // Firms of the selected customer: the parent plus its child firm records.
  const groupFirms = [
    customers[effectiveCustomerId],
    ...Object.values(customers).filter(
      (c) => c.parent_customer_id === effectiveCustomerId && c.is_active
    )
  ].filter(Boolean);
  const shareTotal = roundCurrency(
    groupFirms.reduce((sum, firm) => sum + (firmShares[firm.id] ?? 0), 0)
  );
  // Whole-unit allocation for PCS/BOX; fractional only for KG/GRAM.
  const firmAllocations = allocateFirmQuantities(
    billableLines.map((l, index) => ({
      productId: l.productId, unitId: l.billingUnitId, unitCode: l.billingUnitCode,
      billQty: l.billQty
    })),
    groupFirms.map((firm) => ({ firmId: firm.id, share: firmShares[firm.id] ?? 0 }))
  );
  const qtyKey = (firmId: string, index: number) => `${firmId}::${index}`;
  const qtyFor = (firmId: string, index: number): number => {
    const override = firmQtyOverrides[qtyKey(firmId, index)];
    if (override !== undefined) return override;
    return firmAllocations.find((a) => a.firmId === firmId)?.quantities[index] ?? 0;
  };
  const activeFirms = groupFirms.filter((firm) => (firmShares[firm.id] ?? 0) > 0);
  const qtyIssues = billableLines
    .map((line, index) => {
      const expected = isWeightUnit(line.billingUnitCode)
        ? roundCurrency(line.billQty)
        : Math.round(line.billQty);
      const assigned = roundCurrency(
        activeFirms.reduce((sum, firm) => sum + qtyFor(firm.id, index), 0)
      );
      return Math.abs(assigned - expected) <= 0.01
        ? null
        : `${line.productName}: ${assigned} of ${expected} ${line.billingUnitCode}`;
    })
    .filter(Boolean) as string[];
  const splitReady =
    splitAcrossFirms &&
    groupFirms.length > 1 &&
    Math.abs(shareTotal - 100) < 0.01 &&
    qtyIssues.length === 0;

  useEffect(() => {
    const initial: Record<string, number> = {};
    for (const firm of groupFirms) initial[firm.id] = firm.id === effectiveCustomerId ? 100 : 0;
    setFirmShares(initial);
    setFirmQtyOverrides({});
  }, [effectiveCustomerId]); // eslint-disable-line react-hooks/exhaustive-deps

  // A different billing window means different lines — drop stale overrides.
  useEffect(() => setFirmQtyOverrides({}), [billingPeriodStart, billingPeriodEnd]);

  // Challan breakdown rows (brought-forward group first, then period challans).
  const challanRows = netting.lines.flatMap((line) => [
    ...line.broughtForwardChallans.map((c) => ({ ...c, productName: line.productName, broughtForward: true })),
    ...line.challans.map((c) => ({ ...c, productName: line.productName, broughtForward: false }))
  ]).sort((a, b) => a.date.localeCompare(b.date));
  // Every movement of the SAME challan shares one visual row: the Date /
  // Challan No. / Type cells span the challan's product rows, so the table
  // reads as "in this challan these products moved" instead of repeating
  // the header info on every line.
  type ChallanRow = (typeof challanRows)[number];
  const challanGroups: Array<{ key: string; rows: ChallanRow[] }> = [];
  for (const row of challanRows) {
    const key = `${row.challanRef}|${row.kind}`;
    const lastGroup = challanGroups[challanGroups.length - 1];
    if (lastGroup && lastGroup.key === key) {
      lastGroup.rows.push(row);
    } else {
      challanGroups.push({ key, rows: [row] });
    }
  }
  const hasExcluded = netting.excluded.length > 0;

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <PageHeader
        title={t('billing.title')}
        subtitle={t('billing.subtitle')}
        actions={
          <Badge variant="neutral" size="md">
            {t('billing.fyNext', { fy: previewFy, next: previewNext })}
          </Badge>
        }
      />

      {/* Customer Selection & Period Config */}
      <Card className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 p-4 text-xs shadow-2xs">
        <div>
          <Label className="mb-1 flex items-center gap-1.5">
            <Building className="w-3.5 h-3.5 text-muted-foreground" />
            {t('billing.customer')}
          </Label>
          <CustomerPicker
            value={effectiveCustomerId}
            onChange={(id) => setSelectedCustomerId(id)}
            customers={pickerCustomers}
          />
          <div className="text-[11px] font-mono text-muted-foreground mt-1">
            {t('billing.gstStateLine', { gstin: customer?.gst_number || t('common.na'), state: customer?.state ?? '', code: customer ? getCustomerStateCode(customer) : '—' })}
          </div>
        </div>

        <div>
          <Label className="mb-1 flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-muted-foreground" />
            {t('billing.period')}
          </Label>
          <div className="grid grid-cols-2 gap-2">
            <DateInput
              value={billingPeriodStart}
              onChange={setBillingPeriodStart}
              className="font-mono"
              ariaLabel="Billing period start"
            />
            <DateInput
              value={billingPeriodEnd}
              onChange={setBillingPeriodEnd}
              className="font-mono"
              ariaLabel="Billing period end"
            />
          </div>
          <div className="text-[11px] text-muted-foreground mt-1">
            {t('billing.periodNetsHint')}
          </div>
        </div>

        <div>
          <Label className="mb-1 flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-muted-foreground" />
            {t('billing.invoiceDate')}
          </Label>
          <DateInput
            value={invoiceDate}
            max={kolkataCalendarDay(new Date())}
            onChange={(iso) => iso && setInvoiceDate(iso)}
            className="w-full font-mono"
            ariaLabel="Invoice date"
          />
          <div className="text-[11px] text-muted-foreground mt-1">
            {t('billing.fyBackdate', { fy: previewFy })}
          </div>
          <div className="mt-2">
            <Label className="mb-1">Invoice Number (optional)</Label>
            <Input
              type="text"
              value={invoiceNumberOverride}
              disabled={splitAcrossFirms}
              onChange={(e) => setInvoiceNumberOverride(e.target.value)}
              placeholder={`Auto: ${previewNext}`}
              className={`w-full font-mono ${duplicateInvoiceNumber ? 'border-destructive focus:border-destructive' : ''}`}
              aria-invalid={duplicateInvoiceNumber}
            />
            {duplicateInvoiceNumber ? (
              <div className="mt-1 text-[10px] font-semibold text-destructive" role="alert">
                Invoice number {typedInvoiceNumber} already exists in FY {previewFy}. Choose another.
              </div>
            ) : (
              <div className="text-[10px] text-muted-foreground mt-0.5">
                Leave blank for the next in series, or type a missing number to reuse it.
              </div>
            )}
          </div>

          {groupFirms.length > 1 && (
            <div className="mt-2 border-t border-border pt-2">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={splitAcrossFirms}
                  onChange={(e) => setSplitAcrossFirms(e.target.checked)}
                />
                <span className="font-semibold text-foreground">Split invoice across firms</span>
              </label>
              {splitAcrossFirms && (
                <div className="mt-2 space-y-1">
                  {groupFirms.map((firm) => (
                    <div key={firm.id} className="border-b border-border/60 pb-1.5 last:border-b-0">
                      <div className="flex items-center gap-2">
                        <span className="flex-1 truncate text-[10px]">
                          {firm.firm_label ? `${firm.firm_label} — ` : ''}{firm.customer_name}
                          <span className="text-muted-foreground"> ({firm.gst_number || 'N/A'})</span>
                        </span>
                        <Input
                          type="number"
                          min="0"
                          max="100"
                          step="0.01"
                          value={firmShares[firm.id] ?? 0}
                          onChange={(e) => {
                            setFirmShares({ ...firmShares, [firm.id]: Number(e.target.value) });
                            setFirmQtyOverrides({});
                          }}
                          className="w-20 text-right font-mono"
                          aria-label={`Share for ${firm.customer_name}`}
                        />
                        <span className="text-[10px] text-muted-foreground">%</span>
                      </div>
                      {billableLines.length > 0 && (
                        <div className="mt-1 ml-3 space-y-0.5">
                          {billableLines.map((line, index) => (
                            <div key={`${line.productId}-${line.billingUnitId}`} className="flex items-center gap-2">
                              <span className="flex-1 truncate text-[10px] text-muted-foreground">
                                {line.productName} ({line.billingUnitCode})
                              </span>
                              <Input
                                type="number"
                                min="0"
                                step={isWeightUnit(line.billingUnitCode) ? '0.01' : '1'}
                                value={qtyFor(firm.id, index)}
                                onChange={(e) =>
                                  setFirmQtyOverrides({
                                    ...firmQtyOverrides,
                                    [qtyKey(firm.id, index)]: Number(e.target.value)
                                  })
                                }
                                className="w-20 text-right font-mono"
                                aria-label={`Quantity for ${firm.customer_name} — ${line.productName}`}
                              />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                  <div className={`text-[10px] font-semibold ${splitReady ? 'text-emerald-700' : 'text-destructive'}`}>
                    Total: {shareTotal.toFixed(2)}% {Math.abs(shareTotal - 100) < 0.01 ? '✓' : '— must be 100%'}
                  </div>
                  {qtyIssues.length > 0 && (
                    <div className="text-[10px] font-semibold text-destructive" role="alert">
                      Quantities must total the net bill: {qtyIssues.join('; ')}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <div>
          <Label className="mb-1">{t('billing.genStatus')}</Label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={cashSale}
              onChange={(e) => setCashSale(e.target.checked)}
            />
            <span className="font-semibold text-foreground">{t('billing.cashSale')}</span>
          </label>
          {/* Cash memos share the GST invoice lifecycle: same status choice,
              payment collected afterwards from the Payments tab (in cash). */}
          <div className="flex items-center gap-4 pt-1">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="invStatus"
                checked={isFinalizeImmediately}
                onChange={() => setIsFinalizeImmediately(true)}
              />
              <span className="font-semibold text-foreground">{t('billing.finalizeNow')}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="radio"
                name="invStatus"
                checked={!isFinalizeImmediately}
                onChange={() => setIsFinalizeImmediately(false)}
              />
              <span className="text-foreground">{t('billing.saveDraft')}</span>
            </label>
          </div>
          <div className="text-[11px] text-muted-foreground mt-1">
            {cashSale ? t('billing.cashSaleHint') : t('billing.finalizeHint')}
          </div>
        </div>
      </Card>

      {creationError && (
        <Alert tone="destructive">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{creationError}</span>
          </div>
        </Alert>
      )}

      {/* Period challans: deliveries minus returns, challan by challan */}
      <TableShell>
        <div className="p-4 pb-0">
          <div className="font-bold text-foreground uppercase tracking-wide text-[11px]">
            {t('billing.netTitle', { count: netting.lines.length })}
          </div>
          <div className="text-muted-foreground text-[11px] mt-0.5">
            {t('billing.netSub')}
          </div>
        </div>
        <div className="overflow-x-auto mt-3">
          <Table className="text-left border-collapse">
            <caption className="sr-only">{t('billing.netCaption')}</caption>
            <THead>
              <TR className="hover:bg-transparent">
                <TH scope="col">{t('billing.thChallan')}</TH>
                <TH scope="col">{t('billing.thDate')}</TH>
                <TH scope="col">{t('billing.thType')}</TH>
                <TH scope="col">{t('billing.thProduct')}</TH>
                <TH scope="col" className="text-right">{t('billing.thQty')}</TH>
              </TR>
            </THead>
            <TBody>
              {challanRows.length === 0 ? (
                <tr>
                  <TD colSpan={5} className="py-8 text-center text-muted-foreground">
                    {t('billing.noChallans', { start: billingPeriodStart, end: billingPeriodEnd })}
                  </TD>
                </tr>
              ) : (
                challanGroups.map((g) => {
                  const head = g.rows[0];
                  return (
                    <Fragment key={head.movementId}>
                      <TR>
                        <TD rowSpan={g.rows.length} className="font-mono text-[11px] font-semibold align-top">
                          {head.challanRef}
                          {head.broughtForward && (
                            <span className="block text-[10px] font-normal text-muted-foreground">
                              {t('billing.broughtForwardTag')}
                            </span>
                          )}
                        </TD>
                        <TD rowSpan={g.rows.length} className="font-mono text-[11px] text-muted-foreground align-top">
                          {formatDateDMY(head.date)}
                        </TD>
                        <TD rowSpan={g.rows.length} className="align-top">
                          <Badge variant={head.kind === 'RETURN' ? 'warning' : 'success'} size="sm">
                            {head.kind === 'RETURN' ? t('billing.kindReturn') : t('billing.kindDelivery')}
                          </Badge>
                        </TD>
                        <TD>
                          <div className="font-semibold">{head.productName}</div>
                        </TD>
                        <TD className="text-right font-mono font-bold">
                          {head.kind === 'RETURN' ? '− ' : ''}{head.quantity} {head.unitCode}
                        </TD>
                      </TR>
                      {g.rows.slice(1).map((r) => (
                        <TR key={r.movementId}>
                          <TD>
                            <div className="font-semibold">{r.productName}</div>
                          </TD>
                          <TD className="text-right font-mono font-bold">
                            {r.kind === 'RETURN' ? '− ' : ''}{r.quantity} {r.unitCode}
                          </TD>
                        </TR>
                      ))}
                    </Fragment>
                  );
                })
              )}
            </TBody>
          </Table>
        </div>
      </TableShell>

      {/* Net summary — what the invoice will bill */}
      <TableShell>
        <div className="p-4 pb-0">
          <div className="font-bold text-foreground uppercase tracking-wide text-[11px]">
            {t('billing.netSummaryTitle')}
          </div>
          <div className="text-muted-foreground text-[11px] mt-0.5">
            {t('billing.netSummarySub')}
          </div>
        </div>
        <div className="overflow-x-auto mt-3">
          <Table className="text-left border-collapse">
            <caption className="sr-only">{t('billing.netSummaryCaption')}</caption>
            <THead>
              <TR className="hover:bg-transparent">
                <TH scope="col">{t('billing.thProduct')}</TH>
                <TH scope="col" className="text-right">{t('billing.thDelivered')}</TH>
                <TH scope="col" className="text-right">{t('billing.thReturned')}</TH>
                <TH scope="col" className="text-right">{t('billing.thBF')}</TH>
                <TH scope="col" className="text-right">{t('billing.thNet')}</TH>
                <TH scope="col" className="text-right">{t('billing.thPrice')}</TH>
                <TH scope="col" className="text-right px-4 bg-muted/70">{t('billing.thLineTotal')}</TH>
              </TR>
            </THead>
            <TBody>
              {netting.lines.length === 0 ? (
                <tr>
                  <TD colSpan={7} className="py-8 text-center text-muted-foreground">
                    {t('billing.noChallans', { start: billingPeriodStart, end: billingPeriodEnd })}
                  </TD>
                </tr>
              ) : (
                netting.lines.map((line) => {
                  // Same financials as the invoice (quantity 1 at the line's
                  // gross subtotal) so inclusive mode extracts the GST out of
                  // the displayed total exactly as billing does.
                  const fin = calculateLineItemFinancials(
                    1,
                    line.lineSubtotal,
                    0,
                    estGstRate,
                    0,
                    businessSettings.state_code,
                    customer ? getCustomerStateCode(customer) : '24',
                    businessSettings.gst_price_mode
                  );
                  const lineTotal = fin.lineTotal;
                  const billed = line.billQty > 0;
                  return (
                    <TR key={line.productId} className={billed ? '' : 'opacity-50'}>
                      <TD>
                        <div className="font-semibold">{line.productName}</div>
                        <div className="text-[11px] font-mono text-muted-foreground">{line.hsn}</div>
                      </TD>
                      <TD className="text-right font-mono"><QuantityCell qty={line.deliveredQty} unit={line.billingUnitCode} box={line.boxPcs} /></TD>
                      <TD className="text-right font-mono text-amber-800 dark:text-amber-300"><QuantityCell qty={line.returnedQty} unit={line.billingUnitCode} box={line.boxPcs} prefix="− " /></TD>
                      <TD className={`text-right font-mono ${line.broughtForwardQty < 0 ? 'text-amber-800 dark:text-amber-300' : 'text-muted-foreground'}`}>
                        {line.broughtForwardQty !== 0 ? (
                          <QuantityCell
                            qty={Math.abs(line.broughtForwardQty)}
                            unit={line.billingUnitCode}
                            box={line.boxPcs}
                            prefix={line.broughtForwardQty < 0 ? '− ' : '+ '}
                          />
                        ) : '—'}
                      </TD>
                      <TD className={`text-right font-mono font-bold ${billed ? 'text-foreground' : 'text-muted-foreground'}`}>
                        <QuantityCell qty={line.billQty} unit={line.billingUnitCode} box={line.boxPcs} />
                        {!billed && (
                          <span className="block text-[10px] font-normal text-muted-foreground">
                            {t('billing.carriesForward')}
                          </span>
                        )}
                      </TD>
                      <TD className="text-right font-mono">
                        {formatINR(line.rate)}
                        <span className={`block text-[9px] font-bold ${line.isCustomRate ? 'text-emerald-700 dark:text-emerald-300' : 'text-muted-foreground'}`}>
                          {line.isCustomRate ? t('billing.agreedRate') : t('billing.baseRate')}
                        </span>
                      </TD>
                      <TD className="text-right font-mono font-bold bg-muted/40 px-4">
                        {formatINR(lineTotal)}
                      </TD>
                    </TR>
                  );
                })
              )}
            </TBody>
          </Table>
        </div>
        {hasExcluded && (
          <div className="p-4 pt-3">
            <Alert tone="neutral">
              <span className="text-[11px]">
                {t('billing.excludedNote', { count: netting.excluded.length })}{' '}
                {netting.excluded.map((x) => `#${x.challanRef} (${x.billedOnInvoiceNumber})`).join(', ')}
              </span>
            </Alert>
          </div>
        )}
      </TableShell>

      {/* Invoice Totals & Finalization Section */}
      <Card className="grid grid-cols-1 md:grid-cols-12 gap-6 p-6 shadow-2xs">
        <div className="md:col-span-7 space-y-4">
          <div>
            <Label className="mb-1 text-xs">
              {t('billing.remarks')}
            </Label>
            <Textarea
              rows={3}
              value={billingNotes}
              onChange={(e) => setBillingNotes(e.target.value)}
              placeholder={t('billing.remarksPh')}
              className="text-xs"
            />
          </div>

          <div className="p-3 bg-muted border border-border rounded-md text-xs space-y-1">
            <div className="font-semibold text-foreground">{t('billing.taxType')}</div>
            <div className="text-muted-foreground font-mono text-[11px]">
              {cashSale ? (
                <span>{t('billing.cashNoGst')}</span>
              ) : (customer ? getCustomerStateCode(customer) : businessSettings.state_code) === businessSettings.state_code ? (
                <span>{t('billing.intraState', { city: customer?.city ?? '', a: halfGstRate, b: halfGstRate })}</span>
              ) : (
                <span>{t('billing.interState', { state: customer?.state ?? '', rate: businessSettings.default_gst_rate })}</span>
              )}
            </div>
          </div>
        </div>

        <div className="md:col-span-5 space-y-3 text-xs">
          {!cashSale && (
            <div className={`text-[11px] font-medium ${businessSettings.gst_price_mode === 'inclusive' ? 'text-emerald-700 dark:text-emerald-300' : 'text-muted-foreground'}`}>
              {businessSettings.gst_price_mode === 'inclusive'
                ? t('billing.gstInclusiveNote')
                : t('billing.gstExclusiveNote')}
            </div>
          )}
          <div className="flex justify-between py-1 border-b border-border">
            <span className="text-muted-foreground">{t('billing.subtotal')}</span>
            <span className="font-mono font-medium">{formatINR(previewTotals.taxableAmount)}</span>
          </div>

          {estimatedTotals.cgst > 0 && (
            <div className="flex justify-between py-1 border-b border-border">
              <span className="text-muted-foreground">{t('billing.cgst', { rate: halfGstRate })}</span>
              <span className="font-mono">{formatINR(previewTotals.cgst)}</span>
            </div>
          )}

          {estimatedTotals.sgst > 0 && (
            <div className="flex justify-between py-1 border-b border-border">
              <span className="text-muted-foreground">{t('billing.sgst', { rate: halfGstRate })}</span>
              <span className="font-mono">{formatINR(previewTotals.sgst)}</span>
            </div>
          )}

          {estimatedTotals.igst > 0 && (
            <div className="flex justify-between py-1 border-b border-border">
              <span className="text-muted-foreground">{t('billing.igst', { rate: businessSettings.default_gst_rate })}</span>
              <span className="font-mono">{formatINR(previewTotals.igst)}</span>
            </div>
          )}

          <div className="flex justify-between py-1 border-b border-border">
            <span className="text-muted-foreground">{t('billing.freight')}</span>
            <Input
              type="number"
              step="0.01"
              value={otherCharges}
              onChange={(e) => setOtherCharges(Number(e.target.value))}
              className="w-24 text-right font-mono"
            />
          </div>

          <div className="flex justify-between py-1 border-b border-border">
            <span className="text-muted-foreground">Discount (% before GST)</span>
            <Input
              type="number"
              min="0"
              max="100"
              step="0.01"
              value={appliedDiscountPercent}
              onChange={(e) => {
                setDiscountMode('percent');
                setDiscountInput(Number(e.target.value));
              }}
              className="w-24 text-right font-mono"
              aria-label="Invoice discount percent"
            />
          </div>

          <div className="flex justify-between py-1 border-b border-border">
            <span className="text-muted-foreground">Discount (₹ before GST)</span>
            <Input
              type="number"
              min="0"
              step="0.01"
              value={estimatedDiscountAmount}
              onChange={(e) => {
                setDiscountMode('amount');
                setDiscountInput(Number(e.target.value));
              }}
              className="w-24 text-right font-mono"
              aria-label="Invoice discount amount"
            />
          </div>

          <div className="flex justify-between py-2 border-t-2 border-b-2 border-foreground text-sm font-bold text-foreground">
            <span>{appliedDiscountPercent > 0 ? 'Original Total' : t('billing.grandTotal')}</span>
            <span className="font-mono">{formatINR(estimatedTotals.grandTotal)}</span>
          </div>

          {estimatedRoundAdjustment !== 0 && (
            <div className="flex justify-between py-1 text-[11px] text-muted-foreground">
              <span className="flex items-center gap-1">
                <span className="font-mono font-bold">
                  {estimatedRoundAdjustment > 0 ? '+' : '−'}
                </span>
                Round Off
              </span>
              <span className="font-mono">{formatINR(Math.abs(estimatedRoundAdjustment))}</span>
            </div>
          )}

          {(appliedDiscountPercent > 0 || estimatedRoundAdjustment !== 0) && (
            <div className="flex justify-between py-2 border-b-2 border-foreground text-sm font-bold text-emerald-800 dark:text-emerald-300">
              <span>Net Payable</span>
              <span className="font-mono">{formatINR(estimatedNetPayable)}</span>
            </div>
          )}

          {unpriced.length > 0 && (
            <Alert tone="destructive">
              <span className="text-[11px]">
                {t('billing.errMissingPrice', { products: unpriced.map((l) => l.productName).join(', ') })}
              </span>
            </Alert>
          )}

          <div className="flex gap-2">
            <Button
              onClick={() => handleGenerateInvoice(false)}
              disabled={billableLines.length === 0 || unpriced.length > 0 || isCreating || duplicateInvoiceNumber || (splitAcrossFirms && !splitReady)}
              variant="primary"
              size="md"
              className="flex-1 py-2.5 shadow-2xs"
            >
              <CheckCircle className="w-4 h-4" />
              <span>{isCreating ? t('billing.generating') : cashSale ? t('billing.generateCash') : t('billing.generate')}</span>
            </Button>
            <Button
              onClick={() => handleGenerateInvoice(true)}
              disabled={billableLines.length === 0 || unpriced.length > 0 || isCreating || duplicateInvoiceNumber || (splitAcrossFirms && !splitReady)}
              variant="secondary"
              size="md"
              className="py-2.5 px-3 shadow-2xs"
              title={t('billing.generatePrint')}
              aria-label={t('billing.generatePrint')}
            >
              <Printer className="w-4 h-4" />
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
};
