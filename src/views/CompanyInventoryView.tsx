import React, { useState } from 'react';
import { useAccountingStore } from '../store/accountingStore';
import { InventoryMovementType } from '../types/database';
import {
  Plus,
  Search,
  SlidersHorizontal,
  Printer,
  RotateCcw,
  Pencil,
  Trash2
} from 'lucide-react';
import { Modal } from '../components/common/Modal';
import { ReasonPromptModal } from '../components/common/ReasonPromptModal';
import { Badge } from '../components/common/Badge';
import { Button, Card, CardHeader, PageHeader, SearchInput, TableShell, Table, THead, TBody, TR, TH, TD, Tabs, Input, DateInput, Label, Select, Alert } from '../components/ui';
import { useT } from '../i18n';
import { convertQuantity, roundCurrency, toPcsDisplayQty, kolkataCalendarDay, formatBoxPcs, formatDateDMY, formatINR } from '../utils/calculations';
import { DeliveryChallanPrintView } from '../components/challan/DeliveryChallanPrintView';

export const CompanyInventoryView: React.FC = () => {
  const { t } = useT();
  const {
    products,
    uoms,
    productUnits,
    getCurrentCompanyStock,
    getPieceWeightMapping,
    getBoxMapping,
    inventoryMovements,
    createStockReceipt,
    createVendorStockReceipt,
    updateVendorStockReceipt,
    deleteVendorStockReceipt,
    createVendorReturn,
    cancelVendorReturn,
    vendors,
    vendorReturns,
    vendorReturnItems,
    stockReceiptItems,
    vendorPrices,
    getVendorProductPrice,
    getVendorPurchaseCost,
    createInventoryAdjustment,
    stockReceipts,
    customerInventoryMovements
  } = useAccountingStore();

  const [activeTab, setActiveTab] = useState<'balances' | 'movements' | 'receipts'>('balances');
  const [searchQuery, setSearchQuery] = useState('');
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState(false);
  const [isAdjustModalOpen, setIsAdjustModalOpen] = useState(false);
  const [selectedChallanRef, setSelectedChallanRef] = useState<string | null>(null);

  // Stock Receipt Form
  const [receiptSupplier, setReceiptSupplier] = useState('');
  const [receiptRef, setReceiptRef] = useState('');
  const [receiptDate, setReceiptDate] = useState(kolkataCalendarDay(new Date()));
  const [receiptNotes, setReceiptNotes] = useState('');
  const [receiptMode, setReceiptMode] = useState<'MANUAL' | 'VENDOR'>('MANUAL');
  const [receiptVendorId, setReceiptVendorId] = useState('');
  const [receiptError, setReceiptError] = useState('');
  // Receipt lines carry quantity only. Selling base price is set at product
  // create / Adjust Price (Products screen) — never here, to avoid two
  // conflicting price entries. unit_cost persists as 0 (DB column is NOT
  // NULL; nothing reads it — see StockReceiptItem).
  // No default product or quantity — admin picks a product and enters quantity.
  const [receiptItems, setReceiptItems] = useState<Array<{
    productId: string; unitId: string; quantity: number | '';
  }>>([]);
  const [editingReceiptId, setEditingReceiptId] = useState<string | null>(null);

  // Vendor return challan (goods sent back to vendor, reducing stock & payable)
  const [isReturnModalOpen, setIsReturnModalOpen] = useState(false);
  const [returnVendorId, setReturnVendorId] = useState('');
  const [returnDate, setReturnDate] = useState(kolkataCalendarDay(new Date()));
  const [returnNotes, setReturnNotes] = useState('');
  const [returnLines, setReturnLines] = useState<Array<{
    productId: string; unitId: string; quantity: number | '';
  }>>([]);
  const [returnError, setReturnError] = useState('');
  const [cancelReturnId, setCancelReturnId] = useState<string | null>(null);

  const openVendorReturn = () => {
    setReturnVendorId('');
    setReturnDate(kolkataCalendarDay(new Date()));
    setReturnNotes('');
    setReturnLines([]);
    setReturnError('');
    setIsReturnModalOpen(true);
  };
  const handleSaveVendorReturn = (e: React.FormEvent) => {
    e.preventDefault();
    setReturnError('');
    if (!returnVendorId) { setReturnError('Select a vendor.'); return; }
    if (returnLines.length === 0 || returnLines.some((l) => !l.productId || !(Number(l.quantity) > 0))) {
      setReturnError('Select a product and enter a quantity for every line.');
      return;
    }
    const result = createVendorReturn({
      vendorId: returnVendorId,
      returnDate: new Date(returnDate).toISOString(),
      notes: returnNotes.trim(),
      lines: returnLines.map((l) => ({
        productId: l.productId, unitId: entryUnitFor(l.productId), quantity: Number(l.quantity)
      }))
    });
    if (!result.success) { setReturnError(result.error || 'Vendor return could not be saved.'); return; }
    setIsReturnModalOpen(false);
  };

  // Stock Adjustment Form
  const [adjustProductId, setAdjustProductId] = useState('prod-1');
  const [adjustQuantity, setAdjustQuantity] = useState(10);
  const [adjustType, setAdjustType] = useState<'ADJUSTMENT_IN' | 'ADJUSTMENT_OUT'>('ADJUSTMENT_IN');
  const [adjustNotes, setAdjustNotes] = useState('');
  const [adjustError, setAdjustError] = useState('');

  const allProducts = Object.values(products);
  const filteredProducts = allProducts.filter((p) => {
    const q = searchQuery.toLowerCase();
    return p.product_name.toLowerCase().includes(q) || (p.hsn_code || '').toLowerCase().includes(q);
  });

  // Piece-weight entry: mapped products (GRAM/KG primary + PCS mapping) are
  // ALWAYS entered in PCS — inward, adjustment, dispatch, return. The store
  // validates and ledgers in primary units either way.
  //
  // Box-packed products: dealer deliveries are strictly box-only (PCS per box
  // is fixed on the product), so intake and adjustments enter in BOX.
  const entryUnitFor = (productId: string): string => {
    const p = products[productId];
    if (!p) return 'uom-pcs';
    const box = getBoxMapping(productId);
    if (box) return box.boxUnitId;
    return getPieceWeightMapping(productId)?.pcsUnitId ?? p.primary_unit_id;
  };

  // "= N PCS" intake preview for a box-packed line, or null.
  const boxPcsPreviewFor = (productId: string, quantity: number): string | null => {
    if (!Number.isFinite(quantity) || quantity <= 0) return null;
    const box = getBoxMapping(productId);
    if (!box) return null;
    const pus = Object.values(productUnits).filter((pu) => pu.product_id === productId);
    const pcs = convertQuantity(quantity, box.boxUnitId, box.pcsUnitId, pus);
    return `= ${roundCurrency(pcs).toLocaleString()} PCS`;
  };

  // Derived weight preview for a mapped product line, or null.
  const piecePreviewFor = (
    productId: string,
    quantity: number
  ): { grams: number; kg: number } | null => {
    if (!Number.isFinite(quantity) || quantity <= 0) return null;
    const mapping = getPieceWeightMapping(productId);
    if (!mapping) return null;
    const pus = Object.values(productUnits).filter((pu) => pu.product_id === productId);
    return {
      grams: roundCurrency(quantity * mapping.gramsPerPiece),
      kg: convertQuantity(quantity, mapping.pcsUnitId, mapping.kgUnitId, pus)
    };
  };

  const movementsList = Object.values(inventoryMovements)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  const handleOpenReceipt = () => {
    setReceiptSupplier('');
    setReceiptRef(`PO-${Math.floor(10000 + Math.random() * 90000)}`);
    setReceiptDate(kolkataCalendarDay(new Date()));
    setReceiptNotes('');
    setReceiptItems([]);
    setEditingReceiptId(null);
    setReceiptError('');
    setIsReceiptModalOpen(true);
  };

  const handleOpenReceiptEdit = (sr: typeof stockReceipts[string]) => {
    setReceiptMode('VENDOR');
    setReceiptVendorId(sr.vendor_id || '');
    setReceiptRef(sr.challan_number || sr.receipt_number);
    setReceiptDate(kolkataCalendarDay(sr.challan_date || sr.receipt_date));
    setReceiptNotes(sr.notes);
    setReceiptItems(Object.values(stockReceiptItems)
      .filter((i) => i.stock_receipt_id === sr.id)
      .map((i) => ({ productId: i.product_id, unitId: i.unit_id, quantity: i.quantity })));
    setEditingReceiptId(sr.id);
    setReceiptError('');
    setIsReceiptModalOpen(true);
  };

  const handleAddReceiptItem = () => {
    setReceiptItems([...receiptItems, { productId: '', unitId: '', quantity: '' }]);
  };

  const handleRemoveReceiptItem = (index: number) => {
    if (receiptItems.length > 1) {
      setReceiptItems(receiptItems.filter((_, i) => i !== index));
    }
  };

  const activePurchaseVendors = Object.values(vendors).filter((v) => v.is_active);
  const purchasePriceFor = (item: { productId: string }) =>
    receiptMode === 'VENDOR' && receiptVendorId
      ? getVendorProductPrice(receiptVendorId, item.productId, entryUnitFor(item.productId))
      : null;

  const handleSaveReceipt = (e: React.FormEvent) => {
    e.preventDefault();
    setReceiptError('');
    if (receiptItems.length === 0) { setReceiptError('Add at least one product line.'); return; }
    if (receiptItems.some((item) => !item.productId || !(Number(item.quantity) > 0))) {
      setReceiptError('Select a product and enter a quantity for every line.');
      return;
    }
    const lines = receiptItems.map((item) => ({
      productId: item.productId,
      // Mapped products are always received in PCS, regardless of stale state.
      unitId: entryUnitFor(item.productId),
      quantity: Number(item.quantity)
    }));

    if (receiptMode === 'VENDOR') {
      if (!receiptVendorId) { setReceiptError('Select a vendor.'); return; }
      const result = editingReceiptId
        ? updateVendorStockReceipt(editingReceiptId, {
            receiptDate: new Date(receiptDate).toISOString(),
            notes: receiptNotes.trim(),
            lines
          })
        : createVendorStockReceipt({
            vendorId: receiptVendorId,
            receiptDate: new Date(receiptDate).toISOString(),
            lines,
            notes: receiptNotes.trim(),
            challanNumber: receiptRef.trim() || undefined
          });
      if (!result.success) { setReceiptError(result.error || 'Purchase challan could not be saved.'); return; }
    } else {
      if (!receiptSupplier.trim()) { setReceiptError('Enter the supplier name.'); return; }
      createStockReceipt(
        {
          supplierName: receiptSupplier.trim(),
          referenceNumber: receiptRef.trim(),
          receiptDate: new Date(receiptDate).toISOString(),
          notes: receiptNotes.trim()
        },
        lines.map((line) => ({ ...line, unitCost: 0 }))
      );
    }
    setIsReceiptModalOpen(false);
  };

  const handleSaveAdjust = (e: React.FormEvent) => {
    e.preventDefault();
    setAdjustError('');
    const prod = products[adjustProductId];
    if (!prod) return;

    const result = createInventoryAdjustment({
      productId: adjustProductId,
      unitId: entryUnitFor(adjustProductId),
      quantity: Number(adjustQuantity),
      movementType: adjustType,
      notes: adjustNotes || 'Physical inventory reconciliation'
    });

    if (!result.success) {
      setAdjustError(result.error || 'Adjustment failed');
    } else {
      setIsAdjustModalOpen(false);
    }
  };

  const getMovementBadgeVariant = (type: InventoryMovementType) => {
    switch (type) {
      case 'STOCK_IN':
      case 'CUSTOMER_RETURN':
      case 'ADJUSTMENT_IN':
        return 'success';
      case 'CUSTOMER_DISPATCH':
      case 'ADJUSTMENT_OUT':
        return 'neutral';
      default:
        return 'neutral';
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <PageHeader
        title={t('companyInventory.title')}
        subtitle={t('companyInventory.subtitle')}
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => setIsAdjustModalOpen(true)}>
              <SlidersHorizontal className="w-3.5 h-3.5 text-muted-foreground" />
              <span>{t('companyInventory.adjust')}</span>
            </Button>
            <Button variant="secondary" size="sm" onClick={openVendorReturn}>
              <RotateCcw className="w-3.5 h-3.5 text-muted-foreground" />
              <span>Vendor Return</span>
            </Button>
            <Button variant="primary" size="md" onClick={handleOpenReceipt}>
              <Plus className="w-3.5 h-3.5" />
              <span>{t('companyInventory.receive')}</span>
            </Button>
          </>
        }
      />

      {/* Tabs */}
      <Tabs
        ariaLabel={t('companyInventory.tabsLabel')}
        activeId={activeTab}
        onSelect={(id) => setActiveTab(id as 'balances' | 'movements' | 'receipts')}
        tabs={[
          { id: 'balances', label: t('companyInventory.tabBalances'), count: allProducts.length },
          { id: 'movements', label: t('companyInventory.tabMovements'), count: movementsList.length },
          { id: 'receipts', label: t('companyInventory.tabReceipts'), count: Object.keys(stockReceipts).length },
        ]}
      />

      {/* Tab 1: Current Stock Balances */}
      {activeTab === 'balances' && (
        <TableShell>
          <CardHeader>
            <SearchInput
              icon={<Search className="w-3.5 h-3.5" />}
              type="text"
              placeholder={t('companyInventory.filterPh')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-56"
            />
            <span className="text-[11px] font-mono text-muted-foreground">
              {t('companyInventory.rule13')}
            </span>
          </CardHeader>

          <div className="overflow-x-auto">
            <Table className="text-left border-collapse">
            <caption className="sr-only">{t('companyInventory.balancesCaption')}</caption>
            <THead>
              <TR className="hover:bg-transparent">
                <TH scope="col">{t('companyInventory.thProduct')}</TH>
                  <TH scope="col">{t('companyInventory.thHsn')}</TH>
                  <TH scope="col">{t('companyInventory.thUom')}</TH>
                  <TH scope="col" className="text-right">{t('companyInventory.thStock')}</TH>
                  <TH scope="col" className="text-center">{t('companyInventory.thStatus')}</TH>
              </TR>
            </THead>
            <TBody>
                {filteredProducts.map((prod) => {
                  const stock = getCurrentCompanyStock(prod.id);
                  const uom = uoms[prod.primary_unit_id];
                  const isLow = stock < 50;
                  // Piece-mapped products lead with PCS (weight as reference).
                  const piecePcs = (() => {
                    const mapping = getPieceWeightMapping(prod.id);
                    if (!mapping) return null;
                    const pus = Object.values(productUnits).filter((pu) => pu.product_id === prod.id);
                    return toPcsDisplayQty(mapping, stock, prod.primary_unit_id, pus);
                  })();
                  // Box-packed products lead with "N BOX + M PCS" (PCS total as
                  // reference) — how the goods physically sit on the shelf.
                  const boxStock = (() => {
                    const box = getBoxMapping(prod.id);
                    if (!box) return null;
                    return formatBoxPcs(stock, box.pcsPerBox);
                  })();

                  return (
                    <TR key={prod.id}>
                      <TD className="font-semibold">
                        {prod.product_name}
                      </TD>
                      <TD className="font-mono text-muted-foreground text-[11px]">{prod.hsn_code || '-'}</TD>
                      <TD className="font-mono">
                        <Badge variant="neutral">{uom?.code || 'PCS'}</Badge>
                      </TD>
                      <TD className="text-right font-mono font-bold text-sm">
                        {boxStock !== null ? (
                          <>
                            <span className={stock > 0 ? 'text-foreground' : 'text-destructive'}>
                              {boxStock}
                            </span>{' '}
                            <span className="text-[11px] font-normal text-muted-foreground">
                              (≈ {stock.toLocaleString()} {uom?.code})
                            </span>
                          </>
                        ) : piecePcs !== null ? (
                          <>
                            <span className={stock > 0 ? 'text-foreground' : 'text-destructive'}>
                              {piecePcs.toLocaleString()} PCS
                            </span>{' '}
                            <span className="text-[11px] font-normal text-muted-foreground">
                              (≈ {stock.toLocaleString()} {uom?.code})
                            </span>
                          </>
                        ) : (
                          <>
                            <span className={stock > 0 ? 'text-foreground' : 'text-destructive'}>
                              {stock.toLocaleString()}
                            </span>{' '}
                            <span className="text-xs font-normal text-muted-foreground">{uom?.code}</span>
                          </>
                        )}
                      </TD>
                      <TD className="text-center">
                        <Badge variant={stock > 0 ? (isLow ? 'warning' : 'success') : 'danger'}>
                          {stock > 0 ? (isLow ? t('companyInventory.lowStock') : t('companyInventory.inStock')) : t('companyInventory.depleted')}
                        </Badge>
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </div>
        </TableShell>
      )}

      {/* Tab 2: Movement Ledger */}
      {activeTab === 'movements' && (
        <TableShell>
          <div className="overflow-x-auto">
            <Table className="text-left border-collapse">
              <caption className="sr-only">{t('companyInventory.movementsCaption')}</caption>
              <THead>
                <TR className="hover:bg-transparent">
                  <TH scope="col">{t('companyInventory.thDate')}</TH>
                  <TH scope="col">{t('companyInventory.thProduct')}</TH>
                  <TH scope="col">{t('companyInventory.thMovement')}</TH>
                  <TH scope="col" className="text-right">{t('companyInventory.thQty')}</TH>
                  <TH scope="col">{t('companyInventory.thRef')}</TH>
                  <TH scope="col">{t('companyInventory.thAuditBy')}</TH>
                </TR>
              </THead>
              <TBody>
                {movementsList.map((mov) => {
                  const prod = products[mov.product_id];
                  const uom = uoms[mov.unit_id];
                  const isPositive =
                    mov.movement_type === 'STOCK_IN' ||
                    mov.movement_type === 'CUSTOMER_RETURN' ||
                    mov.movement_type === 'ADJUSTMENT_IN';

                  return (
                    <TR key={mov.id} className="font-mono text-[11px]">
                      <TD className="text-muted-foreground">
                        {formatDateDMY(mov.movement_date)}
                      </TD>

                      <TD className="font-sans font-semibold">
                        {prod?.product_name || t('dashboard.itemFallback')}
                        <div className="text-[10px] font-mono text-muted-foreground">{prod?.hsn_code}</div>
                      </TD>

                      <TD>
                        <Badge variant={getMovementBadgeVariant(mov.movement_type)}>
                          {mov.movement_type.replace('_', ' ')}
                        </Badge>
                      </TD>

                      <TD className="text-right font-bold">
                        <span className={isPositive ? 'text-emerald-700 dark:text-emerald-300' : 'text-foreground'}>
                          {isPositive ? '+' : '-'}
                          {mov.quantity}
                        </span>{' '}
                        <span className="text-[10px] text-muted-foreground font-normal">{uom?.code}</span>
                      </TD>

                      <TD className="font-sans text-muted-foreground">
                        <div>{mov.notes}</div>
                        <div className="flex items-center gap-2 mt-0.5">
                          <span className="text-[10px] font-mono text-muted-foreground">{t('companyInventory.refLabel', { ref: mov.reference_id })}</span>
                          {mov.movement_type === 'CUSTOMER_DISPATCH' && (
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => {
                                const cim = customerInventoryMovements[mov.reference_id];
                                setSelectedChallanRef(cim?.reference_id || mov.reference_id);
                              }}
                              title={t('companyInventory.challanTitle')}
                              className="px-2 py-0.5 text-[10px] shadow-2xs"
                            >
                              <Printer className="w-3 h-3" />
                              <span>{t('companyInventory.challan')}</span>
                            </Button>
                          )}
                        </div>
                      </TD>

                      <TD className="text-muted-foreground">{mov.created_by}</TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </div>
        </TableShell>
      )}

      {/* Tab 3: Stock Receipts */}
      {activeTab === 'receipts' && (
        <Card className="overflow-hidden shadow-2xs">
          <div className="divide-y divide-border text-xs">
            {Object.values(stockReceipts).map((sr) => (
              <div key={sr.id} className="p-4 hover:bg-muted flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2 font-mono">
                    <span className="font-bold text-foreground text-sm">{sr.receipt_number}</span>
                    <Badge variant="success">{sr.status}</Badge>
                    <span className="text-muted-foreground">{t('companyInventory.receiptRef', { ref: sr.reference_number || t('common.na') })}</span>
                  </div>
                  <div className="text-foreground font-medium mt-1">{t('companyInventory.supplierLine', { name: sr.supplier_name })}</div>
                  <div className="text-muted-foreground text-[11px] mt-0.5">{sr.notes}</div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="text-right font-mono text-muted-foreground">
                    {formatDateDMY(sr.challan_date || sr.receipt_date)}
                  </div>
                  {sr.source === 'VENDOR' && sr.status === 'RECEIVED' && (
                    <div className="flex gap-1">
                      <Button variant="secondary" size="icon" title="Edit purchase challan" onClick={() => handleOpenReceiptEdit(sr)}>
                        <Pencil className="w-3.5 h-3.5" />
                      </Button>
                      <Button variant="secondary" size="icon" title="Delete purchase challan"
                        onClick={() => {
                          if (!window.confirm(`Delete purchase challan ${sr.challan_number || sr.receipt_number}? Stock and vendor payable will be reversed.`)) return;
                          deleteVendorStockReceipt(sr.id);
                        }}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
          {Object.values(vendorReturns).length > 0 && (
            <div className="border-t border-border p-4 space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Vendor Return Challans</div>
              {Object.values(vendorReturns).map((ret) => {
                const total = Object.values(vendorReturnItems)
                  .filter((i) => i.vendor_return_id === ret.id)
                  .reduce((s, i) => roundCurrency(s + i.total_cost), 0);
                return (
                  <div key={ret.id} className="flex items-center justify-between p-2 bg-muted rounded text-xs">
                    <div>
                      <div className="font-mono font-bold">{ret.return_number}{' '}
                        <Badge variant={ret.status === 'ACTIVE' ? 'success' : 'neutral'}>{ret.status}</Badge>
                      </div>
                      <div className="text-muted-foreground">{vendors[ret.vendor_id]?.vendor_name || ret.vendor_id} · {formatDateDMY(ret.return_date)}</div>
                    </div>
                    <div className="flex items-center gap-3 font-mono">
                      <span className="font-bold">{formatINR(total)}</span>
                      {ret.status === 'ACTIVE' && (
                        <Button variant="secondary" size="sm" className="text-[10px]" onClick={() => setCancelReturnId(ret.id)}>Cancel</Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {/* Receive Inward Stock Modal */}
      <Modal
        isOpen={isReceiptModalOpen}
        onClose={() => setIsReceiptModalOpen(false)}
        title={editingReceiptId ? 'Edit Vendor Purchase Challan' : t('companyInventory.receiptTitle')}
        subtitle={editingReceiptId ? 'Update challan date and line quantities' : t('companyInventory.receiptSubtitle')}
        maxWidth="2xl"
      >
        <form onSubmit={handleSaveReceipt} className="space-y-4 text-xs">
          <div className="flex gap-2">
            <Button type="button" variant={receiptMode === 'MANUAL' ? 'primary' : 'secondary'} size="sm"
              onClick={() => setReceiptMode('MANUAL')}>Manual Stock Add</Button>
            <Button type="button" variant={receiptMode === 'VENDOR' ? 'primary' : 'secondary'} size="sm"
              onClick={() => setReceiptMode('VENDOR')}>Vendor Purchase Challan</Button>
          </div>
          {receiptError && <Alert tone="destructive">{receiptError}</Alert>}
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <Label className="mb-1">{receiptMode === 'VENDOR' ? 'Vendor' : t('companyInventory.supplier')}</Label>
              {receiptMode === 'VENDOR' ? (
                <Select value={receiptVendorId} onChange={(e) => setReceiptVendorId(e.target.value)} className="w-full">
                  <option value="">Select vendor</option>
                  {activePurchaseVendors.map((v) => (
                    <option key={v.id} value={v.id}>{v.vendor_number} — {v.vendor_name}</option>
                  ))}
                </Select>
              ) : (
                <Input
                  type="text"
                  required
                  value={receiptSupplier}
                  onChange={(e) => setReceiptSupplier(e.target.value)}
                  className="w-full"
                  placeholder={t('companyInventory.supplierPh')}
                />
              )}
            </div>

            <div>
              <Label className="mb-1">{t('companyInventory.receiptDate')}</Label>
              <DateInput
                value={receiptDate}
                onChange={setReceiptDate}
                className="w-full font-mono"
                ariaLabel="Receipt date"
              />
            </div>

            <div>
              <Label className="mb-1">{t('companyInventory.poRef')}</Label>
              <Input
                type="text"
                value={receiptRef}
                onChange={(e) => setReceiptRef(e.target.value)}
                className="w-full font-mono"
              />
            </div>

            <div className="col-span-2">
              <Label className="mb-1">{t('companyInventory.notes')}</Label>
              <Input
                type="text"
                value={receiptNotes}
                onChange={(e) => setReceiptNotes(e.target.value)}
                className="w-full"
                placeholder={t('companyInventory.notesPh')}
              />
            </div>
          </div>

          {/* Items */}
          <div className="border-t border-border pt-3">
            <div className="flex justify-between items-center mb-2">
              <span className="font-semibold text-foreground uppercase tracking-wide text-[11px]">
                {t('companyInventory.itemsTitle')}
              </span>
              <Button type="button" variant="secondary" size="sm" onClick={handleAddReceiptItem} className="text-[11px] px-2 py-1">
                {t('companyInventory.addItem')}
              </Button>
            </div>

            <div className="space-y-2">
              {receiptItems.map((item, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-12 gap-2 items-center p-2.5 bg-muted border border-border rounded-md"
                >
                  <div className="col-span-6">
                    <label className="block text-[10px] text-muted-foreground mb-0.5">{t('companyInventory.itemProduct')}</label>
                    <Select
                      value={item.productId}
                      onChange={(e) => {
                        const updated = [...receiptItems];
                        updated[idx].productId = e.target.value;
                        updated[idx].unitId = entryUnitFor(e.target.value);
                        setReceiptItems(updated);
                      }}
                      className="w-full text-xs"
                    >
                      <option value="">-- Select a product --</option>
                      {allProducts.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.product_name} ({p.hsn_code || '-'})
                        </option>
                      ))}
                    </Select>
                  </div>

                  <div className="col-span-5">
                    <label className="block text-[10px] text-muted-foreground mb-0.5">
                      {t('companyInventory.itemQty')}
                      {(() => {
                        const box = getBoxMapping(item.productId);
                        if (box) return ` (${uoms[box.boxUnitId]?.code ?? 'BOX'})`;
                        const m = getPieceWeightMapping(item.productId);
                        return m ? ` (${uoms[m.pcsUnitId]?.code ?? 'PCS'})` : '';
                      })()}
                    </label>
                    <Input
                      type="number"
                      min="1"
                      required
                      value={item.quantity}
                      onChange={(e) => {
                        const updated = [...receiptItems];
                        updated[idx].quantity = Number(e.target.value);
                        setReceiptItems(updated);
                      }}
                      className="w-full font-mono"
                    />
                    {(() => {
                      const bp = boxPcsPreviewFor(item.productId, Number(item.quantity));
                      return bp ? (
                        <div className="text-[10px] font-mono font-semibold text-emerald-800 dark:text-emerald-300 mt-0.5">
                          {bp}
                        </div>
                      ) : null;
                    })()}
                    {(() => {
                      const pv = piecePreviewFor(item.productId, Number(item.quantity));
                      return pv ? (
                        <div className="text-[10px] font-mono font-semibold text-emerald-800 dark:text-emerald-300 mt-0.5">
                          {t('customerInventory.pieceWeightPreview', { pcs: Number(item.quantity), grams: pv.grams, kg: pv.kg })}
                        </div>
                      ) : null;
                    })()}
                  </div>

                  <div className="col-span-1 pt-4 text-center">
                    {receiptItems.length > 1 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => handleRemoveReceiptItem(idx)}
                        title={t('companyInventory.removeLine')}
                      >
                        ×
                      </Button>
                    )}
                  </div>
                  {receiptMode === 'VENDOR' && (() => {
                    const price = purchasePriceFor(item);
                    return (
                      <div className="col-span-12 flex justify-between border-t border-border pt-1 text-[11px] font-mono">
                        <span className={price === null ? 'text-destructive' : 'text-muted-foreground'}>
                          Purchase price: {price === null ? 'Not set for this vendor' : formatINR(price)}
                        </span>
                        <span className="font-semibold">
                          Amount: {price === null ? '—' : formatINR(price * Number(item.quantity))}
                        </span>
                      </div>
                    );
                  })()}
                </div>
              ))}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button type="button" variant="secondary" size="sm" onClick={() => setIsReceiptModalOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm">
              {t('companyInventory.confirmReceipt')}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Audit Adjustment Modal */}
      <Modal
        isOpen={isAdjustModalOpen}
        onClose={() => setIsAdjustModalOpen(false)}
        title={t('companyInventory.adjustTitle')}
        subtitle={t('companyInventory.adjustSubtitle')}
        maxWidth="md"
      >
        <form onSubmit={handleSaveAdjust} className="space-y-4 text-xs">
          {adjustError && (
            <Alert tone="destructive">
              {adjustError}
            </Alert>
          )}

          <div>
            <Label className="mb-1">{t('companyInventory.adjProduct')}</Label>
            <Select
              value={adjustProductId}
              onChange={(e) => setAdjustProductId(e.target.value)}
              className="w-full text-xs"
            >
              {allProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.product_name} (Current: {getCurrentCompanyStock(p.id)})
                </option>
              ))}
            </Select>
          </div>

          <div>
            <Label className="mb-1">{t('companyInventory.adjDirection')}</Label>
            <div className="grid grid-cols-2 gap-2">
              <label
                className={`p-2 border rounded text-center cursor-pointer ${
                  adjustType === 'ADJUSTMENT_IN'
                    ? 'border-primary bg-primary text-primary-foreground font-semibold'
                    : 'border-input bg-card text-foreground'
                }`}
              >
                <input
                  type="radio"
                  name="adjType"
                  value="ADJUSTMENT_IN"
                  checked={adjustType === 'ADJUSTMENT_IN'}
                  onChange={() => setAdjustType('ADJUSTMENT_IN')}
                  className="hidden"
                />
                {t('companyInventory.adjIn')}
              </label>

              <label
                className={`p-2 border rounded text-center cursor-pointer ${
                  adjustType === 'ADJUSTMENT_OUT'
                    ? 'border-primary bg-primary text-primary-foreground font-semibold'
                    : 'border-input bg-card text-foreground'
                }`}
              >
                <input
                  type="radio"
                  name="adjType"
                  value="ADJUSTMENT_OUT"
                  checked={adjustType === 'ADJUSTMENT_OUT'}
                  onChange={() => setAdjustType('ADJUSTMENT_OUT')}
                  className="hidden"
                />
                {t('companyInventory.adjOut')}
              </label>
            </div>
          </div>

          <div>
            <Label className="mb-1">
              {t('companyInventory.adjQty')}
              {(() => {
                const box = getBoxMapping(adjustProductId);
                if (box) return ` (${uoms[box.boxUnitId]?.code ?? 'BOX'})`;
                const m = getPieceWeightMapping(adjustProductId);
                return m ? ` (${uoms[m.pcsUnitId]?.code ?? 'PCS'})` : '';
              })()}
            </Label>
            <Input
              type="number"
              min="1"
              required
              value={adjustQuantity}
              onChange={(e) => setAdjustQuantity(Number(e.target.value))}
              className="w-full font-mono"
            />
            {(() => {
              const bp = boxPcsPreviewFor(adjustProductId, Number(adjustQuantity));
              return bp ? (
                <div className="text-[10px] font-mono font-semibold text-emerald-800 dark:text-emerald-300 mt-0.5">
                  {bp}
                </div>
              ) : null;
            })()}
          </div>

          <div>
            <Label className="mb-1">{t('companyInventory.adjReason')}</Label>
            <Input
              type="text"
              required
              value={adjustNotes}
              onChange={(e) => setAdjustNotes(e.target.value)}
              className="w-full"
              placeholder={t('companyInventory.adjReasonPh')}
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-border">
            <Button type="button" variant="secondary" size="sm" onClick={() => setIsAdjustModalOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" size="sm">
              {t('companyInventory.postAdjust')}
            </Button>
          </div>
        </form>
      </Modal>
      {/* Global Delivery Challan Print & Preview Modal */}
      {selectedChallanRef && (
        <Modal
          isOpen={Boolean(selectedChallanRef)}
          onClose={() => setSelectedChallanRef(null)}
          title={t('companyInventory.challanModalTitle', { ref: selectedChallanRef })}
          subtitle={t('companyInventory.challanModalSubtitle')}
          maxWidth="full"
        >
          <DeliveryChallanPrintView
            challanReference={selectedChallanRef}
            onClose={() => setSelectedChallanRef(null)}
          />
        </Modal>
      )}

      {/* Vendor Return Challan Modal */}
      <Modal isOpen={isReturnModalOpen} onClose={() => setIsReturnModalOpen(false)}
        title="Vendor Return Challan" subtitle="Return goods to the vendor — stock and payable reduce at the purchase price"
        maxWidth="2xl">
        <form onSubmit={handleSaveVendorReturn} className="space-y-3 text-xs">
          {returnError && <Alert tone="destructive">{returnError}</Alert>}
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <Label className="mb-1">Vendor</Label>
              <Select value={returnVendorId} onChange={(e) => setReturnVendorId(e.target.value)} className="w-full">
                <option value="">Select vendor</option>
                {activePurchaseVendors.map((v) => (
                  <option key={v.id} value={v.id}>{v.vendor_number} — {v.vendor_name}</option>
                ))}
              </Select>
            </div>
            <div>
              <Label className="mb-1">Return Date</Label>
              <DateInput value={returnDate} onChange={setReturnDate} className="w-full font-mono" ariaLabel="Vendor return date" />
            </div>
            <div className="col-span-3">
              <Label className="mb-1">Notes</Label>
              <Input value={returnNotes} onChange={(e) => setReturnNotes(e.target.value)} className="w-full" />
            </div>
          </div>
          <div className="border-t border-border pt-2">
            <div className="flex justify-between items-center mb-2">
              <span className="font-semibold uppercase text-[11px] text-muted-foreground">Returned items</span>
              <Button type="button" variant="secondary" size="sm"
                onClick={() => setReturnLines([...returnLines, { productId: '', unitId: '', quantity: '' }])}>
                Add Item
              </Button>
            </div>
            {returnLines.length === 0 ? (
              <div className="text-muted-foreground py-3 text-center">Add a product to return.</div>
            ) : returnLines.map((line, idx) => {
              const cost = line.productId && returnVendorId
                ? getVendorPurchaseCost(returnVendorId, line.productId, entryUnitFor(line.productId))
                : null;
              return (
                <div key={idx} className="grid grid-cols-12 gap-2 items-center p-2 mb-2 bg-muted border border-border rounded">
                  <div className="col-span-6">
                    <Select value={line.productId} onChange={(e) => {
                      const updated = [...returnLines];
                      updated[idx].productId = e.target.value;
                      updated[idx].unitId = entryUnitFor(e.target.value);
                      setReturnLines(updated);
                    }} className="w-full">
                      <option value="">-- Select a product --</option>
                      {allProducts.map((p) => <option key={p.id} value={p.id}>{p.product_name}</option>)}
                    </Select>
                  </div>
                  <div className="col-span-4">
                    <Input type="number" min="1" value={line.quantity} className="w-full font-mono"
                      onChange={(e) => {
                        const updated = [...returnLines];
                        updated[idx].quantity = e.target.value === '' ? '' : Number(e.target.value);
                        setReturnLines(updated);
                      }} />
                  </div>
                  <div className="col-span-2 text-right">
                    <Button type="button" variant="ghost" size="sm" onClick={() => setReturnLines(returnLines.filter((_, i) => i !== idx))}>×</Button>
                  </div>
                  <div className="col-span-12 flex justify-between text-[11px] font-mono text-muted-foreground">
                    <span>Purchase price: {cost === null ? '—' : formatINR(cost)}</span>
                    <span>Credit: {cost === null || !(Number(line.quantity) > 0) ? '—' : formatINR(cost * Number(line.quantity))}</span>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <Button type="button" variant="secondary" size="sm" onClick={() => setIsReturnModalOpen(false)}>{t('common.cancel')}</Button>
            <Button type="submit" variant="primary" size="sm">Save Vendor Return</Button>
          </div>
        </form>
      </Modal>

      <ReasonPromptModal
        isOpen={cancelReturnId !== null}
        title="Cancel vendor return"
        prompt="Reason for cancelling this return"
        confirmLabel="Cancel return"
        onClose={() => setCancelReturnId(null)}
        onConfirm={(reason) => {
          if (!cancelReturnId) return;
          const result = cancelVendorReturn(cancelReturnId, reason);
          if (!result.success) window.alert(result.error || 'Could not cancel return.');
        }}
      />
    </div>
  );
};
