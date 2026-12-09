import React, { useState } from 'react';
import { useAccountingStore } from '../store/accountingStore';
import type { Vendor } from '../types/database';
import { Plus, Search, Edit2, Lock, RotateCcw, Tag } from 'lucide-react';
import { Modal } from '../components/common/Modal';
import {
  Button, PageHeader, SearchInput, TableShell, Table, THead, TBody, TR, TH, TD,
  Input, Label, Select, Alert
} from '../components/ui';
import { useT } from '../i18n';

async function verifyOwnerPasscode(code: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const bridge = window.electronAPI?.passcode;
    const legacy = window.electronAPI?.auth;
    if (bridge) {
      const r = await bridge.verify(code);
      if (r.ok && r.role !== 'counter') return { ok: true };
      return { ok: false, error: r.ok ? 'Owner passcode required.' : 'Incorrect passcode.' };
    }
    if (legacy) {
      const r = await legacy.login(code);
      if (r.ok && r.role !== 'counter') return { ok: true };
      return { ok: false, error: r.ok ? 'Owner passcode required.' : 'Incorrect passcode.' };
    }
    return code === '1234' ? { ok: true } : { ok: false, error: 'Incorrect passcode.' };
  } catch {
    return { ok: false, error: 'Passcode verification unavailable.' };
  }
}

const emptyForm = (number: string) => ({
  vendor_name: '', vendor_number: number, gst_number: '', pan: '', mobile: '',
  address: '', city: 'Surat', state: 'Gujarat', country: 'India', postal_code: ''
});

