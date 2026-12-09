import React, { useMemo, useState } from 'react';
import { Alert, Button, Input, DateInput, Label, Select, Textarea } from '../ui';
import { Invoice, InvoiceCustomerInventoryAllocation, InvoiceItem } from '../../types/database';
import { useAccountingStore } from '../../store/accountingStore';
import { calculateLineItemFinancials, formatINR, getCustomerStateCode, roundCurrency, formatDateDMY, kolkataCalendarDay } from '../../utils/calculations';
import { useT } from '../../i18n';
import { invoiceDisplayNumber } from '../../utils/invoiceNumber';
import { resolveDiscountInput, invoiceDiscountAmount } from '../../utils/invoiceDiscount';

interface InvoiceEditModalProps {
  invoice: Invoice;
  items: InvoiceItem[];
  allocations: InvoiceCustomerInventoryAllocation[];
  onClose: () => void;
  onSaved?: () => void;
}

interface EditLine {
  key: string;
  productId: string;
  unitId: string;
  quantity: string;
  unitPrice: string;
  discount: string;
}

const toAmount = (value: string): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

export const InvoiceEditModal: React.FC<InvoiceEditModalProps> = ({
  invoice,
  items,
  allocations,
  onClose,
  onSaved
}) => {
  const { t } = useT();
  const customers = useAccountingStore((s) => s.customers);
  const products = useAccountingStore((s) => s.products);
  const uoms = useAccountingStore((s) => s.uoms);
  const productUnits = useAccountingStore((s) => s.productUnits);
  const businessSettings = useAccountingStore((s) => s.businessSettings);
  const updateInvoice = useAccountingStore((s) => s.updateInvoice);

  const isFinalized = invoice.status === 'FINALIZED';
  // Lines are locked once the invoice is linked to challans: the billed trail
  // is attached to these quantities, so only money corrections are allowed.
  const linesLocked = allocations.length > 0;
  const initialDate = invoice.invoice_date.slice(0, 10);

  const [customerId, setCustomerId] = useState(invoice.customer_id);
  const [dateStr, setDateStr] = useState(initialDate);
  const [otherCharges, setOtherCharges] = useState(String(invoice.other_charges));
  const [discountInput, setDiscountInput] = useState(String(invoice.discount_percent ?? 0));
  const [discountMode, setDiscountMode] = useState<'percent' | 'amount'>('percent');
  // On v27 invoices the stored taxable value is already discounted, so the
  // pre-discount base is taxable + concession. Legacy rows use grand_total.
  const discountBase = invoice.discount_basis === 'TAXABLE'
    ? roundCurrency(invoice.taxable_amount + invoiceDiscountAmount(invoice))
    : invoice.grand_total;
  const appliedDiscount = resolveDiscountInput(
    toAmount(discountInput),
    discountMode,
    discountBase
  );
  const [notes, setNotes] = useState(invoice.notes);
  const [lines, setLines] = useState<EditLine[]>(() =>
    [...items]
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
      .map((item) => ({
        key: item.id,
        productId: item.product_id,
        unitId: item.unit_id,
        quantity: String(item.quantity),
        unitPrice: String(item.unit_price),
        discount: String(item.discount)
      }))
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const productOptions = useMemo(
    () => Object.values(products).sort((a, b) => a.product_name.localeCompare(b.product_name)),
    [products]
  );

  const unitOptionsFor = (productId: string): Array<{ id: string; code: string }> => {
    const product = products[productId];
    if (!product) return [];
    const ids = new Set<string>([product.primary_unit_id]);
    for (const pu of Object.values(productUnits)) {
      if (pu.product_id === productId) ids.add(pu.unit_id);
    }
    return Array.from(ids).map((id) => ({ id, code: uoms[id]?.code || id }));
  };

  const lineTotal = (line: EditLine): number => {
    const product = products[line.productId];
    const customer = customers[customerId];
    if (!product) return 0;
    const isCash = (invoice.document_type ?? 'GST_INVOICE') === 'CASH_MEMO';
    const fin = calculateLineItemFinancials(
      toAmount(line.quantity),
      toAmount(line.unitPrice),
      toAmount(line.discount),
      isCash ? 0 : businessSettings.default_gst_rate,
      0,
      businessSettings.state_code,
      customer ? getCustomerStateCode(customer) : '24',
      businessSettings.gst_price_mode
    );
    return fin.lineTotal;
  };

  const patchLine = (key: string, patch: Partial<EditLine>) => {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };

  const addLine = () => {
    const product = productOptions[0];
    if (!product) return;
    const firstUnit = unitOptionsFor(product.id)[0]?.id ?? product.primary_unit_id;
    setLines((prev) => [
      ...prev,
      {
        key: `new-${Date.now()}-${prev.length}`,
        productId: product.id,
        unitId: firstUnit,
        quantity: '1',
        unitPrice: '0',
        discount: '0'
      }
    ]);
  };

  const removeLine = (key: string) => {
    setLines((prev) => (prev.length <= 1 ? prev : prev.filter((line) => line.key !== key)));
  };

  const handleSave = () => {
    setError(null);
    setSaving(true);
    try {
      const result = updateInvoice(invoice.id, {
        ...(isFinalized ? {} : { customerId }),
        ...(isFinalized || dateStr === initialDate
          ? {}
          : { invoiceDate: `${dateStr}T00:00:00.000Z` }),
        otherCharges: roundCurrency(toAmount(otherCharges)),
        discountPercent: appliedDiscount.percent,
        discountAmount: appliedDiscount.amount,
        notes,
        ...(isFinalized
          ? {}
          : {
              items: lines.map((line) => ({
                productId: line.productId,
                unitId: line.unitId,
                quantity: toAmount(line.quantity),
                unitPrice: toAmount(line.unitPrice),
                discount: toAmount(line.discount)
              }))
            })
      });
      if (!result.success) {
        setError(result.error || t('invoices.errSave'));
        return;
      }
      onSaved?.();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const customer = customers[customerId] ?? customers[invoice.customer_id];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-mono font-bold text-foreground">#{invoiceDisplayNumber(invoice)}</span>
        <span className="text-muted-foreground">
          {t('invoices.editNumberLocked', { number: invoice.invoice_number })}
        </span>
      </div>

      {(isFinalized || linesLocked) && (
        <Alert tone="warning">
          <span className="text-[11px] leading-relaxed">
            {isFinalized ? t('invoices.editFinalizedHint') : t('invoices.editLockedHint')}
          </span>
        </Alert>
      )}

      {error && (
        <Alert tone="destructive" role="alert">
          <span className="text-[11px]">{error}</span>
        </Alert>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <Label className="mb-1">{t('invoices.fCustomer')}</Label>
          {isFinalized ? (
            <div className="px-3 py-1.5 text-xs font-semibold">
              {invoice.customer_snapshot.customer_name}
            </div>
          ) : (
            <Select
              value={customerId}
              onChange={(e) => setCustomerId(e.target.value)}
              disabled={linesLocked}
              className="w-full"
            >
              {Object.values(customers)
                .sort((a, b) => a.customer_name.localeCompare(b.customer_name))
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customer_name}
                  </option>
                ))}
            </Select>
          )}
        </div>
        <div>
          <Label className="mb-1">{t('invoices.fDate')}</Label>
          {isFinalized ? (
            <div className="px-3 py-1.5 text-xs font-mono">
              {formatDateDMY(invoice.invoice_date)}
            </div>
          ) : (
            <DateInput
              value={dateStr}
              max={kolkataCalendarDay(new Date())}
              onChange={setDateStr}
              className="w-full font-mono"
              ariaLabel="Invoice date"
            />
          )}
        </div>
      </div>

      {!isFinalized && (
        <div className="space-y-2">
          <div className="grid grid-cols-12 gap-2 text-[10px] font-mono uppercase tracking-wide text-muted-foreground">
            <span className={linesLocked ? 'col-span-4' : 'col-span-4'}>{t('invoices.fProduct')}</span>
            <span className="col-span-1">{t('invoices.fUnit')}</span>
            <span className="col-span-2 text-right">{t('invoices.fQty')}</span>
            <span className="col-span-2 text-right">{t('invoices.fPrice')}</span>
            <span className="col-span-2 text-right">{t('invoices.fDiscount')}</span>
            <span className="col-span-1" />
          </div>
          {lines.map((line) => (
            <div key={line.key} className="grid grid-cols-12 gap-2 items-center">
              <div className="col-span-4">
                {linesLocked ? (
                  <div className="px-2 py-1.5 text-xs font-semibold truncate">
                    {products[line.productId]?.product_name || '—'}
                  </div>
                ) : (
                  <Select
                    value={line.productId}
                    onChange={(e) => {
                      const nextProduct = e.target.value;
                      const firstUnit = unitOptionsFor(nextProduct)[0]?.id;
                      patchLine(line.key, {
                        productId: nextProduct,
                        ...(firstUnit ? { unitId: firstUnit } : {})
                      });
                    }}
                    className="w-full"
                  >
                    {productOptions.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.product_name}
                      </option>
                    ))}
                  </Select>
                )}
              </div>
              <div className="col-span-1">
                {linesLocked ? (
                  <div className="px-1 py-1.5 text-[11px] font-mono">
                    {uoms[line.unitId]?.code || '—'}
                  </div>
                ) : (
                  <Select
                    value={line.unitId}
                    onChange={(e) => patchLine(line.key, { unitId: e.target.value })}
                    className="w-full"
                  >
                    {unitOptionsFor(line.productId).map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.code}
                      </option>
                    ))}
                  </Select>
                )}
              </div>
              <div className="col-span-2">
                <Input
                  type="number"
                  min="0"
                  step="any"
                  value={line.quantity}
                  disabled={linesLocked}
                  onChange={(e) => patchLine(line.key, { quantity: e.target.value })}
                  className="w-full text-right font-mono"
                />
              </div>
              <div className="col-span-2">
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={line.unitPrice}
                  onChange={(e) => patchLine(line.key, { unitPrice: e.target.value })}
                  className="w-full text-right font-mono"
                />
              </div>
              <div className="col-span-2">
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={line.discount}
                  onChange={(e) => patchLine(line.key, { discount: e.target.value })}
                  className="w-full text-right font-mono"
                />
              </div>
              <div className="col-span-1 flex items-center justify-end gap-1">
                {!linesLocked && lines.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeLine(line.key)}
                    aria-label={t('invoices.removeLine')}
                    title={t('invoices.removeLine')}
                    className="text-muted-foreground hover:text-destructive text-lg leading-none px-1"
                  >
                    ×
                  </button>
                )}
              </div>
              <div className="col-span-12 text-right text-[10px] font-mono text-muted-foreground -mt-1">
                {t('invoices.fLineTotal')}: {formatINR(lineTotal(line))}
              </div>
            </div>
          ))}
          {!linesLocked && (
            <Button variant="secondary" size="sm" onClick={addLine} className="text-[11px]">
              {t('invoices.addLine')}
            </Button>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <Label className="mb-1">{t('invoices.fOtherCharges')}</Label>
          <Input
            type="number"
            min="0"
            step="0.01"
            value={otherCharges}
            onChange={(e) => setOtherCharges(e.target.value)}
            className="w-full text-right font-mono"
          />
        </div>
        <div>
          <Label className="mb-1">Discount (% of bill)</Label>
          <Input
            type="number"
            min="0"
            max="100"
            step="0.01"
            value={appliedDiscount.percent}
            onChange={(e) => {
              setDiscountMode('percent');
              setDiscountInput(e.target.value);
            }}
            className="w-full text-right font-mono"
          />
        </div>
        <div>
          <Label className="mb-1">Discount (₹ amount)</Label>
          <Input
            type="number"
            min="0"
            step="0.01"
            value={appliedDiscount.amount}
            onChange={(e) => {
              setDiscountMode('amount');
              setDiscountInput(e.target.value);
            }}
            className="w-full text-right font-mono"
          />
          <p className="text-[10px] text-muted-foreground mt-0.5">
            {appliedDiscount.amount > 0
              ? `Concession ${formatINR(appliedDiscount.amount)} before GST — GST is charged on the reduced amount.`
              : 'No discount applied.'}
          </p>
        </div>
        <div className="sm:col-span-2">
          <Label className="mb-1">{t('invoices.fNotes')}</Label>
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full" />
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 pt-2 border-t border-border">
        <span className="text-[11px] text-muted-foreground">
          {customer ? customer.customer_name : invoice.customer_snapshot.customer_name}
        </span>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={onClose} disabled={saving}>
            {t('invoices.cancelBtn')}
          </Button>
          <Button variant="primary" size="sm" onClick={handleSave} disabled={saving}>
            {saving ? t('invoices.saving') : t('invoices.save')}
          </Button>
        </div>
      </div>
    </div>
  );
};
