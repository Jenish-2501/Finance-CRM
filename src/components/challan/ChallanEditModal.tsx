import React, { useMemo, useState } from 'react';
import { Alert, Button, Input, DateInput, Label } from '../ui';
import { kolkataCalendarDay } from '../../utils/calculations';
import { useAccountingStore } from '../../store/accountingStore';
import { useT } from '../../i18n';

interface ChallanEditModalProps {
  documentId: string;
  onClose: () => void;
  onSaved?: () => void;
}

export const ChallanEditModal: React.FC<ChallanEditModalProps> = ({
  documentId,
  onClose,
  onSaved
}) => {
  const { t } = useT();
  const header = useAccountingStore((s) => s.dispatchDocuments[documentId]);
  const customerInventoryMovements = useAccountingStore((s) => s.customerInventoryMovements);
  const invoiceAllocations = useAccountingStore((s) => s.invoiceAllocations);
  const invoices = useAccountingStore((s) => s.invoices);
  const products = useAccountingStore((s) => s.products);
  const uoms = useAccountingStore((s) => s.uoms);
  const updateChallan = useAccountingStore((s) => s.updateChallan);

  const movements = useMemo(
    () =>
      Object.values(customerInventoryMovements)
        .filter((m) => m.document_id === documentId)
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)),
    [customerInventoryMovements, documentId]
  );

  const initialDate = (header?.document_date || '').slice(0, 10);
  const [dateStr, setDateStr] = useState(initialDate);
  const [quantities, setQuantities] = useState<Record<string, string>>(() =>
    Object.fromEntries(movements.map((m) => [m.id, String(m.quantity)]))
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!header) return null;

  const billed = movements.some((m) =>
    Object.values(invoiceAllocations).some(
      (a) =>
        a.customer_inventory_movement_id === m.id &&
        invoices[a.invoice_id]?.status !== 'CANCELLED'
    )
  );
  const creditConsumed =
    header.document_type === 'RETURN' &&
    movements.some((m) => (m.credit_applied_amount || 0) > 0);

  const handleSave = () => {
    setError(null);
    setSaving(true);
    try {
      const result = updateChallan(documentId, {
        ...(dateStr === initialDate ? {} : { documentDate: `${dateStr}T00:00:00.000Z` }),
        lines: movements.map((m) => ({
          movementId: m.id,
          quantity: Number(quantities[m.id])
        }))
      });
      if (!result.success) {
        setError(result.error || t('customerInventory.errChallanSave'));
        return;
      }
      onSaved?.();
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-mono font-bold text-foreground">#{header.document_number}</span>
        <span className="text-muted-foreground">
          {t('customerInventory.challanEditHint', { ref: header.document_number })}
        </span>
      </div>

      {(billed || creditConsumed) && (
        <Alert tone="warning">
          <span className="text-[11px] leading-relaxed">
            {billed ? t('customerInventory.challanEditBilled') : t('customerInventory.challanEditCredit')}
          </span>
        </Alert>
      )}

      {error && (
        <Alert tone="destructive" role="alert">
          <span className="text-[11px]">{error}</span>
        </Alert>
      )}

      <div>
        <Label className="mb-1">{t('customerInventory.challanDateLabel')}</Label>
        <DateInput
          value={dateStr}
          max={kolkataCalendarDay(new Date())}
          onChange={setDateStr}
          className="w-full sm:w-56 font-mono"
          ariaLabel="Challan date"
        />
      </div>

      <div className="space-y-2">
        {movements.map((m) => (
          <div key={m.id} className="grid grid-cols-12 gap-2 items-center">
            <div className="col-span-8">
              <div className="text-xs font-semibold truncate">
                {products[m.product_id]?.product_name || '—'}
              </div>
              <div className="text-[10px] font-mono text-muted-foreground">
                {uoms[m.unit_id]?.code || 'PCS'}
              </div>
            </div>
            <div className="col-span-4">
              <Input
                type="number"
                min="0"
                step="any"
                aria-label={`${products[m.product_id]?.product_name || 'Item'} quantity`}
                value={quantities[m.id] ?? ''}
                onChange={(e) =>
                  setQuantities((prev) => ({ ...prev, [m.id]: e.target.value }))
                }
                className="w-full text-right font-mono"
              />
            </div>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
        <Button variant="secondary" size="sm" onClick={onClose} disabled={saving}>
          {t('invoices.cancelBtn')}
        </Button>
        <Button
          variant="primary"
          size="sm"
          onClick={handleSave}
          disabled={saving || billed || creditConsumed}
        >
          {saving ? t('customerInventory.savingChallan') : t('customerInventory.saveChallan')}
        </Button>
      </div>
    </div>
  );
};