export const VendorsView: React.FC = () => {
  const { t } = useT();
  const {
    vendors, vendorPrices, products, productUnits, uoms,
    createVendor, updateVendor, suggestNextVendorNumber,
    setVendorProductPrice, clearVendorProductPrice,
    getVendorOutstanding, auditLogs, logAudit
  } = useAccountingStore();

  const [search, setSearch] = useState('');
  const [showDisabled, setShowDisabled] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm(''));
  const [formError, setFormError] = useState('');
  const [priceVendorId, setPriceVendorId] = useState<string | null>(null);
  const [pendingDisableId, setPendingDisableId] = useState<string | null>(null);
  const [passcode, setPasscode] = useState('');
  const [disableError, setDisableError] = useState('');
  const [busy, setBusy] = useState(false);

  const rows = Object.values(vendors)
    .filter((v) => v.is_active !== showDisabled)
    .filter((v) => {
      const q = search.trim().toLowerCase();
      return !q || `${v.vendor_number} ${v.vendor_name}`.toLowerCase().includes(q);
    })
    .sort((a, b) => a.vendor_number.localeCompare(b.vendor_number, undefined, { numeric: true }));

  const openCreate = () => {
    setForm(emptyForm(suggestNextVendorNumber()));
    setEditingId(null);
    setFormError('');
    setFormOpen(true);
  };
  const openEdit = (v: Vendor) => {
    setForm({
      vendor_name: v.vendor_name, vendor_number: v.vendor_number, gst_number: v.gst_number || '',
      pan: v.pan || '', mobile: v.mobile, address: v.address, city: v.city, state: v.state,
      country: v.country, postal_code: v.postal_code
    });
    setEditingId(v.id);
    setFormError('');
    setFormOpen(true);
  };
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.vendor_name.trim()) { setFormError('Vendor name is required.'); return; }
    const payload = {
      vendor_name: form.vendor_name.trim(), vendor_number: form.vendor_number.trim().toUpperCase(),
      gst_number: form.gst_number.trim() || null, pan: form.pan.trim() || null,
      mobile: form.mobile.trim(), address: form.address.trim(), city: form.city.trim(),
      state: form.state.trim(), country: form.country.trim(), postal_code: form.postal_code.trim(),
      is_active: true
    };
    const result = editingId ? updateVendor(editingId, payload) : createVendor(payload as Omit<Vendor, 'id' | 'created_at' | 'updated_at'>);
    if (!result.success) { setFormError(result.error || 'Vendor could not be saved.'); return; }
    setFormOpen(false);
    setEditingId(null);
  };

  const confirmDisable = async () => {
    if (!pendingDisableId || busy) return;
    setBusy(true);
    try {
      const verified = await verifyOwnerPasscode(passcode);
      if (!verified.ok) { setDisableError(verified.error || 'Incorrect passcode.'); return; }
      const result = updateVendor(pendingDisableId, { is_active: false });
      if (!result.success) { setDisableError(result.error || 'Vendor could not be disabled.'); return; }
      logAudit('VENDOR_DISABLED', 'VENDOR', pendingDisableId, { is_active: false }, { is_active: true });
      setPendingDisableId(null);
      setPasscode('');
    } finally {
      setBusy(false);
    }
  };
  const enable = (id: string) => {
    const result = updateVendor(id, { is_active: true });
    if (result.success) logAudit('VENDOR_ENABLED', 'VENDOR', id, { is_active: true }, { is_active: false });
  };

  const priceVendor = priceVendorId ? vendors[priceVendorId] : null;
  const priceRows = Object.values(products).flatMap((p) => {
    const unitIds = new Set([p.primary_unit_id]);
    for (const pu of Object.values(productUnits)) {
      if (pu.product_id === p.id) unitIds.add(pu.unit_id);
    }
    return [...unitIds].map((unitId) => {
      const existing = Object.values(vendorPrices).find(
        (v) => v.vendor_id === priceVendorId && v.product_id === p.id && v.unit_id === unitId
      );
      return {
        productId: p.id, productName: p.product_name, unitId,
        unitCode: uoms[unitId]?.code || 'PCS', price: existing?.price ?? 0
      };
    });
  });
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});
  const priceKey = (productId: string, unitId: string) => `${productId}::${unitId}`;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Vendors"
        subtitle="Vendor master, purchase prices and amounts payable"
        actions={
          <>
            <SearchInput
              icon={<Search className="w-4 h-4" />}
              type="text"
              placeholder="Search vendor number or name…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Button variant="primary" size="md" onClick={openCreate}>
              <Plus className="w-3.5 h-3.5" /> Add Vendor
            </Button>
            <Button variant="secondary" size="md" onClick={() => setShowDisabled((p) => !p)}>
              <RotateCcw className="w-3.5 h-3.5" />
              {showDisabled ? 'Active Vendors' : 'Disabled Vendors'}
            </Button>
          </>
        }
      />

      <TableShell>
        <Table className="w-full table-fixed text-left border-collapse [&_th]:px-2 [&_td]:px-2">
          <colgroup>
            <col style={{ width: '16%' }} />
            <col style={{ width: '24%' }} />
            <col style={{ width: '18%' }} />
            <col style={{ width: '14%' }} />
            <col style={{ width: '14%' }} />
            <col style={{ width: '14%' }} />
          </colgroup>
          <THead>
            <TR className="hover:bg-transparent">
              <TH>Vendor No.</TH><TH>Name</TH><TH>GSTIN / PAN</TH>
              <TH>Mobile</TH><TH className="text-right">Payable</TH><TH className="text-right">Actions</TH>
            </TR>
          </THead>
          <TBody>
            {rows.length === 0 ? (
              <tr><TD colSpan={6} className="py-8 text-center text-muted-foreground">No vendors found.</TD></tr>
            ) : rows.map((v) => (
              <TR key={v.id}>
                <TD className="font-mono font-bold">{v.vendor_number}</TD>
                <TD><div className="truncate" title={v.vendor_name}>{v.vendor_name}</div>
                  <div className="text-[10px] text-muted-foreground truncate">{v.city}, {v.state}</div></TD>
                <TD className="font-mono text-[11px] truncate">{v.gst_number || '—'}<div className="text-muted-foreground">{v.pan || '—'}</div></TD>
                <TD className="text-[11px] truncate">{v.mobile || '—'}</TD>
                <TD className="text-right font-mono font-bold">{getVendorOutstanding(v.id).toFixed(2)}</TD>
                <TD className="text-right">
                  <div className="flex justify-end gap-1">
                    {!showDisabled && (
                      <Button variant="secondary" size="icon" title="Set purchase prices" onClick={() => setPriceVendorId(v.id)}>
                        <Tag className="w-3.5 h-3.5" />
                      </Button>
                    )}
                    <Button variant="secondary" size="icon" title="Edit vendor" onClick={() => openEdit(v)}>
                      <Edit2 className="w-3.5 h-3.5" />
                    </Button>
                    <Button
                      variant={showDisabled ? 'primary' : 'secondary'} size="icon"
                      title={showDisabled ? 'Enable vendor' : 'Disable vendor (owner passcode)'}
                      onClick={() => showDisabled ? enable(v.id) : (setPendingDisableId(v.id), setPasscode(''), setDisableError(''))}
                    >
                      {showDisabled ? <RotateCcw className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                    </Button>
                  </div>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </TableShell>

      {/* Create / Edit */}
      <Modal isOpen={formOpen} onClose={() => setFormOpen(false)} title={editingId ? 'Edit Vendor' : 'Add Vendor'} maxWidth="2xl">
        <form onSubmit={save} className="space-y-3 text-xs">
          {formError && <Alert tone="destructive">{formError}</Alert>}
          <div className="grid grid-cols-2 gap-3">
            {([
              ['vendor_name', 'Vendor Name'], ['vendor_number', 'Vendor Number'], ['gst_number', 'GSTIN'],
              ['pan', 'PAN'], ['mobile', 'Mobile'], ['address', 'Address'], ['city', 'City'],
              ['state', 'State'], ['country', 'Country'], ['postal_code', 'Postal Code']
            ] as const).map(([key, label]) => (
              <div key={key}>
                <Label className="mb-1">{label}</Label>
                <Input value={(form as any)[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button type="button" variant="secondary" size="sm" onClick={() => setFormOpen(false)}>{t('common.cancel')}</Button>
            <Button type="submit" variant="primary" size="sm">Save</Button>
          </div>
        </form>
      </Modal>

      {/* Vendor price grid */}
      <Modal isOpen={Boolean(priceVendor)} onClose={() => setPriceVendorId(null)} title={`Purchase prices — ${priceVendor?.vendor_name || ''}`} maxWidth="4xl">
        <div className="space-y-3 text-xs">
          <p className="text-muted-foreground">Set one current purchase price per product and unit. Every change is kept in the price history and frozen on future purchase challans.</p>
          <div className="max-h-80 overflow-y-auto border border-border rounded-md">
            <table className="w-full text-xs">
              <thead className="bg-muted text-[11px] uppercase text-muted-foreground">
                <tr><th className="text-left px-2 py-2">Product</th><th className="text-left px-2 py-2">Unit</th><th className="text-right px-2 py-2">Price</th><th /></tr>
              </thead>
              <tbody>
                {priceRows.map((row) => {
                  const key = priceKey(row.productId, row.unitId);
                  const value = priceDrafts[key] ?? (row.price > 0 ? String(row.price) : '');
                  return (
                    <tr key={key} className="border-t border-border">
                      <TD className="truncate">{row.productName}</TD>
                      <TD className="font-mono">{row.unitCode}</TD>
                      <TD className="text-right">
                        <Input type="number" min="0" step="0.01" className="w-24 text-right font-mono" value={value}
                          onChange={(e) => setPriceDrafts({ ...priceDrafts, [key]: e.target.value })} aria-label={`Price for ${row.productName} ${row.unitCode}`} />
                      </TD>
                      <TD className="text-right">
                        <Button variant="secondary" size="sm" className="text-[10px]" onClick={() => {
                          const n = Number(value);
                          if (!Number.isFinite(n) || n < 0) return;
                          if (n === 0) clearVendorProductPrice(priceVendorId!, row.productId, row.unitId);
                          else setVendorProductPrice({ vendorId: priceVendorId!, productId: row.productId, unitId: row.unitId, price: n });
                          const next = { ...priceDrafts }; delete next[key]; setPriceDrafts(next);
                        }}>Save</Button>
                      </TD>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex justify-end pt-2 border-t border-border">
            <Button variant="secondary" size="sm" onClick={() => setPriceVendorId(null)}>Done</Button>
          </div>
        </div>
      </Modal>

      {/* Disable confirmation */}
      <Modal isOpen={Boolean(pendingDisableId)} onClose={() => setPendingDisableId(null)} title="Disable vendor" maxWidth="md">
        <div className="space-y-3 text-xs">
          <p className="text-muted-foreground">The vendor will be hidden from purchase entry. Enter the owner passcode to confirm.</p>
          {disableError && <Alert tone="destructive">{disableError}</Alert>}
          <div>
            <Label className="mb-1">Owner passcode</Label>
            <Input type="password" value={passcode} aria-label="Owner passcode"
              onChange={(e) => { setPasscode(e.target.value); setDisableError(''); }} />
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button variant="secondary" size="sm" onClick={() => setPendingDisableId(null)}>{t('common.cancel')}</Button>
            <Button variant="primary" size="sm" disabled={!passcode || busy} onClick={() => void confirmDisable()}>Disable</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
