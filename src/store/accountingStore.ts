import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { createJSONStorage, StateStorage } from 'zustand/middleware';

// Fire-and-forget SQLite persistence for the Electron shell.
// Uses the atomic store:persistChanges channel (multi-entity, transactional).
// No-ops in browser/web mode. Failures never break in-memory business logic.
function persistDiff(payload: Record<string, unknown[]>) {
  try {
    window.electronAPI?.store.persistChanges(payload)?.catch(() => {});
  } catch {
    // IPC unavailable â€” memory state remains the source of truth.
  }
}

// Atomic upserts + explicit row removals in ONE SQLite transaction. Used by
// edit/delete, where child rows (invoice items / allocations / payments) must
// disappear before their parent, or reappear alongside an updated parent.
function persistChanges(
  upserts: Record<string, unknown[]> = {},
  deletes: Array<{ table: string; id: string }> = []
) {
  try {
    window.electronAPI?.store.applyChanges?.({ upserts, deletes })?.catch(() => {});
  } catch {
    // IPC unavailable - memory state remains the source of truth.
  }
}

// Safe wrapper around localStorage to check and migrate old data to SQLite
const electronStorage: StateStorage = {
  getItem: async (name: string): Promise<string | null> => {
    if (window.electronAPI) {
      const oldLocalDataStr = localStorage.getItem(name);
      if (oldLocalDataStr) {
        try {
          const parsed = JSON.parse(oldLocalDataStr);
          const migrated = await window.electronAPI.store.migrateLocalStorage(parsed);
          if (migrated) {
            // Cutover complete: drop the legacy copy so later launches
            // boot straight from SQLite (no re-parse, no re-send).
            try {
              localStorage.removeItem(name);
            } catch {
              // storage failure must not block startup
            }
          }
        } catch (e) {
          console.error("Migration failed", e);
        }
      }

      const data = await window.electronAPI.store.loadAll();
      return JSON.stringify({ state: data, version: 1 });
    }
    return null;
  },
  setItem: (_name: string, _value: string): void => {
  },
  removeItem: (_name: string): void => {
  },
};

import {
  BusinessSettings,
  UnitOfMeasure,
  Customer,
  Product,
  ProductUnit,
  ProductPrice,
  CustomerProductPrice,
  CustomerPriceHistory,
  Vendor,
  VendorProductPrice,
  VendorPriceHistory,
  VendorPayment,
  VendorChallanSeries,
  VendorReturn,
  VendorReturnItem,
  VendorReturnSeries,
  StockReceipt,
  StockReceiptItem,
  InventoryMovement,
  CustomerInventoryMovement,
  DispatchDocument,
  Invoice,
  InvoiceItem,
  InvoiceCustomerInventoryAllocation,
  InvoiceSeries,
  InvoicePayment,
  InvoiceDocType,
  AuditLog,
  InvoiceStatus,
  PaymentMethod,
  OWNER_ID,
  OWNER_NAME
} from '../types/database';
import {
  SEED_BUSINESS_SETTINGS,
  SEED_UOMS,
  SEED_CUSTOMERS,
  SEED_PRODUCTS,
  SEED_PRODUCT_UNITS,
  SEED_PRODUCT_PRICES,
  SEED_STOCK_RECEIPTS,
  SEED_STOCK_RECEIPT_ITEMS,
  SEED_INVENTORY_MOVEMENTS,
  SEED_CUSTOMER_INVENTORY_MOVEMENTS,
  SEED_INVOICES,
  SEED_INVOICE_ITEMS,
  SEED_INVOICE_ALLOCATIONS,
  SEED_INVOICE_PAYMENTS,
  SEED_AUDIT_LOGS
} from '../data/seedData';
import {
  roundCurrency,
  convertQuantity,
  getPieceWeightMapping as resolvePieceWeightMapping,
  isValidGramsPerPiece,
  calculateLineItemFinancials,
  calculateInvoiceTotals,
  calculateInvoiceOutstanding,
  getFyForDate,
  kolkataCalendarDay,
  getCustomerStateCode,
  suggestCustomerNumber,
  suggestNextPlainNumber,
  allocateBulkAmount
} from '../utils/calculations';
import {
  invoiceNetPayable,
  computeDiscountAmount,
  normalizeDiscountPercent,
  percentFromAmount,
  clampDiscountAmount,
  applyInvoiceDiscount
} from '../utils/invoiceDiscount';
import { previewPeriodNetting as computePeriodNetting } from '../utils/periodNetting';
import type { PeriodNetting } from '../utils/periodNetting';

export interface LedgerEntry {
  date: string;
  type: 'INVOICE' | 'PAYMENT';
  referenceId: string;
  referenceNumber: string;
  description: string;
  debit: number;
  credit: number;
  balance: number;
}

export interface BillableMovementItem {
  movementId: string;
  movementDate: string;
  referenceId: string;
  productId: string;
  productName: string;
  hsn: string;
  unitId: string;
  unitCode: string;
  dispatchedQuantity: number;
  allocatedQuantity: number;
  availableBillableQuantity: number;
  applicablePrice: number;
  basePrice: number;
  isCustomPrice: boolean;
}

export interface CustomerProductSummary {
  productId: string;
  productName: string;
  hsn: string;
  unitCode: string;
  totalReceived: number;
  totalReturned: number;
  currentBalance: number;
  billedQuantity: number;
  unbilledQuantity: number;
}

interface AccountingState {
  // Relational Entities (single-owner: no users table, no roles)
  businessSettings: BusinessSettings;
  uoms: Record<string, UnitOfMeasure>;
  customers: Record<string, Customer>;
  vendors: Record<string, Vendor>;
  vendorPrices: Record<string, VendorProductPrice>;
  vendorPriceHistory: Record<string, VendorPriceHistory>;
  vendorPayments: Record<string, VendorPayment>;
  vendorChallanSeries: Record<string, VendorChallanSeries>;
  vendorReturns: Record<string, VendorReturn>;
  vendorReturnItems: Record<string, VendorReturnItem>;
  vendorReturnSeries: Record<string, VendorReturnSeries>;
  products: Record<string, Product>;
  productUnits: Record<string, ProductUnit>;
  productPrices: Record<string, ProductPrice>;
  customerPrices: Record<string, CustomerProductPrice>;
  customerPriceHistory: Record<string, CustomerPriceHistory>;
  stockReceipts: Record<string, StockReceipt>;
  stockReceiptItems: Record<string, StockReceiptItem>;
  inventoryMovements: Record<string, InventoryMovement>;
  customerInventoryMovements: Record<string, CustomerInventoryMovement>;
  dispatchDocuments: Record<string, DispatchDocument>;
  invoices: Record<string, Invoice>;
  invoiceItems: Record<string, InvoiceItem>;
  invoiceAllocations: Record<string, InvoiceCustomerInventoryAllocation>;
  invoiceSeries: Record<string, InvoiceSeries>;
  invoicePayments: Record<string, InvoicePayment>;
  auditLogs: AuditLog[];

  // Selectors / Queries
  getCurrentCompanyStock: (productId: string) => number;
  getCustomerProductInventory: (customerId: string, productId: string) => number;
  getCustomerInventorySummary: (customerId: string) => CustomerProductSummary[];
  getBillableMovementsForCustomer: (customerId: string) => BillableMovementItem[];
  /** Period netting preview: challans in/out for the window, per-product nets
      and the lines that would bill (see utils/periodNetting.ts). */
  previewPeriodNetting: (customerId: string, periodStart: string, periodEnd: string) => PeriodNetting;
  getInvoiceOutstanding: (invoiceId: string) => { totalPaid: number; outstanding: number };
  getCustomerOutstanding: (customerId: string) => number;
  getCustomerLedger: (customerId: string) => LedgerEntry[];
  getProductEffectivePrice: (productId: string, unitId: string, asOfDate?: string) => number;
  resolvePriceForCustomer: (productId: string, unitId: string, customerId: string) => { price: number; basePrice: number; isCustom: boolean };
  getCustomerPriceHistory: (customerId: string) => CustomerPriceHistory[];

  // Actions
  updateBusinessSettings: (data: Partial<BusinessSettings>) => void;
  // M2 DB-authoritative writes. In the desktop shell these go through the
  // validated main-process API first and only then update memory; in browser
  // preview (no bridge) they fall back to memory-only (localOnly: true).
  saveBusinessSettings: (
    data: Partial<BusinessSettings>
  ) => Promise<{ ok: boolean; error?: string; localOnly?: boolean }>;
  refreshBusinessConfig: () => Promise<void>;
  saveUom: (data: {
    code: string;
    name: string;
    description?: string;
  }) => Promise<{ ok: boolean; uom?: UnitOfMeasure; error?: string; localOnly?: boolean }>;
  setUomActive: (id: string, isActive: boolean) => Promise<{ ok: boolean; error?: string; localOnly?: boolean }>;
  createUOM: (data: Omit<UnitOfMeasure, 'id' | 'created_at' | 'updated_at'>) => UnitOfMeasure;
  createCustomer: (data: Omit<Customer, 'id' | 'created_at' | 'updated_at'>) => { success: boolean; customer?: Customer; error?: string };
  updateCustomer: (id: string, data: Partial<Customer>) => { success: boolean; error?: string };
  isCustomerNumberTaken: (customerNumber: string, excludeId?: string) => boolean;
  suggestNextCustomerNumber: () => string;
  deleteCustomer: (id: string) => { success: boolean; message?: string };

  // Vendors & purchases
  createVendor: (data: Omit<Vendor, 'id' | 'created_at' | 'updated_at'>) => { success: boolean; vendor?: Vendor; error?: string };
  updateVendor: (id: string, data: Partial<Vendor>) => { success: boolean; error?: string };
  isVendorNumberTaken: (vendorNumber: string, excludeId?: string) => boolean;
  suggestNextVendorNumber: () => string;
  setVendorProductPrice: (data: { vendorId: string; productId: string; unitId: string; price: number }) => { success: boolean; error?: string };
  clearVendorProductPrice: (vendorId: string, productId: string, unitId: string) => { success: boolean; error?: string };
  getVendorProductPrice: (vendorId: string, productId: string, unitId: string) => number | null;
  /** Weighted-average price actually paid to this vendor for a product/unit. */
  getVendorPurchaseCost: (vendorId: string, productId: string, unitId: string) => number | null;
  ensureVendorChallanSeries: (vendorId: string) => VendorChallanSeries;
  createVendorStockReceipt: (data: {
    vendorId: string;
    receiptDate: string;
    lines: Array<{ productId: string; unitId: string; quantity: number }>;
    notes?: string;
    challanNumber?: string;
  }) => { success: boolean; receiptId?: string; error?: string };
  recordVendorPayment: (data: {
    vendorId: string;
    amount: number;
    paymentDate: string;
    paymentMethod: string;
    referenceNumber?: string;
    notes?: string;
  }) => { success: boolean; paymentId?: string; error?: string };
  cancelVendorPayment: (paymentId: string, reason: string) => { success: boolean; error?: string };
  updateVendorStockReceipt: (receiptId: string, patch: {
    receiptDate?: string;
    notes?: string;
    lines?: Array<{ productId: string; unitId: string; quantity: number }>;
  }) => { success: boolean; error?: string };
  deleteVendorStockReceipt: (receiptId: string) => { success: boolean; error?: string };
  createVendorReturn: (data: {
    vendorId: string;
    returnDate: string;
    lines: Array<{ productId: string; unitId: string; quantity: number }>;
    notes?: string;
    returnNumber?: string;
  }) => { success: boolean; returnId?: string; error?: string };
  cancelVendorReturn: (returnId: string, reason: string) => { success: boolean; error?: string };
  getVendorOutstanding: (vendorId: string) => number;
  getVendorLedger: (vendorId: string) => Array<{
    id: string; date: string; type: 'PURCHASE' | 'PAYMENT' | 'RETURN'; reference: string; debit: number; credit: number;
  }>;
  getWeightedAverageCost: (productId: string, unitId: string) => number;

  createProduct: (
    productData: Omit<Product, 'id' | 'created_at' | 'updated_at'>,
    initialPrice: number,
    // Optional box packing (e.g. 10 = 1 BOX contains 10 PCS). When set (PCS-primary
    // products only), a BOX unit (factor = pcsPerBox) is attached and the initial
    // price is anchored per BOX â€” the PCS price derives from it everywhere.
    pcsPerBox?: number
  ) => Product;
  updateProduct: (id: string, data: Partial<Product>) => void;
  configureProductUnit: (data: Omit<ProductUnit, 'id' | 'created_at' | 'updated_at'>) => ProductUnit;
  // Box packing ("buy in BOX, sell in BOX or PCS"). Returns the PCS-per-box factor
  // and the two unit ids for PCS-primary products with a BOX row attached, else null.
  // Price anchoring keys off this: BOX price is set, PCS price = BOX Ã· factor.
  getBoxMapping: (productId: string) => { pcsPerBox: number; pcsUnitId: string; boxUnitId: string } | null;
  // Piece-weight mapping ("enter PCS, weight comes automatically"). Ensures the
  // PCS row (grams per piece, in primary units) and â€” for GRAM-primary products â€”
  // the KG row (1000). Billing (Phase 3) and challan entry (Phase 2) key off
  // getPieceWeightMapping.
  getPieceWeightMapping: (productId: string) => { gramsPerPiece: number; pcsUnitId: string; kgUnitId: string } | null;
  savePieceWeightMapping: (productId: string, gramsPerPiece: number) => { success: boolean; error?: string };
  removePieceWeightMapping: (productId: string) => { success: boolean; error?: string };
  createProductPrice: (data: Omit<ProductPrice, 'id' | 'created_at' | 'updated_at'>) => ProductPrice;
  setCustomerPrice: (data: { customerId: string; productId: string; unitId: string; price: number }) => { success: boolean; error?: string };
  clearCustomerPrice: (customerId: string, productId: string, unitId: string) => { success: boolean; error?: string };

  // Inventory Actions
  createStockReceipt: (
    receiptData: {
      supplierName: string;
      referenceNumber: string;
      receiptDate: string;
      notes: string;
    },
    items: Array<{
      productId: string;
      unitId: string;
      quantity: number;
      unitCost: number;
    }>
  ) => StockReceipt;

  dispatchInventoryToCustomer: (params: {
    customerId: string;
    productId: string;
    unitId: string;
    quantity: number;
    referenceId: string;
    movementDate?: string;
  }) => { success: boolean; movementId?: string; referenceId?: string; error?: string };

  dispatchBatchInventoryToCustomer: (params: {
    customerId: string;
    referenceId?: string;
    movementDate?: string;
    items: Array<{
      productId: string;
      unitId: string;
      quantity: number;
    }>;
  }) => { success: boolean; movementIds?: string[]; referenceId?: string; error?: string };

  // Dispatch-document numbering: one shared plain sequence for challans + returns.
  suggestNextDocumentNumber: (customerId: string, documentType: 'DISPATCH' | 'RETURN') => string;

  // Multi-item customer return (mirror of the batch dispatch). Every line
  // carries the taken-back unit rate â€” rate Ã— quantity becomes the customer's
  // return credit, spendable against their next invoice (manual apply).
  // Returns are allowed against billed or unbilled stock alike; the only cap
  // is what the customer still holds (delivered âˆ’ already returned).
  returnBatchFromCustomer: (params: {
    customerId: string;
    referenceId: string;
    movementDate?: string;
    items: Array<{
      productId: string;
      unitId: string;
      quantity: number;
      /** Taken-back unit rate; undefined/0 records the return without credit. */
      rate?: number;
    }>;
  }) => { success: boolean; movementIds?: string[]; referenceId?: string; error?: string };

  /** Customer's unspent return credit: Î£(rate Ã— quantity âˆ’ applied) over RETURN movements. */
  getCustomerReturnCredit: (customerId: string) => number;

  /** Distinct rates at which this customer+product moved (delivered prices for
      the return-rate dropdown): past invoice unit prices, then the current
      agreed override, then the product default. Ascending, deduplicated. */
  getCustomerDeliveredRates: (customerId: string, productId: string, unitId?: string) => number[];

  /** Manual credit apply: consumes the customer's return credit (oldest
      returns first, partial consumption allowed) and records an InvoicePayment
      so the invoice balance reflects it. */
  applyReturnCreditToInvoice: (params: {
    invoiceId: string;
    amount: number;
  }) => { success: boolean; paymentId?: string; error?: string };

  // Legacy single-product return â€” delegates to returnBatchFromCustomer.
  createCustomerReturn: (params: {
    customerId: string;
    productId: string;
    unitId: string;
    quantity: number;
    referenceId: string;
    movementDate?: string;
    /** Taken-back unit rate; defaults to the current agreed price. */
    rate?: number;
  }) => { success: boolean; error?: string };

  createInventoryAdjustment: (params: {
    productId: string;
    unitId: string;
    quantity: number;
    movementType: 'ADJUSTMENT_IN' | 'ADJUSTMENT_OUT';
    notes: string;
  }) => { success: boolean; error?: string };

  // Billing & Invoices Actions
  // FY series: ensureSeries (get-or-create, automatic rollover), startNewFySeries
  // (explicit rollover for the current FY), setSeriesNextNumber (owner control).
  // Cash memos share the invoice_series table with their own 'CM-<fy>' counter
  // rows (ensureCashMemoSeries) so a cash sale never burns a GST number.
  ensureSeries: (fy: string) => InvoiceSeries;
  ensureCashMemoSeries: (fy: string) => InvoiceSeries;
  startNewFySeries: () => { success: boolean; fy: string; existed: boolean };
  setSeriesNextNumber: (fy: string, nextNumber: number) => { success: boolean; error?: string };
  createInvoice: (params: {
    customerId: string;
    billingPeriodStart: string;
    billingPeriodEnd: string;
    items: Array<{
      productId: string;
      unitId: string;
      quantity: number;
      unitPrice: number;
      discount?: number;
      movementAllocations?: Array<{ movementId: string; allocatedQuantity: number }>;
    }>;
    otherCharges?: number;
    /** Whole-bill concession percent (0–100, default 0). Frozen on the invoice. */
    discountPercent?: number;
    /** Direct rupee concession — when supplied, the percent is derived from it. */
    discountAmount?: number;
    notes?: string;
    status?: InvoiceStatus;
    invoiceDate?: string; // backdated billing date (ISO); defaults to now; never the future
    /** Optional manual number (reuse a gap left by a deleted invoice). */
    invoiceNumber?: string;
    /** 'CASH_MEMO': zero-GST cash sale on its own CM series — lifecycle like
        any invoice (status per the caller, payment collected from the
        Payments tab in cash). Default 'GST_INVOICE'. */
    documentType?: InvoiceDocType;
  }) => { success: boolean; invoiceId?: string; error?: string };

  finalizeInvoice: (invoiceId: string) => { success: boolean; error?: string };
  cancelInvoice: (invoiceId: string, reason: string) => { success: boolean; error?: string };

  /** Edit an invoice. The document number and its FY NEVER change.
      DRAFT: customer, date (same FY), lines, prices, other charges, notes.
      FINALIZED: notes + other charges only, and only while no payment is active.
      Line product/unit/quantity are locked once the invoice is linked to
      challan allocations (the billed trail would otherwise drift from the
      invoice rows). */
  updateInvoice: (
    invoiceId: string,
    patch: {
      customerId?: string;
      invoiceDate?: string;
      notes?: string;
      otherCharges?: number;
      discountPercent?: number;
      discountAmount?: number;
      items?: Array<{
        productId: string;
        unitId: string;
        quantity: number;
        unitPrice: number;
        discount?: number;
      }>;
    }
  ) => { success: boolean; error?: string };

  /** Hard-delete an invoice and its child rows. The number is released back to
      its series only when it was the LAST number issued (so the next invoice
      reuses it); older numbers leave a gap and are never reused. */
  deleteInvoice: (invoiceId: string) => { success: boolean; error?: string };

  /** Edit a challan / return slip: date and per-line quantities only. The
      document number is frozen. Lines cannot be added or removed. Refuses when
      the document has been billed (any live invoice allocation) or, for a
      return, when its credit has already been applied. */
  updateChallan: (
    documentId: string,
    patch: {
      documentDate?: string;
      lines?: Array<{ movementId: string; quantity: number }>;
    }
  ) => { success: boolean; error?: string };

  /** Hard-delete an unbilled challan: removes its customer movements, the
      paired company stock movements and the header. Refuses when billed or
      when a return's credit has been consumed. Reuses the number only when it
      was the last document number issued. */
  deleteChallan: (documentId: string) => { success: boolean; error?: string };

  /** Challan-based period billing (the client's net-quantity model): nets
      every delivery and return challan in the window (plus unattached
      pre-period leftovers as brought-forward) per product, and generates the
      invoice on the NET quantity. Allocations link the invoice to BOTH the
      delivery and the return movements so the per-invoice challan ledger can
      be reproduced forever. Refuses when nothing is billable or a price is
      missing. */
  createInvoiceFromPeriod: (params: {
    customerId: string;
    periodStart: string;
    periodEnd: string;
    otherCharges?: number;
    discountPercent?: number;
    discountAmount?: number;
    notes?: string;
    status?: InvoiceStatus;
    invoiceDate?: string;
    documentType?: InvoiceDocType;
    invoiceNumber?: string;
  }) => { success: boolean; invoiceId?: string; error?: string };

  /** Create one invoice per customer firm from a single netted challan window. */
  createInvoicesForFirms: (params: {
    splits: Array<{
      customerId: string;
      items: Array<{
        productId: string;
        unitId: string;
        quantity: number;
        unitPrice: number;
        movementAllocations?: Array<{ movementId: string; allocatedQuantity: number }>;
      }>;
    }>;
    billingPeriodStart: string;
    billingPeriodEnd: string;
    invoiceDate?: string;
    status?: InvoiceStatus;
    otherCharges?: number;
    discountPercent?: number;
    discountAmount?: number;
    /** When set, only this firm's invoice receives the discount. */
    discountFirmId?: string;
    notes?: string;
    documentType?: InvoiceDocType;
    expectedQuantity?: number;
  }) => { success: boolean; invoiceIds: string[]; error?: string };

  // Payments Actions
  createInvoicePayment: (params: {
    invoiceId: string;
    amount: number;
    paymentMethod: PaymentMethod;
    referenceNumber: string;
    notes: string;
    paymentDate?: string;
    /** Return credit consumed alongside the cash (credit + cash â‰¤ outstanding,
        credit â‰¤ the customer's unspent balance; 0/omitted = cash only). */
    returnCredit?: number;
  }) => { success: boolean; paymentId?: string; error?: string };

  // Bulk collection: ONE receipt amount spread across SEVERAL of the same
  // customer's unsettled bills, settled oldest-first (FIFO). Each touched
  // invoice gets its own InvoicePayment row sharing one reference, so every
  // per-invoice book (outstanding, challan-ledger summary, reports) keeps
  // working untouched while the money arrived as a single milestone.
  createBulkInvoicePayment: (params: {
    customerId: string;
    invoiceIds: string[];
    amount: number;
    paymentMethod: PaymentMethod;
    referenceNumber: string;
    notes: string;
    paymentDate?: string;
  }) => {
    success: boolean;
    paymentIds?: string[];
    allocations?: Array<{ invoiceId: string; amount: number; fullySettled: boolean }>;
    error?: string;
  };

  cancelInvoicePayment: (paymentId: string, reason: string) => { success: boolean; error?: string };

  // System
  logAudit: (
    action: string,
    entityType: string,
    entityId: string,
    newData?: Record<string, unknown> | null,
    oldData?: Record<string, unknown> | null,
    metadata?: Record<string, unknown> | null
  ) => void;
  resetToSeedData: () => void;
}

// Resolve a dispatch-document number for (customer, type): a provided reference
// wins when free, otherwise the next free plain number is assigned. The shared
// counter only ever moves forward, so sequences from both families stay tight.
// Pure over its inputs â€” the caller persists the advanced floor.
function claimDocumentNumber(
  headers: DispatchDocument[],
  customerId: string,
  documentType: 'DISPATCH' | 'RETURN',
  floor: number,
  preferred?: string
): { ok: boolean; number?: string; nextFloor?: number; error?: string } {
  const trimmed = (preferred || '').trim();
  const scoped = headers.filter((h) => h.customer_id === customerId && h.document_type === documentType);
  if (trimmed) {
    const taken = scoped.some((h) => h.document_number.trim().toUpperCase() === trimmed.toUpperCase());
    if (taken) {
      return { ok: false, error: `Document number ${trimmed} already exists for this customer.` };
    }
    const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : 0;
    return { ok: true, number: trimmed, nextFloor: Math.max(floor, parsed + 1) };
  }
  const number = suggestNextPlainNumber(
    scoped.map((h) => h.document_number),
    floor
  );
  if (!number) return { ok: false, error: 'No free document number available.' };
  return { ok: true, number, nextFloor: Number(number) + 1 };
}

export const useAccountingStore = create<AccountingState>()(
  persist(
    (set, get) => ({
      businessSettings: { ...SEED_BUSINESS_SETTINGS },
      uoms: { ...SEED_UOMS },
      customers: { ...SEED_CUSTOMERS },
      vendors: {},
      vendorPrices: {},
      vendorPriceHistory: {},
      vendorPayments: {},
      vendorChallanSeries: {},
      vendorReturns: {},
      vendorReturnItems: {},
      vendorReturnSeries: {},
      products: { ...SEED_PRODUCTS },
      productUnits: { ...SEED_PRODUCT_UNITS },
      productPrices: { ...SEED_PRODUCT_PRICES },
      customerPrices: {},
      customerPriceHistory: {},
      stockReceipts: { ...SEED_STOCK_RECEIPTS },
      stockReceiptItems: { ...SEED_STOCK_RECEIPT_ITEMS },
      inventoryMovements: { ...SEED_INVENTORY_MOVEMENTS },
      customerInventoryMovements: { ...SEED_CUSTOMER_INVENTORY_MOVEMENTS },
      dispatchDocuments: {},
      invoices: { ...SEED_INVOICES },
      invoiceItems: { ...SEED_INVOICE_ITEMS },
      invoiceAllocations: { ...SEED_INVOICE_ALLOCATIONS },
      invoiceSeries: {},
      invoicePayments: { ...SEED_INVOICE_PAYMENTS },
      auditLogs: [...SEED_AUDIT_LOGS],

      // Selectors
      getCurrentCompanyStock: (productId: string) => {
        const { inventoryMovements, productUnits, products } = get();
        const product = products[productId];
        if (!product) return 0;

        const pUnits = Object.values(productUnits).filter((pu) => pu.product_id === productId);

        let netStockInPrimary = 0;
        for (const mov of Object.values(inventoryMovements)) {
          if (mov.product_id === productId) {
            const qtyInPrimary = convertQuantity(
              mov.quantity,
              mov.unit_id,
              product.primary_unit_id,
              pUnits
            );
            if (
              mov.movement_type === 'STOCK_IN' ||
              mov.movement_type === 'CUSTOMER_RETURN' ||
              mov.movement_type === 'ADJUSTMENT_IN'
            ) {
              netStockInPrimary += qtyInPrimary;
            } else if (
              mov.movement_type === 'CUSTOMER_DISPATCH' ||
              mov.movement_type === 'ADJUSTMENT_OUT' ||
              mov.movement_type === 'VENDOR_RETURN'
            ) {
              netStockInPrimary -= qtyInPrimary;
            }
          }
        }
        return roundCurrency(netStockInPrimary);
      },

      getCustomerProductInventory: (customerId: string, productId: string) => {
        const { customerInventoryMovements, productUnits, products } = get();
        const product = products[productId];
        if (!product) return 0;

        const pUnits = Object.values(productUnits).filter((pu) => pu.product_id === productId);

        let balance = 0;
        for (const mov of Object.values(customerInventoryMovements)) {
          if (mov.customer_id === customerId && mov.product_id === productId) {
            const qtyInPrimary = convertQuantity(
              mov.quantity,
              mov.unit_id,
              product.primary_unit_id,
              pUnits
            );
            if (mov.movement_type === 'DISPATCH' || mov.movement_type === 'ADJUSTMENT_IN') {
              balance += qtyInPrimary;
            } else if (mov.movement_type === 'RETURN' || mov.movement_type === 'ADJUSTMENT_OUT') {
              balance -= qtyInPrimary;
            }
          }
        }
        return roundCurrency(balance);
      },

      getCustomerInventorySummary: (customerId: string) => {
        const { customerInventoryMovements, invoiceAllocations, invoices, products, uoms, productUnits } = get();
        const summaryMap: Record<string, CustomerProductSummary> = {};

        // Calculate total dispatched and returned
        for (const mov of Object.values(customerInventoryMovements)) {
          if (mov.customer_id === customerId) {
            const prod = products[mov.product_id];
            if (!prod) continue;
            const primaryUom = uoms[prod.primary_unit_id];
            const pUnits = Object.values(productUnits).filter((pu) => pu.product_id === prod.id);
            const qtyPrimary = convertQuantity(mov.quantity, mov.unit_id, prod.primary_unit_id, pUnits);

            if (!summaryMap[mov.product_id]) {
              summaryMap[mov.product_id] = {
                productId: prod.id,
                productName: prod.product_name,
                hsn: prod.hsn_code || '',
                unitCode: primaryUom ? primaryUom.code : 'PCS',
                totalReceived: 0,
                totalReturned: 0,
                currentBalance: 0,
                billedQuantity: 0,
                unbilledQuantity: 0
              };
            }

            if (mov.movement_type === 'DISPATCH' || mov.movement_type === 'ADJUSTMENT_IN') {
              summaryMap[mov.product_id].totalReceived += qtyPrimary;
            } else if (mov.movement_type === 'RETURN' || mov.movement_type === 'ADJUSTMENT_OUT') {
              summaryMap[mov.product_id].totalReturned += qtyPrimary;
            }
          }
        }

        // Calculate billed quantity from explicit allocations for non-cancelled invoices
        for (const alloc of Object.values(invoiceAllocations)) {
          const inv = invoices[alloc.invoice_id];
          if (!inv || inv.status === 'CANCELLED' || inv.customer_id !== customerId) continue;
          const mov = customerInventoryMovements[alloc.customer_inventory_movement_id];
          if (!mov) continue;
          if (summaryMap[mov.product_id]) {
            const prod = products[mov.product_id];
            const pUnits = Object.values(productUnits).filter((pu) => pu.product_id === prod.id);
            const qtyPrimary = convertQuantity(alloc.allocated_quantity, mov.unit_id, prod.primary_unit_id, pUnits);
            summaryMap[mov.product_id].billedQuantity += qtyPrimary;
          }
        }

        return Object.values(summaryMap).map((item) => {
          const currentBalance = roundCurrency(item.totalReceived - item.totalReturned);
          const unbilledQuantity = Math.max(0, roundCurrency(currentBalance - item.billedQuantity));
          return {
            ...item,
            totalReceived: roundCurrency(item.totalReceived),
            totalReturned: roundCurrency(item.totalReturned),
            currentBalance,
            billedQuantity: roundCurrency(item.billedQuantity),
            unbilledQuantity
          };
        });
      },

      getBillableMovementsForCustomer: (customerId: string) => {
        const {
          customerInventoryMovements,
          invoiceAllocations,
          invoices,
          products,
          uoms
        } = get();

        const dispatchMovements = Object.values(customerInventoryMovements).filter(
          (m) => m.customer_id === customerId && m.movement_type === 'DISPATCH'
        );

        const result: BillableMovementItem[] = [];

        for (const mov of dispatchMovements) {
          const prod = products[mov.product_id];
          const uom = uoms[mov.unit_id];
          if (!prod) continue;

          // Sum allocations for this movement across active/draft/finalized invoices
          const totalAllocated = Object.values(invoiceAllocations)
            .filter((a) => {
              if (a.customer_inventory_movement_id !== mov.id) return false;
              const inv = invoices[a.invoice_id];
              return inv && inv.status !== 'CANCELLED';
            })
            .reduce((sum, a) => roundCurrency(sum + a.allocated_quantity), 0);

          const availableBillable = Math.max(0, roundCurrency(mov.quantity - totalAllocated));

          // Agreed customer price wins; base price otherwise (see resolvePriceForCustomer)
          const resolved = get().resolvePriceForCustomer(prod.id, mov.unit_id, customerId);

          if (availableBillable > 0) {
            result.push({
              movementId: mov.id,
              movementDate: mov.movement_date,
              referenceId: mov.reference_id,
              productId: prod.id,
              productName: prod.product_name,
              hsn: prod.hsn_code || '',
              unitId: mov.unit_id,
              unitCode: uom ? uom.code : 'PCS',
              dispatchedQuantity: mov.quantity,
              allocatedQuantity: totalAllocated,
              availableBillableQuantity: availableBillable,
              applicablePrice: resolved.price,
              basePrice: resolved.basePrice,
              isCustomPrice: resolved.isCustom
            });
          }
        }

        return result;
      },

      /** Period netting over the store's own slices (see utils/periodNetting.ts). */
      previewPeriodNetting: (customerId, periodStart, periodEnd) => {
        const {
          products,
          uoms,
          productUnits,
          customerInventoryMovements,
          invoiceAllocations,
          invoices,
          getPieceWeightMapping,
          getBoxMapping,
          resolvePriceForCustomer
        } = get();
        return computePeriodNetting({
          customerId,
          periodStart,
          periodEnd,
          products,
          uoms,
          productUnits,
          customerInventoryMovements,
          invoiceAllocations,
          invoices,
          getPieceWeightMapping,
          getBoxMapping,
          resolvePriceForCustomer: (pid, uid, cid) => resolvePriceForCustomer(pid, uid, cid)
        });
      },

      getProductEffectivePrice: (productId: string, unitId: string, asOfDate?: string) => {
        const { productPrices } = get();
        const targetDate = asOfDate ? new Date(asOfDate).getTime() : Date.now();

        // Box-packed products price per BOX (the anchor); the PCS price is never
        // stored â€” it always derives from the BOX price Ã· pcs-per-box, so the two
        // can never drift apart (e.g. â‚¹100/box of 10 â†’ â‚¹10/pc).
        const box = get().getBoxMapping(productId);
        if (box && unitId === box.pcsUnitId) {
          const boxPrice = get().getProductEffectivePrice(productId, box.boxUnitId, asOfDate);
          return roundCurrency(boxPrice / box.pcsPerBox);
        }

        const prices = Object.values(productPrices).filter(
          (pp) => pp.product_id === productId && pp.unit_id === unitId
        );

        for (const p of prices) {
          const from = new Date(p.effective_from).getTime();
          const to = p.effective_to ? new Date(p.effective_to).getTime() : Infinity;
          if (targetDate >= from && targetDate <= to) {
            return p.price;
          }
        }

        // Fallback to active price
        const active = prices.find((p) => !p.effective_to);
        return active ? active.price : 0;
      },

      getInvoiceOutstanding: (invoiceId: string) => {
        const { invoices, invoicePayments } = get();
        const invoice = invoices[invoiceId];
        if (!invoice) return { totalPaid: 0, outstanding: 0 };
        const payments = Object.values(invoicePayments).filter((p) => p.invoice_id === invoiceId);
        return calculateInvoiceOutstanding(invoiceNetPayable(invoice), invoice.status, payments);
      },

      getCustomerOutstanding: (customerId: string) => {
        const { invoices, invoicePayments } = get();
        let totalOutstanding = 0;

        for (const inv of Object.values(invoices)) {
          if (inv.customer_id === customerId && inv.status === 'FINALIZED') {
            const payments = Object.values(invoicePayments).filter((p) => p.invoice_id === inv.id);
            const { outstanding } = calculateInvoiceOutstanding(invoiceNetPayable(inv), inv.status, payments);
            totalOutstanding = roundCurrency(totalOutstanding + outstanding);
          }
        }
        return totalOutstanding;
      },

      getCustomerLedger: (customerId: string) => {
        const { invoices, invoicePayments } = get();
        const entries: Array<Omit<LedgerEntry, 'balance'>> = [];

        // Finalized Invoices generate DEBIT entries
        for (const inv of Object.values(invoices)) {
          if (inv.customer_id === customerId && inv.status === 'FINALIZED') {
            entries.push({
              date: inv.invoice_date,
              type: 'INVOICE',
              referenceId: inv.id,
              referenceNumber: inv.invoice_number,
              description: `Sales Invoice #${inv.invoice_number} finalized`,
              debit: invoiceNetPayable(inv),
              credit: 0
            });
          }
        }

        // Active Payments generate CREDIT entries
        for (const pay of Object.values(invoicePayments)) {
          if (pay.status === 'ACTIVE') {
            const inv = invoices[pay.invoice_id];
            if (inv && inv.customer_id === customerId) {
              entries.push({
                date: pay.payment_date,
                type: 'PAYMENT',
                referenceId: pay.id,
                referenceNumber: pay.reference_number || `PAY-${pay.id.slice(0, 6)}`,
                description: `Payment received via ${pay.payment_method} for Inv #${inv.invoice_number}`,
                debit: 0,
                credit: pay.amount
              });
            }
          }
        }

        // Sort chronologically: Date asc, then INVOICE before PAYMENT on same date
        entries.sort((a, b) => {
          const timeA = new Date(a.date).getTime();
          const timeB = new Date(b.date).getTime();
          if (timeA !== timeB) return timeA - timeB;
          return a.type === 'INVOICE' ? -1 : 1;
        });

        // Compute running balance
        let runningBalance = 0;
        const ledger: LedgerEntry[] = [];
        for (const entry of entries) {
          runningBalance = roundCurrency(runningBalance + entry.debit - entry.credit);
          ledger.push({
            ...entry,
            balance: runningBalance
          });
        }

        return ledger;
      },

      // Actions
      updateBusinessSettings: (data: Partial<BusinessSettings>) => {
        const current = get().businessSettings;
        const updated: BusinessSettings = {
          ...current,
          ...data,
          updated_at: new Date().toISOString()
        };
        set({ businessSettings: updated });
        persistDiff({ businessSettings: [updated as unknown as Record<string, unknown>] });
        get().logAudit(
          'SETTINGS_UPDATED',
          'BUSINESS_SETTINGS',
          current.id,
          updated as unknown as Record<string, unknown>,
          current as unknown as Record<string, unknown>
        );
      },

      createUOM: (data) => {
        const id = `uom-${data.code.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
        const newUOM: UnitOfMeasure = {
          ...data,
          id,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        };
        set((state) => ({
          uoms: { ...state.uoms, [id]: newUOM }
        }));
        persistDiff({ uoms: [newUOM as unknown as Record<string, unknown>] });
        get().logAudit('UOM_CREATED', 'UNIT_OF_MEASURE', id, newUOM as unknown as Record<string, unknown>);
        return newUOM;
      },

      // M2: database-first business configuration (see interface note).
      saveBusinessSettings: async (data) => {
        const bridge = window.electronAPI?.business_settings;
        if (!bridge?.update) {
          get().updateBusinessSettings(data);
          return { ok: true, localOnly: true };
        }
        try {
          const result = await bridge.update(data as unknown as Record<string, unknown>);
          if (!result.ok) {
            return { ok: false, error: result.message ?? 'Business settings could not be saved.' };
          }
          const updated = result.settings as unknown as BusinessSettings;
          const previous = get().businessSettings;
          set({ businessSettings: updated });
          get().logAudit(
            'SETTINGS_UPDATED',
            'BUSINESS_SETTINGS',
            updated.id,
            updated as unknown as Record<string, unknown>,
            previous as unknown as Record<string, unknown>
          );
          return { ok: true };
        } catch {
          return {
            ok: false,
            error: 'Desktop app is out of date. Please fully quit and restart Maruti Infotech, then try again.'
          };
        }
      },

      refreshBusinessConfig: async () => {
        const bridge = window.electronAPI?.business_settings;
        if (!bridge?.get) return;
        try {
          const [settings, uomRows] = await Promise.all([
            bridge.get(),
            window.electronAPI?.uoms?.list
              ? window.electronAPI.uoms.list()
              : Promise.resolve(null)
          ]);
          if (settings && typeof settings === 'object' && (settings as { id?: unknown }).id) {
            set({ businessSettings: settings as unknown as BusinessSettings });
          }
          if (Array.isArray(uomRows) && uomRows.length > 0) {
            const map: Record<string, UnitOfMeasure> = {};
            for (const row of uomRows) {
              const uom = row as unknown as UnitOfMeasure;
              if (uom.id) map[uom.id] = uom;
            }
            set({ uoms: map });
          }
        } catch {
          // Stale shell â€” memory state remains the source of truth.
        }
      },

      saveUom: async (data) => {
        const bridge = window.electronAPI?.uoms;
        if (!bridge?.create) {
          const created = get().createUOM({
            code: data.code,
            name: data.name,
            description: data.description ?? '',
            is_active: true
          });
          return { ok: true, uom: created, localOnly: true };
        }
        try {
          const result = await bridge.create(data);
          if (!result.ok) {
            return { ok: false, error: result.message ?? 'Unit of measure could not be saved.' };
          }
          const uom = result.uom as unknown as UnitOfMeasure;
          set((state) => ({ uoms: { ...state.uoms, [uom.id]: uom } }));
          get().logAudit('UOM_CREATED', 'UNIT_OF_MEASURE', uom.id, uom as unknown as Record<string, unknown>);
          return { ok: true, uom };
        } catch {
          return {
            ok: false,
            error: 'Desktop app is out of date. Please fully quit and restart Maruti Infotech, then try again.'
          };
        }
      },

      setUomActive: async (id, isActive) => {
        const bridge = window.electronAPI?.uoms;
        if (!bridge?.setActive) {
          const existing = get().uoms[id];
          if (!existing) return { ok: false, error: 'Unit of measure was not found.' };
          const updated: UnitOfMeasure = {
            ...existing,
            is_active: isActive,
            updated_at: new Date().toISOString()
          };
          set((state) => ({ uoms: { ...state.uoms, [id]: updated } }));
          return { ok: true, localOnly: true };
        }
        try {
          const result = await bridge.setActive(id, isActive);
          if (!result.ok) {
            return { ok: false, error: result.message ?? 'Unit of measure could not be updated.' };
          }
          const uom = result.uom as unknown as UnitOfMeasure;
          set((state) => ({ uoms: { ...state.uoms, [uom.id]: uom } }));
          get().logAudit(
            isActive ? 'UOM_ACTIVATED' : 'UOM_DEACTIVATED',
            'UNIT_OF_MEASURE',
            uom.id,
            uom as unknown as Record<string, unknown>
          );
          return { ok: true };
        } catch {
          return {
            ok: false,
            error: 'Desktop app is out of date. Please fully quit and restart Maruti Infotech, then try again.'
          };
        }
      },

      isCustomerNumberTaken: (customerNumber: string, excludeId?: string) => {
        const needle = customerNumber.trim().toUpperCase();
        if (!needle) return false;
        return Object.values(get().customers).some(
          (c) => c.id !== excludeId && (c.customer_number || '').trim().toUpperCase() === needle
        );
      },

      suggestNextCustomerNumber: () => {
        const floor = get().businessSettings.customer_next_number;
        return suggestCustomerNumber(
          Object.values(get().customers).map((c) => c.customer_number || ''),
          Number.isInteger(floor) && (floor as number) >= 1 ? (floor as number) : 1
        );
      },

      suggestNextDocumentNumber: (customerId: string, documentType: 'DISPATCH' | 'RETURN') => {
        const floor = get().businessSettings.document_next_number;
        return suggestNextPlainNumber(
          Object.values(get().dispatchDocuments)
            .filter((h) => h.customer_id === customerId && h.document_type === documentType)
            .map((h) => h.document_number),
          Number.isInteger(floor) && (floor as number) >= 1 ? (floor as number) : 1
        );
      },

      createCustomer: (data) => {
        let customerNumber = (data.customer_number || '').trim().toUpperCase();
        const autoAssigned = !customerNumber;
        if (autoAssigned) {
          // Automatic plain sequence (1, 2, 3â€¦): suggestion skips taken numbers.
          customerNumber = get().suggestNextCustomerNumber().toUpperCase();
          if (!customerNumber) {
            return { success: false, error: 'No free customer number available.' };
          }
        }
        if (get().isCustomerNumberTaken(customerNumber)) {
          return { success: false, error: `Customer number ${customerNumber} is already in use.` };
        }
        if (data.parent_customer_id && !get().customers[data.parent_customer_id]) {
          return { success: false, error: 'Parent customer not found.' };
        }
        // Advance the floor past the issued number so the next auto-assign continues the sequence.
        const issued = /^\d+$/.test(customerNumber) ? Number(customerNumber) : 0;
        const floor = get().businessSettings.customer_next_number;
        const nextFloor = Math.max(
          Number.isInteger(floor) && (floor as number) >= 1 ? (floor as number) : 1,
          issued + 1
        );
        const id = `cust-${Date.now()}`;
        const now = new Date().toISOString();
        const newCust: Customer = {
          ...data,
          customer_number: customerNumber,
          id,
          created_at: now,
          updated_at: now
        };
        const updatedSettings: BusinessSettings = {
          ...get().businessSettings,
          customer_next_number: nextFloor,
          updated_at: now
        };
        set((state) => ({
          customers: { ...state.customers, [id]: newCust },
          businessSettings: updatedSettings
        }));
        get().logAudit('CUSTOMER_CREATED', 'CUSTOMER', id, newCust as unknown as Record<string, unknown>);
        persistDiff({
          customers: [newCust as unknown as Record<string, unknown>],
          businessSettings: [updatedSettings as unknown as Record<string, unknown>]
        });
        return { success: true, customer: newCust };
      },

      updateCustomer: (id: string, data: Partial<Customer>) => {
        const oldCust = get().customers[id];
        if (!oldCust) return { success: false, error: 'Customer not found.' };
        if (data.customer_number !== undefined) {
          const customerNumber = (data.customer_number || '').trim().toUpperCase();
          if (!customerNumber) {
            return { success: false, error: 'Customer number is required.' };
          }
          if (get().isCustomerNumberTaken(customerNumber, id)) {
            return { success: false, error: `Customer number ${customerNumber} is already in use.` };
          }
          data = { ...data, customer_number: customerNumber };
        }
        if (data.parent_customer_id !== undefined) {
          if (data.parent_customer_id === id) {
            return { success: false, error: 'A customer cannot be its own parent.' };
          }
          if (data.parent_customer_id && !get().customers[data.parent_customer_id]) {
            return { success: false, error: 'Parent customer not found.' };
          }
          // Reject cycles in the firm hierarchy.
          let cursor: string | null | undefined = data.parent_customer_id;
          const seen = new Set<string>();
          while (cursor && !seen.has(cursor)) {
            if (cursor === id) return { success: false, error: 'Firm hierarchy cannot contain a cycle.' };
            seen.add(cursor);
            cursor = get().customers[cursor]?.parent_customer_id;
          }
        }
        const updatedCust: Customer = {
          ...oldCust,
          ...data,
          updated_at: new Date().toISOString()
        };
        set((state) => ({
          customers: { ...state.customers, [id]: updatedCust }
        }));
        persistDiff({ customers: [updatedCust as unknown as Record<string, unknown>] });
        get().logAudit(
          'CUSTOMER_UPDATED',
          'CUSTOMER',
          id,
          updatedCust as unknown as Record<string, unknown>,
          oldCust as unknown as Record<string, unknown>
        );
        return { success: true };
      },

      deleteCustomer: (id: string) => {
        const { invoices, customerInventoryMovements } = get();
        const hasInvoices = Object.values(invoices).some((i) => i.customer_id === id);
        const hasMovements = Object.values(customerInventoryMovements).some((m) => m.customer_id === id);
        if (hasInvoices || hasMovements) {
          // Soft disable instead of breaking relational integrity
          get().updateCustomer(id, { is_active: false });
          return { success: true, message: 'Customer has associated invoices or inventory movements; deactivated successfully.' };
        }
        set((state) => {
          const next = { ...state.customers };
          delete next[id];
          return { customers: next };
        });
        try {
          window.electronAPI?.customers.delete(id)?.catch(() => {});
        } catch {
          // IPC unavailable â€” memory state remains the source of truth.
        }
        get().logAudit('CUSTOMER_DELETED', 'CUSTOMER', id);
        return { success: true };
      },

      isVendorNumberTaken: (vendorNumber, excludeId) => {
        const needle = (vendorNumber || '').trim().toUpperCase();
        return Object.values(get().vendors).some(
          (v) => v.id !== excludeId && (v.vendor_number || '').toUpperCase() === needle
        );
      },

      suggestNextVendorNumber: () => {
        let n = 1;
        while (get().isVendorNumberTaken(`V-${n}`)) n += 1;
        return `V-${n}`;
      },

      createVendor: (data) => {
        const vendorNumber = (data.vendor_number || '').trim().toUpperCase() || get().suggestNextVendorNumber();
        if (!data.vendor_name?.trim()) return { success: false, error: 'Vendor name is required.' };
        if (get().isVendorNumberTaken(vendorNumber)) {
          return { success: false, error: `Vendor number ${vendorNumber} is already in use.` };
        }
        const now = new Date().toISOString();
        const vendor: Vendor = {
          ...data,
          vendor_number: vendorNumber,
          id: `vend-${Date.now()}`,
          is_active: data.is_active !== false,
          created_at: now,
          updated_at: now
        };
        set((state) => ({ vendors: { ...state.vendors, [vendor.id]: vendor } }));
        persistDiff({ vendors: [vendor as unknown as Record<string, unknown>] });
        get().logAudit('VENDOR_CREATED', 'VENDOR', vendor.id, vendor as unknown as Record<string, unknown>);
        return { success: true, vendor };
      },

      updateVendor: (id, data) => {
        const old = get().vendors[id];
        if (!old) return { success: false, error: 'Vendor not found.' };
        let patch = { ...data };
        if (patch.vendor_number !== undefined) {
          const number = (patch.vendor_number || '').trim().toUpperCase();
          if (!number) return { success: false, error: 'Vendor number is required.' };
          if (get().isVendorNumberTaken(number, id)) {
            return { success: false, error: `Vendor number ${number} is already in use.` };
          }
          patch = { ...patch, vendor_number: number };
        }
        const updated: Vendor = { ...old, ...patch, updated_at: new Date().toISOString() };
        set((state) => ({ vendors: { ...state.vendors, [id]: updated } }));
        persistDiff({ vendors: [updated as unknown as Record<string, unknown>] });
        get().logAudit('VENDOR_UPDATED', 'VENDOR', id, updated as unknown as Record<string, unknown>, old as unknown as Record<string, unknown>);
        return { success: true };
      },

      getVendorProductPrice: (vendorId, productId, unitId) => {
        const row = Object.values(get().vendorPrices).find(
          (p) => p.vendor_id === vendorId && p.product_id === productId && p.unit_id === unitId
        );
        return row ? roundCurrency(row.price) : null;
      },

      getVendorPurchaseCost: (vendorId, productId, unitId) => {
        const s = get();
        const receiptIds = new Set(
          Object.values(s.stockReceipts)
            .filter((r) => r.vendor_id === vendorId && r.source === 'VENDOR' && r.status === 'RECEIVED')
            .map((r) => r.id)
        );
        let qty = 0;
        let cost = 0;
        for (const item of Object.values(s.stockReceiptItems)) {
          if (!receiptIds.has(item.stock_receipt_id)) continue;
          if (item.product_id !== productId || item.unit_id !== unitId) continue;
          qty = roundCurrency(qty + item.quantity);
          cost = roundCurrency(cost + item.total_cost);
        }
        if (qty > 0) return roundCurrency(cost / qty);
        return s.getVendorProductPrice(vendorId, productId, unitId);
      },

      setVendorProductPrice: ({ vendorId, productId, unitId, price }) => {
        if (!(price >= 0) || !Number.isFinite(price)) {
          return { success: false, error: 'Enter a valid purchase price.' };
        }
        const now = new Date().toISOString();
        const state = get();
        const existing = Object.values(state.vendorPrices).find(
          (p) => p.vendor_id === vendorId && p.product_id === productId && p.unit_id === unitId
        );
        const row: VendorProductPrice = {
          id: existing?.id || `vpr-${Date.now()}`,
          vendor_id: vendorId, product_id: productId, unit_id: unitId,
          price: roundCurrency(price),
          created_at: existing?.created_at || now,
          updated_at: now
        };
        const history: VendorPriceHistory = {
          id: `vph-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          vendor_id: vendorId, product_id: productId, unit_id: unitId,
          old_price: existing ? existing.price : null,
          new_price: row.price, changed_at: now, changed_by: OWNER_ID
        };
        set((s) => ({
          vendorPrices: { ...s.vendorPrices, [row.id]: row },
          vendorPriceHistory: { ...s.vendorPriceHistory, [history.id]: history }
        }));
        persistDiff({
          vendorPrices: [row as unknown as Record<string, unknown>],
          vendorPriceHistory: [history as unknown as Record<string, unknown>]
        });
        get().logAudit('VENDOR_PRICE_SET', 'VENDOR', vendorId, row as unknown as Record<string, unknown>);
        return { success: true };
      },

      clearVendorProductPrice: (vendorId, productId, unitId) => {
        const existing = Object.values(get().vendorPrices).find(
          (p) => p.vendor_id === vendorId && p.product_id === productId && p.unit_id === unitId
        );
        if (!existing) return { success: true };
        set((s) => {
          const next = { ...s.vendorPrices };
          delete next[existing.id];
          return { vendorPrices: next };
        });
        try {
          window.electronAPI?.store.delete('vendorPrices', existing.id)?.catch(() => {});
        } catch { /* memory only */ }
        get().logAudit('VENDOR_PRICE_CLEARED', 'VENDOR', vendorId, null, existing as unknown as Record<string, unknown>);
        return { success: true };
      },

      ensureVendorChallanSeries: (vendorId) => {
        const existing = Object.values(get().vendorChallanSeries).find((s) => s.vendor_id === vendorId);
        if (existing) return existing;
        const row: VendorChallanSeries = {
          id: `vcs-${Date.now()}`, vendor_id: vendorId,
          next_number: 1, start_number: 1, created_at: new Date().toISOString()
        };
        set((s) => ({ vendorChallanSeries: { ...s.vendorChallanSeries, [row.id]: row } }));
        persistDiff({ vendorChallanSeries: [row as unknown as Record<string, unknown>] });
        return row;
      },

      createVendorStockReceipt: ({ vendorId, receiptDate, lines, notes = '', challanNumber }) => {
        const state = get();
        const vendor = state.vendors[vendorId];
        if (!vendor) return { success: false, error: 'Vendor not found.' };
        if (!vendor.is_active) return { success: false, error: 'Vendor is disabled.' };
        if (!lines || lines.length === 0) return { success: false, error: 'Add at least one product.' };
        for (const line of lines) {
          if (!(line.quantity > 0) || !Number.isFinite(line.quantity)) {
            return { success: false, error: 'Quantities must be greater than zero.' };
          }
          if (get().getVendorProductPrice(vendorId, line.productId, line.unitId) === null) {
            const product = state.products[line.productId];
            return { success: false, error: `Set a purchase price for ${product?.product_name || 'this product'} for this vendor first.` };
          }
        }
        const now = new Date().toISOString();
        const day = receiptDate || now;
        const series = get().ensureVendorChallanSeries(vendorId);
        const number = (challanNumber || '').trim() || `CH-${vendor.vendor_number}-${series.next_number}`;
        const updatedSeries: VendorChallanSeries = {
          ...series,
          next_number: Number.isInteger(series.next_number) ? series.next_number + 1 : series.start_number + 1
        };
        const receiptId = `sr-${Date.now()}`;
        const receipt: StockReceipt = {
          id: receiptId,
          receipt_number: number,
          receipt_date: day,
          supplier_name: vendor.vendor_name,
          reference_number: number,
          vendor_id: vendorId,
          challan_number: number,
          challan_date: day,
          source: 'VENDOR',
          notes,
          status: 'RECEIVED',
          created_at: now,
          updated_at: now
        };
        const items: Record<string, StockReceiptItem> = {};
        const movements: Record<string, InventoryMovement> = {};
        lines.forEach((line, index) => {
          const unitCost = get().getVendorProductPrice(vendorId, line.productId, line.unitId)!;
          const itemId = `sri-${receiptId}-${index + 1}`;
          items[itemId] = {
            id: itemId, stock_receipt_id: receiptId,
            product_id: line.productId, unit_id: line.unitId,
            quantity: line.quantity, unit_cost: unitCost,
            total_cost: roundCurrency(line.quantity * unitCost), created_at: now
          };
          const movId = `im-${Date.now()}-${index + 1}`;
          movements[movId] = {
            id: movId, product_id: line.productId, unit_id: line.unitId,
            quantity: line.quantity, movement_type: 'STOCK_IN',
            movement_date: day, reference_type: 'STOCK_RECEIPT', reference_id: receiptId,
            notes: `Purchase challan ${number} from ${vendor.vendor_name}`,
            created_at: now, created_by: OWNER_ID
          };
        });
        set((s) => ({
          stockReceipts: { ...s.stockReceipts, [receiptId]: receipt },
          stockReceiptItems: { ...s.stockReceiptItems, ...items },
          inventoryMovements: { ...s.inventoryMovements, ...movements },
          vendorChallanSeries: { ...s.vendorChallanSeries, [updatedSeries.id]: updatedSeries }
        }));
        persistDiff({
          stockReceipts: [receipt as unknown as Record<string, unknown>],
          stockReceiptItems: Object.values(items) as unknown as Record<string, unknown>[],
          inventoryMovements: Object.values(movements) as unknown as Record<string, unknown>[],
          vendorChallanSeries: [updatedSeries as unknown as Record<string, unknown>]
        });
        get().logAudit('VENDOR_STOCK_RECEIVED', 'STOCK_RECEIPT', receiptId, receipt as unknown as Record<string, unknown>);
        return { success: true, receiptId };
      },

      getWeightedAverageCost: (productId, unitId) => {
        const { stockReceipts, stockReceiptItems } = get();
        let qty = 0;
        let cost = 0;
        for (const item of Object.values(stockReceiptItems)) {
          if (item.product_id !== productId || item.unit_id !== unitId) continue;
          const receipt = stockReceipts[item.stock_receipt_id];
          if (receipt && receipt.status === 'CANCELLED') continue;
          qty = roundCurrency(qty + item.quantity);
          cost = roundCurrency(cost + item.total_cost);
        }
        return qty > 0 ? roundCurrency(cost / qty) : 0;
      },

      recordVendorPayment: ({ vendorId, amount, paymentDate, paymentMethod, referenceNumber = '', notes = '' }) => {
        if (!(amount > 0) || !Number.isFinite(amount)) {
          return { success: false, error: 'Payment amount must be greater than zero.' };
        }
        if (!get().vendors[vendorId]) return { success: false, error: 'Vendor not found.' };
        const now = new Date().toISOString();
        const payment: VendorPayment = {
          id: `vp-${Date.now()}`, vendor_id: vendorId,
          payment_date: paymentDate || now, amount: roundCurrency(amount),
          payment_method: paymentMethod, reference_number: referenceNumber, notes,
          status: 'ACTIVE', created_at: now, updated_at: now
        };
        set((s) => ({ vendorPayments: { ...s.vendorPayments, [payment.id]: payment } }));
        persistDiff({ vendorPayments: [payment as unknown as Record<string, unknown>] });
        get().logAudit('VENDOR_PAYMENT_RECORDED', 'VENDOR', vendorId, payment as unknown as Record<string, unknown>);
        return { success: true, paymentId: payment.id };
      },

      cancelVendorPayment: (paymentId, reason) => {
        const payment = get().vendorPayments[paymentId];
        if (!payment) return { success: false, error: 'Vendor payment not found.' };
        if (payment.status !== 'ACTIVE') {
          return { success: false, error: 'This payment has already been cancelled.' };
        }
        const cancelled: VendorPayment = {
          ...payment,
          status: 'CANCELLED',
          notes: payment.notes ? `${payment.notes} | Cancelled: ${reason}` : `Cancelled: ${reason}`,
          updated_at: new Date().toISOString()
        };
        set((s) => ({ vendorPayments: { ...s.vendorPayments, [paymentId]: cancelled } }));
        persistDiff({ vendorPayments: [cancelled as unknown as Record<string, unknown>] });
        get().logAudit(
          'VENDOR_PAYMENT_CANCELLED', 'VENDOR', payment.vendor_id,
          cancelled as unknown as Record<string, unknown>,
          payment as unknown as Record<string, unknown>,
          { reason }
        );
        return { success: true };
      },

      updateVendorStockReceipt: (receiptId, patch) => {
        const s = get();
        const receipt = s.stockReceipts[receiptId];
        if (!receipt || receipt.source !== 'VENDOR') {
          return { success: false, error: 'Vendor purchase challan not found.' };
        }
        if (receipt.status !== 'RECEIVED') {
          return { success: false, error: 'Cancelled challans cannot be edited.' };
        }
        const now = new Date().toISOString();
        const day = patch.receiptDate === undefined ? receipt.receipt_date : patch.receiptDate;
        const updatedReceipt: StockReceipt = {
          ...receipt,
          receipt_date: day,
          challan_date: day,
          notes: patch.notes === undefined ? receipt.notes : patch.notes,
          updated_at: now
        };
        const oldItems = Object.values(s.stockReceiptItems).filter((i) => i.stock_receipt_id === receiptId);
        const oldMovements = Object.values(s.inventoryMovements).filter(
          (m) => m.reference_type === 'STOCK_RECEIPT' && m.reference_id === receiptId
        );
        let newItems: StockReceiptItem[] = oldItems;
        let newMovements: InventoryMovement[] = oldMovements;
        if (patch.lines) {
          if (patch.lines.length === 0) return { success: false, error: 'Add at least one product.' };
          for (const line of patch.lines) {
            if (!(line.quantity > 0) || !Number.isFinite(line.quantity)) {
              return { success: false, error: 'Quantities must be greater than zero.' };
            }
          }
          newItems = patch.lines.map((line, index) => {
            const previous = oldItems.find(
              (i) => i.product_id === line.productId && i.unit_id === line.unitId
            );
            const cost = previous?.unit_cost ??
              s.getVendorPurchaseCost(receipt.vendor_id || '', line.productId, line.unitId) ?? 0;
            return {
              id: `sri-${receiptId}-${index + 1}-${Date.now()}`,
              stock_receipt_id: receiptId,
              product_id: line.productId,
              unit_id: line.unitId,
              quantity: roundCurrency(line.quantity),
              unit_cost: cost,
              total_cost: roundCurrency(line.quantity * cost),
              created_at: now
            };
          });
          newMovements = patch.lines.map((line, index) => ({
            id: `im-${receiptId}-${index + 1}-${Date.now()}`,
            product_id: line.productId,
            unit_id: line.unitId,
            quantity: roundCurrency(line.quantity),
            movement_type: 'STOCK_IN',
            movement_date: day,
            reference_type: 'STOCK_RECEIPT',
            reference_id: receiptId,
            notes: `Purchase challan ${receipt.challan_number || receipt.receipt_number}`,
            created_at: now,
            created_by: OWNER_ID
          }));
        }
        const nextItems = { ...s.stockReceiptItems };
        for (const item of oldItems) delete nextItems[item.id];
        for (const item of newItems) nextItems[item.id] = item;
        const nextMovements = { ...s.inventoryMovements };
        for (const mov of oldMovements) delete nextMovements[mov.id];
        for (const mov of newMovements) nextMovements[mov.id] = mov;
        set({
          stockReceipts: { ...s.stockReceipts, [receiptId]: updatedReceipt },
          stockReceiptItems: nextItems,
          inventoryMovements: nextMovements
        });
        persistChanges(
          {
            stockReceipts: [updatedReceipt as unknown as Record<string, unknown>],
            stockReceiptItems: newItems as unknown as Record<string, unknown>[],
            inventoryMovements: newMovements as unknown as Record<string, unknown>[]
          },
          [
            ...oldItems.map((i) => ({ table: 'stock_receipt_items', id: i.id })),
            ...oldMovements.map((m) => ({ table: 'inventory_movements', id: m.id }))
          ]
        );
        get().logAudit('VENDOR_CHALLAN_UPDATED', 'STOCK_RECEIPT', receiptId, updatedReceipt as unknown as Record<string, unknown>);
        return { success: true };
      },

      deleteVendorStockReceipt: (receiptId) => {
        const s = get();
        const receipt = s.stockReceipts[receiptId];
        if (!receipt || receipt.source !== 'VENDOR') {
          return { success: false, error: 'Vendor purchase challan not found.' };
        }
        const items = Object.values(s.stockReceiptItems).filter((i) => i.stock_receipt_id === receiptId);
        const movements = Object.values(s.inventoryMovements).filter(
          (m) => m.reference_type === 'STOCK_RECEIPT' && m.reference_id === receiptId
        );
        const nextSeries = { ...s.vendorChallanSeries };
        for (const series of Object.values(s.vendorChallanSeries)) {
          if (series.vendor_id === receipt.vendor_id &&
              receipt.challan_number === `CH-${s.vendors[receipt.vendor_id || '']?.vendor_number || ''}-${series.next_number - 1}`) {
            nextSeries[series.id] = { ...series, next_number: Math.max(series.start_number, series.next_number - 1) };
          }
        }
        const nextReceipts = { ...s.stockReceipts };
        delete nextReceipts[receiptId];
        const nextItems = { ...s.stockReceiptItems };
        for (const item of items) delete nextItems[item.id];
        const nextMovements = { ...s.inventoryMovements };
        for (const mov of movements) delete nextMovements[mov.id];
        set({ stockReceipts: nextReceipts, stockReceiptItems: nextItems, inventoryMovements: nextMovements, vendorChallanSeries: nextSeries });
        persistChanges(
          { vendorChallanSeries: Object.values(nextSeries).filter((x) => s.vendorChallanSeries[x.id] !== x) as unknown as Record<string, unknown>[] },
          [
            ...items.map((i) => ({ table: 'stock_receipt_items', id: i.id })),
            ...movements.map((m) => ({ table: 'inventory_movements', id: m.id })),
            { table: 'stock_receipts', id: receiptId }
          ]
        );
        get().logAudit('VENDOR_CHALLAN_DELETED', 'STOCK_RECEIPT', receiptId, null, receipt as unknown as Record<string, unknown>);
        return { success: true };
      },

      createVendorReturn: ({ vendorId, returnDate, lines, notes = '', returnNumber }) => {
        const s = get();
        const vendor = s.vendors[vendorId];
        if (!vendor) return { success: false, error: 'Vendor not found.' };
        if (!vendor.is_active) return { success: false, error: 'Vendor is disabled.' };
        if (!lines || lines.length === 0) return { success: false, error: 'Add at least one product.' };
        const priced = lines.map((line) => {
          if (!(line.quantity > 0) || !Number.isFinite(line.quantity)) {
            return { error: 'Return quantities must be greater than zero.' };
          }
          const cost = s.getVendorPurchaseCost(vendorId, line.productId, line.unitId);
          if (cost === null) {
            return { error: 'No purchase price found for this vendor product.' };
          }
          return { ...line, unitCost: cost, totalCost: roundCurrency(line.quantity * cost) };
        });
        const failed = priced.find((p) => 'error' in p);
        if (failed && 'error' in failed) return { success: false, error: failed.error };

        const now = new Date().toISOString();
        const day = returnDate || now;
        let series = Object.values(s.vendorReturnSeries).find((x) => x.vendor_id === vendorId);
        if (!series) {
          series = {
            id: `vrs-${Date.now()}`, vendor_id: vendorId, next_number: 1, start_number: 1, created_at: now
          };
        }
        const number = (returnNumber || '').trim() || `RET-${vendor.vendor_number}-${series.next_number}`;
        const nextSeries: VendorReturnSeries = { ...series, next_number: series.next_number + 1 };
        const returnId = `vret-${Date.now()}`;
        const doc: VendorReturn = {
          id: returnId, vendor_id: vendorId, return_number: number,
          return_date: day, notes, status: 'ACTIVE', created_at: now, updated_at: now
        };
        const items: VendorReturnItem[] = (priced as Array<{
          productId: string; unitId: string; quantity: number; unitCost: number; totalCost: number;
        }>).map((line, index) => ({
          id: `vri-${returnId}-${index + 1}`,
          vendor_return_id: returnId, product_id: line.productId, unit_id: line.unitId,
          quantity: roundCurrency(line.quantity), unit_cost: line.unitCost,
          total_cost: line.totalCost, created_at: now
        }));
        const movements: InventoryMovement[] = items.map((item, index) => ({
          id: `im-ret-${returnId}-${index + 1}`,
          product_id: item.product_id, unit_id: item.unit_id, quantity: item.quantity,
          movement_type: 'VENDOR_RETURN', movement_date: day,
          reference_type: 'VENDOR_RETURN', reference_id: returnId,
          notes: `Return to vendor ${vendor.vendor_name} (${number})`,
          created_at: now, created_by: OWNER_ID
        }));
        set({
          vendorReturns: { ...s.vendorReturns, [returnId]: doc },
          vendorReturnItems: { ...s.vendorReturnItems, ...Object.fromEntries(items.map((i) => [i.id, i])) },
          vendorReturnSeries: { ...s.vendorReturnSeries, [nextSeries.id]: nextSeries },
          inventoryMovements: { ...s.inventoryMovements, ...Object.fromEntries(movements.map((m) => [m.id, m])) }
        });
        persistDiff({
          vendorReturns: [doc as unknown as Record<string, unknown>],
          vendorReturnItems: items as unknown as Record<string, unknown>[],
          vendorReturnSeries: [nextSeries as unknown as Record<string, unknown>],
          inventoryMovements: movements as unknown as Record<string, unknown>[]
        });
        get().logAudit('VENDOR_RETURN_CREATED', 'VENDOR_RETURN', returnId, doc as unknown as Record<string, unknown>);
        return { success: true, returnId };
      },

      cancelVendorReturn: (returnId, reason) => {
        const s = get();
        const doc = s.vendorReturns[returnId];
        if (!doc) return { success: false, error: 'Vendor return not found.' };
        if (doc.status !== 'ACTIVE') return { success: false, error: 'Return is already cancelled.' };
        const updated: VendorReturn = {
          ...doc, status: 'CANCELLED',
          notes: doc.notes ? `${doc.notes} | Cancelled: ${reason}` : `Cancelled: ${reason}`,
          updated_at: new Date().toISOString()
        };
        const movements = Object.values(s.inventoryMovements).filter(
          (m) => m.reference_type === 'VENDOR_RETURN' && m.reference_id === returnId
        );
        const nextMovements = { ...s.inventoryMovements };
        for (const m of movements) delete nextMovements[m.id];
        set({ vendorReturns: { ...s.vendorReturns, [returnId]: updated }, inventoryMovements: nextMovements });
        persistChanges(
          { vendorReturns: [updated as unknown as Record<string, unknown>] },
          movements.map((m) => ({ table: 'inventory_movements', id: m.id }))
        );
        get().logAudit('VENDOR_RETURN_CANCELLED', 'VENDOR_RETURN', returnId, updated as unknown as Record<string, unknown>, doc as unknown as Record<string, unknown>, { reason });
        return { success: true };
      },

      getVendorOutstanding: (vendorId) => {
        const { stockReceipts, stockReceiptItems, vendorPayments, vendorReturns, vendorReturnItems } = get();
        const receiptIds = new Set(
          Object.values(stockReceipts)
            .filter((r) => r.vendor_id === vendorId && r.status === 'RECEIVED')
            .map((r) => r.id)
        );
        const purchased = Object.values(stockReceiptItems)
          .filter((i) => receiptIds.has(i.stock_receipt_id))
          .reduce((s, i) => roundCurrency(s + i.total_cost), 0);
        const returnIds = new Set(
          Object.values(vendorReturns)
            .filter((r) => r.vendor_id === vendorId && r.status === 'ACTIVE')
            .map((r) => r.id)
        );
        const returned = Object.values(vendorReturnItems)
          .filter((i) => returnIds.has(i.vendor_return_id))
          .reduce((s, i) => roundCurrency(s + i.total_cost), 0);
        const paid = Object.values(vendorPayments)
          .filter((p) => p.vendor_id === vendorId && p.status === 'ACTIVE')
          .reduce((s, p) => roundCurrency(s + p.amount), 0);
        return roundCurrency(Math.max(0, purchased - returned - paid));
      },

      getVendorLedger: (vendorId) => {
        const { stockReceipts, stockReceiptItems, vendorPayments, vendorReturns, vendorReturnItems } = get();
        const entries: Array<{
          id: string; date: string; type: 'PURCHASE' | 'PAYMENT' | 'RETURN'; reference: string; debit: number; credit: number;
        }> = [];
        for (const receipt of Object.values(stockReceipts)) {
          if (receipt.vendor_id !== vendorId || receipt.status !== 'RECEIVED') continue;
          const total = Object.values(stockReceiptItems)
            .filter((i) => i.stock_receipt_id === receipt.id)
            .reduce((s, i) => roundCurrency(s + i.total_cost), 0);
          entries.push({
            id: receipt.id, date: receipt.challan_date || receipt.receipt_date,
            type: 'PURCHASE', reference: receipt.challan_number || receipt.receipt_number,
            debit: total, credit: 0
          });
        }
        for (const ret of Object.values(vendorReturns)) {
          if (ret.vendor_id !== vendorId || ret.status !== 'ACTIVE') continue;
          const total = Object.values(vendorReturnItems)
            .filter((i) => i.vendor_return_id === ret.id)
            .reduce((s, i) => roundCurrency(s + i.total_cost), 0);
          entries.push({
            id: ret.id, date: ret.return_date, type: 'RETURN',
            reference: ret.return_number, debit: 0, credit: total
          });
        }
        for (const payment of Object.values(vendorPayments)) {
          if (payment.vendor_id !== vendorId || payment.status !== 'ACTIVE') continue;
          entries.push({
            id: payment.id, date: payment.payment_date, type: 'PAYMENT',
            reference: payment.reference_number || `VP-${payment.id.slice(-6)}`,
            debit: 0, credit: payment.amount
          });
        }
        return entries.sort((a, b) => a.date.localeCompare(b.date));
      },

      createProduct: (productData, initialPrice, pcsPerBox) => {
        const id = `prod-${Date.now()}`;
        const newProd: Product = {
          ...productData,
          // HSN: the caller's explicit code wins (blank = none); omitted ? the
          // business-level default fills in (the product form prefills the
          // same value — still editable per product from the detail panel).
          hsn_code:
            productData.hsn_code === undefined
              ? (get().businessSettings.default_hsn_code || null)
              : (productData.hsn_code?.trim() || null),
          id,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        };

        // Box packing is only valid for PCS-primary products (stock stays in PCS;
        // BOX is the buy/sell lens on top).
        const primaryCode = get().uoms[productData.primary_unit_id]?.code?.toUpperCase();
        const boxPcs = pcsPerBox && primaryCode === 'PCS' && Number.isInteger(pcsPerBox) && pcsPerBox >= 2
          ? pcsPerBox
          : null;

        // Primary product unit
        const primaryPuId = `pu-${id}-primary`;
        const primaryPU: ProductUnit = {
          id: primaryPuId,
          product_id: id,
          unit_id: productData.primary_unit_id,
          conversion_to_primary: 1,
          is_stock_unit: true,
          is_billing_unit: true,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        };

        // BOX unit (optional): factor = pcs per box, usable for stock intake
        // (dealer deliveries are box-only) and billing (BOX or PCS lines).
        const boxPuId = `pu-${id}-box`;
        const boxPU: ProductUnit | null = boxPcs
          ? {
              id: boxPuId,
              product_id: id,
              unit_id: 'uom-box',
              conversion_to_primary: boxPcs,
              is_stock_unit: true,
              is_billing_unit: true,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString()
            }
          : null;

        // Price anchor: per BOX for box-packed products (PCS derives), else primary.
        const priceId = `pp-${id}-1`;
        const primaryPrice: ProductPrice = {
          id: priceId,
          product_id: id,
          unit_id: boxPcs ? 'uom-box' : productData.primary_unit_id,
          price: initialPrice,
          effective_from: new Date().toISOString(),
          effective_to: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        };

        const newUnits: Record<string, ProductUnit> = boxPU
          ? { [primaryPuId]: primaryPU, [boxPuId]: boxPU }
          : { [primaryPuId]: primaryPU };
        const newPrices: Record<string, ProductPrice> = { [priceId]: primaryPrice };

        set((state) => ({
          products: { ...state.products, [id]: newProd },
          productUnits: { ...state.productUnits, ...newUnits },
          productPrices: { ...state.productPrices, ...newPrices }
        }));

        if(window.electronAPI) {
          persistDiff({
            products: [newProd as unknown as Record<string, unknown>],
            productPrices: Object.values(newPrices) as unknown as Record<string, unknown>[],
            productUnits: Object.values(newUnits) as unknown as Record<string, unknown>[]
          });
        }
        get().logAudit('PRODUCT_CREATED', 'PRODUCT', id, newProd as unknown as Record<string, unknown>);
        return newProd;
      },

      updateProduct: (id: string, data: Partial<Product>) => {
        const oldProd = get().products[id];
        if (!oldProd) return;
        const updated: Product = {
          ...oldProd,
          ...data,
          updated_at: new Date().toISOString()
        };
        set((state) => ({
          products: { ...state.products, [id]: updated }
        }));
        persistDiff({ products: [updated as unknown as Record<string, unknown>] });
        get().logAudit(
          'PRODUCT_UPDATED',
          'PRODUCT',
          id,
          updated as unknown as Record<string, unknown>,
          oldProd as unknown as Record<string, unknown>
        );
      },

      configureProductUnit: (data) => {
        const id = `pu-${Date.now()}`;
        const newPU: ProductUnit = {
          ...data,
          id,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        };
        set((state) => ({
          productUnits: { ...state.productUnits, [id]: newPU }
        }));
        persistDiff({ productUnits: [newPU as unknown as Record<string, unknown>] });
        get().logAudit('PRODUCT_UNIT_CONFIGURED', 'UNIT_OF_MEASURE', id, newPU as unknown as Record<string, unknown>);
        return newPU;
      },

      // Box packing (buy in BOX, sell in BOX or PCS). PCS-primary products with
      // an attached BOX row (integer factor â‰¥ 2). The BOX price is the pricing
      // anchor; the PCS price derives from it (see the price resolvers).
      getBoxMapping: (productId: string) => {
        const { products, productUnits, uoms } = get();
        const product = products[productId];
        if (!product) return null;
        const primaryCode = (uoms[product.primary_unit_id]?.code || '').trim().toUpperCase();
        if (primaryCode !== 'PCS') return null;
        const boxRow = Object.values(productUnits).find(
          (pu) =>
            pu.product_id === productId &&
            (uoms[pu.unit_id]?.code || '').trim().toUpperCase() === 'BOX' &&
            Number.isInteger(pu.conversion_to_primary) &&
            pu.conversion_to_primary >= 2
        );
        if (!boxRow) return null;
        return {
          pcsPerBox: boxRow.conversion_to_primary,
          pcsUnitId: product.primary_unit_id,
          boxUnitId: boxRow.unit_id
        };
      },

      getPieceWeightMapping: (productId: string) => {
        const { products, productUnits, uoms } = get();
        const product = products[productId];
        if (!product) return null;
        const pus = Object.values(productUnits).filter((pu) => pu.product_id === productId);
        return resolvePieceWeightMapping(pus, uoms, product.primary_unit_id);
      },

      savePieceWeightMapping: (productId: string, gramsPerPiece: number) => {
        const { products, productUnits, uoms } = get();
        const product = products[productId];
        if (!product || !product.is_active) {
          return { success: false, error: 'Product not found or inactive.' };
        }
        const primary = uoms[product.primary_unit_id];
        const primaryCode = (primary?.code || '').trim().toUpperCase();
        const primaryIsGram = primaryCode === 'GRAM';
        const primaryIsKg = primaryCode === 'KG';
        if (!primary || (!primaryIsGram && !primaryIsKg)) {
          return { success: false, error: 'Piece mapping needs a GRAM or KG primary product.' };
        }
        if (!isValidGramsPerPiece(gramsPerPiece)) {
          return { success: false, error: 'Grams per piece must be a number more than zero.' };
        }
        // Factor is stored in PRIMARY units (grams as-is; grams/1000 for KG).
        const pcsFactor = primaryIsGram ? gramsPerPiece : gramsPerPiece / 1000;
        if (!(pcsFactor > 0) || !Number.isFinite(pcsFactor)) {
          return { success: false, error: 'Grams per piece must be a number more than zero.' };
        }
        const pcs = Object.values(uoms).find((u) => u.code === 'PCS' && u.is_active);
        const kg = Object.values(uoms).find((u) => u.code === 'KG' && u.is_active);
        if (!pcs || !kg) {
          return { success: false, error: 'PCS and KG units must exist and stay active.' };
        }
        const now = new Date().toISOString();
        const existing = Object.values(productUnits).filter((pu) => pu.product_id === productId);
        const taken = new Set(Object.values(productUnits).map((pu) => pu.id));
        const claimId = (base: string): string => {
          let id = base;
          let n = 2;
          while (taken.has(id)) {
            id = `${base}-${n}`;
            n += 1;
          }
          taken.add(id);
          return id;
        };
        const rows: ProductUnit[] = [];
        const pcsRow = existing.find((pu) => pu.unit_id === pcs.id);
        if (pcsRow) {
          if (
            pcsRow.conversion_to_primary !== pcsFactor ||
            !pcsRow.is_stock_unit ||
            pcsRow.is_billing_unit
          ) {
            rows.push({
              ...pcsRow,
              conversion_to_primary: pcsFactor,
              is_stock_unit: true,
              is_billing_unit: false,
              updated_at: now
            });
          }
        } else {
          rows.push({
            id: claimId(`pu-${productId}-pcs`),
            product_id: productId,
            unit_id: pcs.id,
            conversion_to_primary: pcsFactor,
            is_stock_unit: true,
            is_billing_unit: false,
            created_at: now,
            updated_at: now
          });
        }
        if (primaryIsGram) {
          // KG billing/display row (1 KG = 1000 gram). For KG-primary products
          // the primary row itself is the KG row â€” nothing to ensure.
          const kgRow = existing.find((pu) => pu.unit_id === kg.id);
          if (kgRow) {
            if (kgRow.conversion_to_primary !== 1000 || !kgRow.is_billing_unit) {
              rows.push({
                ...kgRow,
                conversion_to_primary: 1000,
                is_billing_unit: true,
                updated_at: now
              });
            }
          } else {
            rows.push({
              id: claimId(`pu-${productId}-kg`),
              product_id: productId,
              unit_id: kg.id,
              conversion_to_primary: 1000,
              is_stock_unit: false,
              is_billing_unit: true,
              created_at: now,
              updated_at: now
            });
          }
        } else {
          // KG primary: keep the primary row billing-enabled so KG pricing
          // stays visible in Customer Pricing.
          const primaryRow = existing.find((pu) => pu.unit_id === product.primary_unit_id);
          if (primaryRow && !primaryRow.is_billing_unit) {
            rows.push({ ...primaryRow, is_billing_unit: true, updated_at: now });
          }
        }
        if (rows.length === 0) return { success: true }; // already exact
        set((state) => {
          const next = { ...state.productUnits };
          for (const r of rows) next[r.id] = r;
          return { productUnits: next };
        });
        persistDiff({ productUnits: rows as unknown as Record<string, unknown>[] });
        get().logAudit('PIECE_WEIGHT_SET', 'PRODUCT_UNIT', rows[0].id, {
          productId,
          productName: product.product_name,
          gramsPerPiece
        });
        return { success: true };
      },

      removePieceWeightMapping: (productId: string) => {
        const st = get();
        const mapping = st.getPieceWeightMapping(productId);
        if (!mapping) return { success: true }; // nothing mapped
        // Recorded PCS movements derive their weight from this mapping â€” removing
        // it would silently reinterpret them 1:1 (convertQuantity fallback).
        const pcsUsed =
          Object.values(st.customerInventoryMovements).some(
            (m) => m.product_id === productId && m.unit_id === mapping.pcsUnitId
          ) ||
          Object.values(st.inventoryMovements).some(
            (m) => m.product_id === productId && m.unit_id === mapping.pcsUnitId
          );
        if (pcsUsed) {
          return {
            success: false,
            error: 'Mapping is used by recorded stock movements and cannot be removed.'
          };
        }
        const row = Object.values(st.productUnits).find(
          (pu) => pu.product_id === productId && pu.unit_id === mapping.pcsUnitId
        );
        if (!row) return { success: true };
        set((state) => {
          const next = { ...state.productUnits };
          delete next[row.id];
          return { productUnits: next };
        });
        try {
          window.electronAPI?.store.delete('productUnits', row.id)?.catch(() => {});
        } catch {
          // IPC unavailable â€” memory state remains the source of truth.
        }
        get().logAudit('PIECE_WEIGHT_REMOVED', 'PRODUCT_UNIT', row.id, { productId });
        return { success: true };
      },

      createProductPrice: (data) => {
        const id = `pp-${Date.now()}`;
        const newPrice: ProductPrice = {
          ...data,
          id,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        };

        // Close any currently active price for this product and unit
        const updatedPrices = { ...get().productPrices };
        const closedPrices: ProductPrice[] = [];
        for (const [key, existing] of Object.entries(updatedPrices)) {
          if (
            existing.product_id === data.product_id &&
            existing.unit_id === data.unit_id &&
            !existing.effective_to
          ) {
            updatedPrices[key] = {
              ...existing,
              effective_to: new Date(new Date(data.effective_from).getTime() - 1000).toISOString(),
              updated_at: new Date().toISOString()
            };
            closedPrices.push(updatedPrices[key]);
          }
        }
        updatedPrices[id] = newPrice;

        set({ productPrices: updatedPrices });
        persistDiff({
          productPrices: [newPrice, ...closedPrices] as unknown as Record<string, unknown>[]
        });
        get().logAudit('PRODUCT_PRICE_UPDATED', 'PRODUCT_PRICE', id, newPrice as unknown as Record<string, unknown>);
        return newPrice;
      },

      resolvePriceForCustomer: (productId: string, unitId: string, customerId: string) => {
        // Box-packed products: customers agree a BOX price; billing in PCS derives
        // from that same BOX resolution (override if present, base otherwise).
        const box = get().getBoxMapping(productId);
        if (box && unitId === box.pcsUnitId) {
          const boxRes = get().resolvePriceForCustomer(productId, box.boxUnitId, customerId);
          return {
            price: roundCurrency(boxRes.price / box.pcsPerBox),
            basePrice: roundCurrency(boxRes.basePrice / box.pcsPerBox),
            isCustom: boxRes.isCustom
          };
        }
        const basePrice = get().getProductEffectivePrice(productId, unitId);
        const override = Object.values(get().customerPrices).find(
          (cp) => cp.customer_id === customerId && cp.product_id === productId && cp.unit_id === unitId
        );
        if (override) {
          return { price: override.price, basePrice, isCustom: true };
        }
        return { price: basePrice, basePrice, isCustom: false };
      },

      getCustomerPriceHistory: (customerId: string) => {
        return Object.values(get().customerPriceHistory)
          .filter((h) => h.customer_id === customerId)
          .sort((a, b) => new Date(b.changed_at).getTime() - new Date(a.changed_at).getTime());
      },

      setCustomerPrice: ({ customerId, productId, unitId, price }) => {
        const { customers, products, customerPrices } = get();
        const customer = customers[customerId];
        if (!customer || !customer.is_active) {
          return { success: false, error: 'Customer not found or inactive.' };
        }
        const product = products[productId];
        if (!product || !product.is_active) {
          return { success: false, error: 'Product not found or inactive.' };
        }
        if (!Number.isFinite(price) || price < 0) {
          return { success: false, error: 'Agreed price must be zero or more.' };
        }
        const rounded = roundCurrency(price);
        const now = new Date().toISOString();
        const existing = Object.values(customerPrices).find(
          (cp) => cp.customer_id === customerId && cp.product_id === productId && cp.unit_id === unitId
        );
        if (existing && existing.price === rounded) {
          return { success: true }; // no change, no history spam
        }
        const row: CustomerProductPrice = {
          id: existing?.id || `cpp-${Date.now()}`,
          customer_id: customerId,
          product_id: productId,
          unit_id: unitId,
          price: rounded,
          created_at: existing?.created_at || now,
          updated_at: now
        };
        const history: CustomerPriceHistory = {
          id: `cph-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          customer_id: customerId,
          product_id: productId,
          unit_id: unitId,
          old_price: existing ? existing.price : null,
          new_price: rounded,
          changed_at: now,
          changed_by: OWNER_ID
        };
        set((state) => ({
          customerPrices: { ...state.customerPrices, [row.id]: row },
          customerPriceHistory: { ...state.customerPriceHistory, [history.id]: history }
        }));
        persistDiff({
          customerPrices: [row as unknown as Record<string, unknown>],
          customerPriceHistory: [history as unknown as Record<string, unknown>]
        });
        get().logAudit('CUSTOMER_PRICE_SET', 'CUSTOMER_PRODUCT_PRICE', row.id, {
          customerId,
          customerName: customer.customer_name,
          productId,
          productName: product.product_name,
          oldPrice: history.old_price,
          newPrice: rounded
        });
        return { success: true };
      },

      clearCustomerPrice: (customerId: string, productId: string, unitId: string) => {
        const { customerPrices } = get();
        const existing = Object.values(customerPrices).find(
          (cp) => cp.customer_id === customerId && cp.product_id === productId && cp.unit_id === unitId
        );
        if (!existing) return { success: true }; // nothing to clear
        const now = new Date().toISOString();
        const history: CustomerPriceHistory = {
          id: `cph-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          customer_id: customerId,
          product_id: productId,
          unit_id: unitId,
          old_price: existing.price,
          new_price: null,
          changed_at: now,
          changed_by: OWNER_ID
        };
        set((state) => {
          const next = { ...state.customerPrices };
          delete next[existing.id];
          return {
            customerPrices: next,
            customerPriceHistory: { ...state.customerPriceHistory, [history.id]: history }
          };
        });
        try {
          window.electronAPI?.store.delete('customerPrices', existing.id)?.catch(() => {});
        } catch {
          // IPC unavailable â€” memory state remains the source of truth.
        }
        persistDiff({
          customerPriceHistory: [history as unknown as Record<string, unknown>]
        });
        get().logAudit('CUSTOMER_PRICE_REMOVED', 'CUSTOMER_PRODUCT_PRICE', existing.id, {
          customerId,
          productId,
          oldPrice: existing.price
        });
        return { success: true };
      },

      createStockReceipt: (receiptData, items) => {
        const receiptId = `sr-${Date.now()}`;
        const now = new Date().toISOString();

        const newReceipt: StockReceipt = {
          id: receiptId,
          receipt_number: `SR-2026-${Math.floor(100 + Math.random() * 900)}`,
          receipt_date: receiptData.receiptDate || now,
          supplier_name: receiptData.supplierName,
          reference_number: receiptData.referenceNumber,
          notes: receiptData.notes,
          status: 'RECEIVED',
          created_at: now,
          updated_at: now
        };

        const newItems: Record<string, StockReceiptItem> = {};
        const newMovements: Record<string, InventoryMovement> = {};

        items.forEach((item, index) => {
          const itemId = `sri-${receiptId}-${index + 1}`;
          newItems[itemId] = {
            id: itemId,
            stock_receipt_id: receiptId,
            product_id: item.productId,
            unit_id: item.unitId,
            quantity: item.quantity,
            unit_cost: item.unitCost,
            total_cost: roundCurrency(item.quantity * item.unitCost),
            created_at: now
          };

          const movId = `im-${Date.now()}-${index + 1}`;
          newMovements[movId] = {
            id: movId,
            product_id: item.productId,
            unit_id: item.unitId,
            quantity: item.quantity,
            movement_type: 'STOCK_IN',
            movement_date: receiptData.receiptDate || now,
            reference_type: 'STOCK_RECEIPT',
            reference_id: receiptId,
            notes: `Receipt from ${receiptData.supplierName} (Ref #${receiptData.referenceNumber || 'N/A'})`,
            created_at: now,
            created_by: OWNER_ID
          };
        });

        set((state) => ({
          stockReceipts: { ...state.stockReceipts, [receiptId]: newReceipt },
          stockReceiptItems: { ...state.stockReceiptItems, ...newItems },
          inventoryMovements: { ...state.inventoryMovements, ...newMovements }
        }));

        persistDiff({
          stockReceipts: [newReceipt as unknown as Record<string, unknown>],
          stockReceiptItems: Object.values(newItems) as unknown as Record<string, unknown>[],
          inventoryMovements: Object.values(newMovements) as unknown as Record<string, unknown>[]
        });

        get().logAudit(
          'STOCK_RECEIVED',
          'STOCK_RECEIPT',
          receiptId,
          newReceipt as unknown as Record<string, unknown>,
          null,
          { itemsCount: items.length }
        );

        return newReceipt;
      },

      dispatchInventoryToCustomer: ({
        customerId,
        productId,
        unitId,
        quantity,
        referenceId,
        movementDate
      }) => {
        const batchRes = get().dispatchBatchInventoryToCustomer({
          customerId,
          referenceId,
          movementDate,
          items: [{ productId, unitId, quantity }]
        });

        return {
          success: batchRes.success,
          movementId: batchRes.movementIds?.[0],
          referenceId: batchRes.referenceId,
          error: batchRes.error
        };
      },

      dispatchBatchInventoryToCustomer: ({
        customerId,
        referenceId,
        movementDate,
        items
      }) => {
        if (!items || items.length === 0) {
          return { success: false, error: 'At least one item must be specified for dispatch.' };
        }

        for (const item of items) {
          if (item.quantity <= 0) {
            return { success: false, error: 'All dispatch quantities must be greater than zero.' };
          }
        }

        const { products, productUnits, customers, getCurrentCompanyStock } = get();
        const customer = customers[customerId];

        if (!customer) return { success: false, error: 'Customer not found.' };

        // Validate stock for all items — aggregated per product so two lines of
        // the same product (BOX + loose PCS on one challan) cannot jointly
        // overdraw the warehouse balance.
        const requestedPrimary: Record<string, number> = {};
        for (const item of items) {
          const product = products[item.productId];
          if (!product) return { success: false, error: `Product not found: ${item.productId}` };

          const pUnits = Object.values(productUnits).filter((pu) => pu.product_id === item.productId);
          const qtyInPrimary = convertQuantity(item.quantity, item.unitId, product.primary_unit_id, pUnits);
          requestedPrimary[item.productId] = roundCurrency((requestedPrimary[item.productId] || 0) + qtyInPrimary);
        }
        for (const [pid, qty] of Object.entries(requestedPrimary)) {
          const currentStock = getCurrentCompanyStock(pid);
          if (currentStock < qty) {
            return {
              success: false,
              error: `Insufficient company warehouse stock for "${products[pid].product_name}". Available: ${currentStock}, Requested: ${qty}`
            };
          }
        }

        const now = new Date().toISOString();
        const date = movementDate || now;
        // One atomic document: header row + all movement rows share document_id.
        const floor = get().businessSettings.document_next_number;
        const claim = claimDocumentNumber(
          Object.values(get().dispatchDocuments),
          customerId,
          'DISPATCH',
          Number.isInteger(floor) && (floor as number) >= 1 ? (floor as number) : 1,
          referenceId
        );
        if (!claim.ok) return { success: false, error: claim.error };
        const refId = claim.number as string;
        const docId = `doc-${Date.now()}`;
        const header: DispatchDocument = {
          id: docId,
          document_number: refId,
          customer_id: customerId,
          document_type: 'DISPATCH',
          document_date: date,
          created_at: now
        };
        const updatedSettings: BusinessSettings = {
          ...get().businessSettings,
          document_next_number: claim.nextFloor as number,
          updated_at: now
        };

        const newCustomerMovs: Record<string, CustomerInventoryMovement> = {};
        const newCompanyMovs: Record<string, InventoryMovement> = {};
        const createdIds: string[] = [];

        items.forEach((item, idx) => {
          const cimId = `cim-${Date.now()}-${idx}`;
          const imId = `im-${Date.now()}-${idx}`;
          createdIds.push(cimId);

          newCustomerMovs[cimId] = {
            id: cimId,
            customer_id: customerId,
            product_id: item.productId,
            unit_id: item.unitId,
            quantity: item.quantity,
            movement_type: 'DISPATCH',
            movement_date: date,
            reference_type: 'DISPATCH',
            reference_id: refId,
            document_id: docId,
            created_at: now,
            created_by: OWNER_ID
          };

          newCompanyMovs[imId] = {
            id: imId,
            product_id: item.productId,
            unit_id: item.unitId,
            quantity: item.quantity,
            movement_type: 'CUSTOMER_DISPATCH',
            movement_date: date,
            reference_type: 'CUSTOMER_DISPATCH',
            reference_id: cimId,
            notes: `Dispatched to ${customer.customer_name} (Challan: ${refId})`,
            created_at: now,
            created_by: OWNER_ID
          };
        });

        set((state) => ({
          customerInventoryMovements: {
            ...state.customerInventoryMovements,
            ...newCustomerMovs
          },
          inventoryMovements: {
            ...state.inventoryMovements,
            ...newCompanyMovs
          },
          dispatchDocuments: {
            ...state.dispatchDocuments,
            [docId]: header
          },
          businessSettings: updatedSettings
        }));

        persistDiff({
          customerInventoryMovements: Object.values(newCustomerMovs) as unknown as Record<string, unknown>[],
          inventoryMovements: Object.values(newCompanyMovs) as unknown as Record<string, unknown>[],
          dispatchDocuments: [header as unknown as Record<string, unknown>],
          businessSettings: [updatedSettings as unknown as Record<string, unknown>]
        });

        get().logAudit('CUSTOMER_DISPATCH', 'CUSTOMER_INVENTORY_MOVEMENT', refId, {
          customerId,
          customerName: customer.customer_name,
          itemsCount: items.length,
          referenceId: refId
        });

        return { success: true, movementIds: createdIds, referenceId: refId };
      },

      // Multi-item customer return. Each line is validated against what the
      // customer STILL HOLDS (delivered âˆ’ already returned) â€” billed or
      // unbilled stock alike is returnable, so a product can come back after
      // invoicing too. rate Ã— quantity is recorded per RETURN line as the
      // customer's return credit (0 when no rate is given).
      returnBatchFromCustomer: ({ customerId, referenceId, movementDate, items }) => {
        if (!items || items.length === 0) {
          return { success: false, error: 'At least one item must be specified for return.' };
        }
        for (const item of items) {
          if (item.quantity <= 0) {
            return { success: false, error: 'All return quantities must be greater than zero.' };
          }
          const rate = item.rate ?? 0;
          if (rate < 0 || !Number.isFinite(rate)) {
            return { success: false, error: 'Return rate must be a valid non-negative amount.' };
          }
        }

        const { products, productUnits, customers, getCustomerProductInventory } = get();
        const customer = customers[customerId];
        if (!customer) return { success: false, error: 'Customer not found.' };

        // Validate holdings for all items (aggregate duplicates per product so
        // two lines of the same product cannot jointly overdraw the balance).
        const requestedPrimary: Record<string, number> = {};
        for (const item of items) {
          const product = products[item.productId];
          if (!product) return { success: false, error: `Product not found: ${item.productId}` };
          const pUnits = Object.values(productUnits).filter((pu) => pu.product_id === item.productId);
          const qtyInPrimary = convertQuantity(item.quantity, item.unitId, product.primary_unit_id, pUnits);
          requestedPrimary[item.productId] = roundCurrency((requestedPrimary[item.productId] || 0) + qtyInPrimary);
        }
        for (const [pid, qty] of Object.entries(requestedPrimary)) {
          const held = getCustomerProductInventory(customerId, pid);
          if (held < qty) {
            const productName = products[pid].product_name;
            return {
              success: false,
              error: `Cannot return more than delivered for "${productName}". Held: ${held}, Return attempted: ${qty}`
            };
          }
        }

        const now = new Date().toISOString();
        const date = movementDate || now;

        // One shared plain document sequence with dispatch (v9): the return
        // slip claims the next number and bumps the floor atomically.
        const floor = get().businessSettings.document_next_number;
        const claim = claimDocumentNumber(
          Object.values(get().dispatchDocuments),
          customerId,
          'RETURN',
          Number.isInteger(floor) && (floor as number) >= 1 ? (floor as number) : 1,
          referenceId
        );
        if (!claim.ok) return { success: false, error: claim.error };
        const returnRef = claim.number as string;
        const docId = `doc-${Date.now()}-ret`;
        const header: DispatchDocument = {
          id: docId,
          document_number: returnRef,
          customer_id: customerId,
          document_type: 'RETURN',
          document_date: date,
          created_at: now
        };
        const updatedSettings: BusinessSettings = {
          ...get().businessSettings,
          document_next_number: claim.nextFloor as number,
          updated_at: now
        };

        // ATOMIC MUTATION: header + per-line Customer movement (RETURN, with
        // rate) + per-line Company movement (CUSTOMER_RETURN â€” stock back in).
        const newCustomerMovs: Record<string, CustomerInventoryMovement> = {};
        const newCompanyMovs: Record<string, InventoryMovement> = {};
        const createdIds: string[] = [];
        let totalCreditValue = 0;

        items.forEach((item, idx) => {
          const cimId = `cim-${Date.now()}-ret-${idx}`;
          const imId = `im-${Date.now()}-ret-${idx}`;
          createdIds.push(cimId);
          const rate = item.rate && item.rate > 0 ? roundCurrency(item.rate) : null;
          if (rate !== null) totalCreditValue = roundCurrency(totalCreditValue + rate * item.quantity);

          newCustomerMovs[cimId] = {
            id: cimId,
            customer_id: customerId,
            product_id: item.productId,
            unit_id: item.unitId,
            quantity: item.quantity,
            movement_type: 'RETURN',
            movement_date: date,
            reference_type: 'RETURN',
            reference_id: returnRef,
            document_id: docId,
            rate,
            credit_applied_amount: 0,
            created_at: now,
            created_by: OWNER_ID
          };

          newCompanyMovs[imId] = {
            id: imId,
            product_id: item.productId,
            unit_id: item.unitId,
            quantity: item.quantity,
            movement_type: 'CUSTOMER_RETURN',
            movement_date: date,
            reference_type: 'CUSTOMER_RETURN',
            reference_id: cimId,
            notes: `Customer return from ${customer.customer_name} (Ref: ${returnRef})`,
            created_at: now,
            created_by: OWNER_ID
          };
        });

        set((state) => ({
          customerInventoryMovements: {
            ...state.customerInventoryMovements,
            ...newCustomerMovs
          },
          inventoryMovements: {
            ...state.inventoryMovements,
            ...newCompanyMovs
          },
          dispatchDocuments: {
            ...state.dispatchDocuments,
            [docId]: header
          },
          businessSettings: updatedSettings
        }));

        persistDiff({
          customerInventoryMovements: Object.values(newCustomerMovs) as unknown as Record<string, unknown>[],
          inventoryMovements: Object.values(newCompanyMovs) as unknown as Record<string, unknown>[],
          dispatchDocuments: [header as unknown as Record<string, unknown>],
          businessSettings: [updatedSettings as unknown as Record<string, unknown>]
        });

        get().logAudit('CUSTOMER_RETURN', 'CUSTOMER_INVENTORY_MOVEMENT', createdIds[0], {
          customerId,
          customerName: customer.customer_name,
          itemsCount: items.length,
          referenceId: returnRef,
          totalCreditValue
        });

        return { success: true, movementIds: createdIds, referenceId: returnRef };
      },

      updateChallan: (documentId, patch) => {
        const state = get();
        const header = state.dispatchDocuments[documentId];
        if (!header) {
          return {
            success: false,
            error: 'Challan not found. Older challans without a document record cannot be edited.'
          };
        }
        const movements = Object.values(state.customerInventoryMovements)
          .filter((m) => m.document_id === documentId)
          .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
        if (movements.length === 0) {
          return { success: false, error: 'This challan has no lines to edit.' };
        }

        const movementIds = new Set(movements.map((m) => m.id));
        const billed = Object.values(state.invoiceAllocations).some(
          (a) =>
            movementIds.has(a.customer_inventory_movement_id) &&
            state.invoices[a.invoice_id]?.status !== 'CANCELLED'
        );
        if (billed) {
          return {
            success: false,
            error: 'This challan is billed on an invoice. Delete or edit that invoice first, then change the challan.'
          };
        }
        if (
          header.document_type === 'RETURN' &&
          movements.some((m) => (m.credit_applied_amount || 0) > 0)
        ) {
          return {
            success: false,
            error: 'This return slip already fed its credit into an invoice and cannot be edited.'
          };
        }

        let nextDate = header.document_date;
        if (patch.documentDate && patch.documentDate !== header.document_date) {
          if (Number.isNaN(Date.parse(patch.documentDate))) {
            return { success: false, error: 'Challan date is invalid.' };
          }
          nextDate = patch.documentDate;
        }

        let nextQtys = movements.map((m) => m.quantity);
        if (patch.lines) {
          if (patch.lines.length !== movements.length) {
            return {
              success: false,
              error: 'Challan lines cannot be added or removed — change the quantities only.'
            };
          }
          const byId = new Map(patch.lines.map((l) => [l.movementId, l.quantity]));
          for (const m of movements) {
            if (!byId.has(m.id)) {
              return {
                success: false,
                error: 'Challan lines cannot be added or removed — change the quantities only.'
              };
            }
          }
          nextQtys = movements.map((m) => byId.get(m.id) as number);
        }

        const deltaPrimary: Record<string, number> = {};
        for (let i = 0; i < movements.length; i += 1) {
          const m = movements[i];
          const q = nextQtys[i];
          if (!(q > 0) || !Number.isFinite(q)) {
            return { success: false, error: 'All challan quantities must be greater than zero.' };
          }
          const product = state.products[m.product_id];
          if (!product) return { success: false, error: `Product not found: ${m.product_id}` };
          const pUnits = Object.values(state.productUnits).filter(
            (pu) => pu.product_id === m.product_id
          );
          const oldPrimary = convertQuantity(m.quantity, m.unit_id, product.primary_unit_id, pUnits);
          const newPrimary = convertQuantity(q, m.unit_id, product.primary_unit_id, pUnits);
          deltaPrimary[m.product_id] = roundCurrency(
            (deltaPrimary[m.product_id] || 0) + (newPrimary - oldPrimary)
          );
        }

        for (const [pid, delta] of Object.entries(deltaPrimary)) {
          if (delta === 0) continue;
          const name = state.products[pid]?.product_name || 'item';
          if (header.document_type === 'DISPATCH') {
            if (delta > 0) {
              const stock = state.getCurrentCompanyStock(pid);
              if (stock < delta) {
                return {
                  success: false,
                  error: `Insufficient company warehouse stock for "${name}". Available: ${stock}, extra needed: ${delta}`
                };
              }
            }
            const held = state.getCustomerProductInventory(header.customer_id, pid);
            if (roundCurrency(held + delta) < 0) {
              return {
                success: false,
                error: `Cannot reduce this challan: "${name}" is already returned or billed beyond what this delivery still covers.`
              };
            }
          } else {
            const stock = state.getCurrentCompanyStock(pid);
            if (roundCurrency(stock + delta) < 0) {
              return {
                success: false,
                error: `Cannot reduce this return: company stock for "${name}" would go negative.`
              };
            }
            if (delta > 0) {
              const held = state.getCustomerProductInventory(header.customer_id, pid);
              if (held < delta) {
                return {
                  success: false,
                  error: `Cannot return more than delivered for "${name}". Held: ${held}, extra return attempted: ${delta}`
                };
              }
            }
          }
        }

        const updatedCims: CustomerInventoryMovement[] = [];
        const updatedIms: InventoryMovement[] = [];
        movements.forEach((m, i) => {
          const q = nextQtys[i];
          if (roundCurrency(q) === roundCurrency(m.quantity) && nextDate === m.movement_date) return;
          updatedCims.push({ ...m, quantity: q, movement_date: nextDate });
          const paired = Object.values(state.inventoryMovements).find(
            (im) =>
              im.reference_id === m.id &&
              (im.movement_type === 'CUSTOMER_DISPATCH' || im.movement_type === 'CUSTOMER_RETURN')
          );
          if (paired) updatedIms.push({ ...paired, quantity: q, movement_date: nextDate });
        });
        const updatedHeader: DispatchDocument = { ...header, document_date: nextDate };

        set((s) => {
          const customerInventoryMovements = { ...s.customerInventoryMovements };
          for (const m of updatedCims) customerInventoryMovements[m.id] = m;
          const inventoryMovements = { ...s.inventoryMovements };
          for (const m of updatedIms) inventoryMovements[m.id] = m;
          return {
            customerInventoryMovements,
            inventoryMovements,
            dispatchDocuments: { ...s.dispatchDocuments, [documentId]: updatedHeader }
          };
        });

        persistChanges({
          customerInventoryMovements: updatedCims as unknown as Record<string, unknown>[],
          inventoryMovements: updatedIms as unknown as Record<string, unknown>[],
          dispatchDocuments: [updatedHeader as unknown as Record<string, unknown>]
        });

        get().logAudit(
          'CHALLAN_UPDATED',
          'DISPATCH_DOCUMENT',
          documentId,
          {
            number: header.document_number,
            documentType: header.document_type,
            documentDate: nextDate,
            lines: movements.map((m, i) => ({ movementId: m.id, quantity: nextQtys[i] })),
            previousDate: header.document_date,
            previousLines: movements.map((m) => ({ movementId: m.id, quantity: m.quantity }))
          },
          null,
          { customerId: header.customer_id }
        );

        return { success: true };
      },

      deleteChallan: (documentId) => {
        const state = get();
        const header = state.dispatchDocuments[documentId];
        if (!header) {
          return {
            success: false,
            error: 'Challan not found. Older challans without a document record cannot be deleted.'
          };
        }
        const movements = Object.values(state.customerInventoryMovements).filter(
          (m) => m.document_id === documentId
        );
        if (movements.length === 0) {
          return { success: false, error: 'This challan has no lines to delete.' };
        }
        const movementIds = new Set(movements.map((m) => m.id));

        const allocations = Object.values(state.invoiceAllocations).filter((a) =>
          movementIds.has(a.customer_inventory_movement_id)
        );
        const liveAllocations = allocations.filter(
          (a) => state.invoices[a.invoice_id]?.status !== 'CANCELLED'
        );
        if (liveAllocations.length > 0) {
          return {
            success: false,
            error: 'This challan is billed on an invoice. Delete or edit that invoice first, then delete the challan.'
          };
        }
        if (
          header.document_type === 'RETURN' &&
          movements.some((m) => (m.credit_applied_amount || 0) > 0)
        ) {
          return {
            success: false,
            error: 'This return slip already fed its credit into an invoice and cannot be deleted.'
          };
        }

        const qtyPrimary: Record<string, number> = {};
        for (const m of movements) {
          const product = state.products[m.product_id];
          if (!product) return { success: false, error: `Product not found: ${m.product_id}` };
          const pUnits = Object.values(state.productUnits).filter(
            (pu) => pu.product_id === m.product_id
          );
          const primary = convertQuantity(m.quantity, m.unit_id, product.primary_unit_id, pUnits);
          qtyPrimary[m.product_id] = roundCurrency(
            (qtyPrimary[m.product_id] || 0) + primary
          );
        }
        for (const [pid, qty] of Object.entries(qtyPrimary)) {
          const name = state.products[pid]?.product_name || 'item';
          if (header.document_type === 'DISPATCH') {
            const held = state.getCustomerProductInventory(header.customer_id, pid);
            if (roundCurrency(held - qty) < 0) {
              return {
                success: false,
                error: `Cannot delete this challan: the customer has already returned or billed "${name}" beyond what this delivery covers.`
              };
            }
          } else {
            const stock = state.getCurrentCompanyStock(pid);
            if (stock < qty) {
              return {
                success: false,
                error: `Cannot delete this return: company stock for "${name}" would go negative.`
              };
            }
          }
        }

        // Company stock rows are linked back to the customer movement by
        // reference_id (no FK), so they must be removed explicitly.
        const pairedIms = Object.values(state.inventoryMovements).filter(
          (im) =>
            movementIds.has(im.reference_id) &&
            (im.movement_type === 'CUSTOMER_DISPATCH' || im.movement_type === 'CUSTOMER_RETURN')
        );

        // Release the shared document number only when it was the LAST one
        // issued; an older number leaves a gap and is never re-issued.
        const rawNumber = header.document_number.trim();
        const seq = /^\d+$/.test(rawNumber) ? Number(rawNumber) : null;
        let settingsUpdate: BusinessSettings | null = null;
        if (
          seq !== null &&
          Number.isInteger(seq) &&
          state.businessSettings.document_next_number === seq + 1
        ) {
          const otherMax = Object.values(state.dispatchDocuments).reduce((max, other) => {
            if (other.id === documentId) return max;
            const t = other.document_number.trim();
            return /^\d+$/.test(t) ? Math.max(max, Number(t)) : max;
          }, 0);
          if (otherMax < seq) {
            settingsUpdate = {
              ...state.businessSettings,
              document_next_number: seq,
              updated_at: new Date().toISOString()
            };
          }
        }

        set((s) => {
          const customerInventoryMovements = { ...s.customerInventoryMovements };
          for (const m of movements) delete customerInventoryMovements[m.id];
          const inventoryMovements = { ...s.inventoryMovements };
          for (const im of pairedIms) delete inventoryMovements[im.id];
          const invoiceAllocations = { ...s.invoiceAllocations };
          for (const a of allocations) delete invoiceAllocations[a.id];
          const dispatchDocuments = { ...s.dispatchDocuments };
          delete dispatchDocuments[documentId];
          return {
            customerInventoryMovements,
            inventoryMovements,
            invoiceAllocations,
            dispatchDocuments,
            businessSettings: settingsUpdate ?? s.businessSettings
          };
        });

        persistChanges(
          settingsUpdate
            ? { businessSettings: [settingsUpdate as unknown as Record<string, unknown>] }
            : {},
          [
            ...allocations.map((a) => ({ table: 'invoice_allocations', id: a.id })),
            ...pairedIms.map((im) => ({ table: 'inventory_movements', id: im.id })),
            ...movements.map((m) => ({ table: 'customer_inventory_movements', id: m.id })),
            { table: 'dispatch_documents', id: documentId }
          ]
        );

        get().logAudit(
          'CHALLAN_DELETED',
          'DISPATCH_DOCUMENT',
          documentId,
          {
            number: header.document_number,
            documentType: header.document_type,
            customerId: header.customer_id,
            lines: movements.map((m) => ({
              productId: m.product_id,
              unitId: m.unit_id,
              quantity: m.quantity
            })),
            releasedNumber: settingsUpdate ? seq : null
          },
          null,
          { deletedAt: new Date().toISOString() }
        );

        return { success: true };
      },

      // Available return credit: what the customer's RETURN lines earned minus
      // what invoices already consumed (oldest returns first, partial ok).
      getCustomerReturnCredit: (customerId) => {
        let credit = 0;
        for (const m of Object.values(get().customerInventoryMovements)) {
          if (m.customer_id !== customerId || m.movement_type !== 'RETURN') continue;
          const earned = (m.rate ?? 0) * m.quantity;
          credit = roundCurrency(credit + earned - (m.credit_applied_amount ?? 0));
        }
        return Math.max(0, credit);
      },

      // Delivered-price variants for the return-rate dropdown: actual invoice
      // unit prices first (real money that changed hands), then the current
      // agreed override, then the product's active list price. Ascending, unique.
      getCustomerDeliveredRates: (customerId, productId, unitId?) => {
        const { invoices, invoiceItems, customerPrices, productPrices } = get();
        // Unit-aware (box-packed products): historical rates are tagged with
        // their invoice-line unit and converted to the requested unit, so a
        // per-BOX delivery rate never credits a per-PCS return (or vice versa).
        const box = get().getBoxMapping(productId);
        const convertRate = (rate: number, fromUnitId: string): number => {
          if (!unitId || fromUnitId === unitId) return rate;
          if (box) {
            const fromFactor = fromUnitId === box.boxUnitId ? box.pcsPerBox : 1;
            const toFactor = unitId === box.boxUnitId ? box.pcsPerBox : 1;
            if (fromFactor !== toFactor) return roundCurrency((rate * fromFactor) / toFactor);
          }
          return rate;
        };

        const rates = new Set<number>();
        const itemsByInvoice = new Map<string, InvoiceItem[]>();
        for (const ii of Object.values(invoiceItems)) {
          if (ii.product_id !== productId) continue;
          const list = itemsByInvoice.get(ii.invoice_id) ?? [];
          list.push(ii);
          itemsByInvoice.set(ii.invoice_id, list);
        }
        for (const inv of Object.values(invoices)) {
          if (inv.customer_id !== customerId) continue;
          for (const ii of itemsByInvoice.get(inv.id) ?? []) {
            if (ii.unit_price > 0) rates.add(convertRate(ii.unit_price, ii.unit_id));
          }
        }
        if (unitId) {
          // Requested-unit override and list price (BOX for box-packed, unless
          // the requested unit is PCS â€” then derived).
          const resolved = get().resolvePriceForCustomer(productId, unitId, customerId);
          if (resolved.price > 0) rates.add(resolved.price);
        } else {
          const override = Object.values(customerPrices).find(
            (p) => p.customer_id === customerId && p.product_id === productId
          );
          if (override && override.price > 0) rates.add(override.price);
          const activeListPrice = Object.values(productPrices).find(
            (p) => p.product_id === productId && !p.effective_to
          );
          if (activeListPrice && activeListPrice.price > 0) rates.add(activeListPrice.price);
        }
        return Array.from(rates).sort((a, b) => a - b);
      },

      // Manual credit apply: consume the customer's unspent return credit
      // oldest-returns-first (partial consumption allowed â€” the last movement
      // may only give part of its credit), then record the applied amount as
      // an InvoicePayment so the invoice balance reflects the credit.
      applyReturnCreditToInvoice: ({ invoiceId, amount }) => {
        const invoice = get().invoices[invoiceId];
        if (!invoice) return { success: false, error: 'Invoice not found.' };
        if (amount <= 0) return { success: false, error: 'Credit amount must be greater than zero.' };
        const available = get().getCustomerReturnCredit(invoice.customer_id);
        if (amount > available) {
          return { success: false, error: `Only ${available} return credit available.` };
        }

        const now = new Date().toISOString();
        const returnMovs = Object.values(get().customerInventoryMovements)
          .filter((m) => m.customer_id === invoice.customer_id && m.movement_type === 'RETURN' && (m.rate ?? 0) > 0)
          .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

        let remaining = amount;
        const appliedMovs: CustomerInventoryMovement[] = [];
        for (const m of returnMovs) {
          if (remaining <= 0) break;
          const earned = roundCurrency((m.rate ?? 0) * m.quantity);
          const unspent = roundCurrency(earned - (m.credit_applied_amount ?? 0));
          if (unspent <= 0) continue;
          const take = Math.min(unspent, remaining);
          const updated: CustomerInventoryMovement = {
            ...m,
            credit_applied_amount: roundCurrency((m.credit_applied_amount ?? 0) + take)
          };
          appliedMovs.push(updated);
          remaining = roundCurrency(remaining - take);
        }

        // Payment row settles the receivable with the credit (no cash moves).
        const payment = get().createInvoicePayment({
          invoiceId,
          amount,
          paymentMethod: 'OTHER',
          referenceNumber: 'RETURN-CREDIT',
          notes: 'Applied return credit'
        });
        if (!payment.success) {
          return { success: false, error: payment.error ?? 'Credit application failed.' };
        }

        set((state) => ({
          customerInventoryMovements: {
            ...state.customerInventoryMovements,
            ...Object.fromEntries(appliedMovs.map((m) => [m.id, m]))
          }
        }));
        persistDiff({
          customerInventoryMovements: appliedMovs as unknown as Record<string, unknown>[]
        });

        get().logAudit('RETURN_CREDIT_APPLIED', 'INVOICE', invoiceId, {
          invoiceNumber: invoice.invoice_number,
          customerId: invoice.customer_id,
          amount,
          movementsConsumed: appliedMovs.map((m) => m.id)
        });

        return { success: true, paymentId: payment.paymentId };
      },

      // Legacy single-product return kept for callers/tests â€” delegates to the
      // batch action, defaulting the rate to the current agreed price.
      createCustomerReturn: ({ customerId, productId, unitId, quantity, referenceId, movementDate, rate }) => {
        const resolvedRate = rate ?? (() => {
          const override = Object.values(get().customerPrices).find(
            (p) => p.customer_id === customerId && p.product_id === productId
          );
          return override?.price ?? 0;
        })();
        return get().returnBatchFromCustomer({
          customerId,
          referenceId,
          movementDate,
          items: [{ productId, unitId, quantity, rate: resolvedRate }]
        });
      },

      createInventoryAdjustment: ({ productId, unitId, quantity, movementType, notes }) => {
        if (quantity <= 0) return { success: false, error: 'Adjustment quantity must be greater than zero.' };
        const { products, productUnits, getCurrentCompanyStock } = get();
        const product = products[productId];
        if (!product) return { success: false, error: 'Product not found.' };

        const pUnits = Object.values(productUnits).filter((pu) => pu.product_id === productId);
        const qtyInPrimary = convertQuantity(quantity, unitId, product.primary_unit_id, pUnits);

        if (movementType === 'ADJUSTMENT_OUT') {
          const currentStock = getCurrentCompanyStock(productId);
          if (currentStock < qtyInPrimary) {
            return { success: false, error: `Insufficient stock for downward adjustment. Available: ${currentStock}` };
          }
        }

        const now = new Date().toISOString();
        const imId = `im-adj-${Date.now()}`;
        const newMov: InventoryMovement = {
          id: imId,
          product_id: productId,
          unit_id: unitId,
          quantity,
          movement_type: movementType,
          movement_date: now,
          reference_type: 'MANUAL_ADJUSTMENT',
          reference_id: imId,
          notes: notes || 'Physical audit reconciliation adjustment',
          created_at: now,
          created_by: OWNER_ID
        };

        set((state) => ({
          inventoryMovements: { ...state.inventoryMovements, [imId]: newMov }
        }));

        persistDiff({ inventoryMovements: [newMov as unknown as Record<string, unknown>] });

        get().logAudit('INVENTORY_ADJUSTED', 'INVENTORY_MOVEMENT', imId, {
          productId,
          movementType,
          quantity,
          notes
        });

        return { success: true };
      },

      ensureSeries: (fy: string) => {
        const existing = Object.values(get().invoiceSeries).find((s) => s.fy === fy);
        if (existing) return existing;
        const now = new Date().toISOString();
        const start = get().businessSettings.invoice_start_number;
        const row: InvoiceSeries = {
          id: `series-${fy}`,
          fy,
          next_number: Number.isInteger(start) && (start as number) >= 1 ? (start as number) : 1,
          start_number: Number.isInteger(start) && (start as number) >= 1 ? (start as number) : 1,
          created_at: now
        };
        set((state) => ({ invoiceSeries: { ...state.invoiceSeries, [row.id]: row } }));
        persistDiff({ invoiceSeries: [row as unknown as Record<string, unknown>] });
        get().logAudit('FY_SERIES_STARTED', 'INVOICE_SERIES', row.id, {
          fy,
          startNumber: row.start_number
        });
        return row;
      },

      startNewFySeries: () => {
        const fy = getFyForDate(new Date().toISOString());
        const existed = Object.values(get().invoiceSeries).some((s) => s.fy === fy);
        get().ensureSeries(fy);
        get().ensureCashMemoSeries(fy);
        return { success: true, fy, existed };
      },

      // Cash-memo counter for a FY: its own invoice_series row keyed 'CM-<fy>'
      // (the fy column is UNIQUE, so the GST series row is never touched) —
      // always starting at 1, unlike the settings-driven GST start number.
      ensureCashMemoSeries: (fy: string) => {
        const key = `CM-${fy}`;
        const existing = Object.values(get().invoiceSeries).find((s) => s.fy === key);
        if (existing) return existing;
        const now = new Date().toISOString();
        const row: InvoiceSeries = {
          id: `series-${key}`,
          fy: key,
          next_number: 1,
          start_number: 1,
          created_at: now
        };
        set((state) => ({ invoiceSeries: { ...state.invoiceSeries, [row.id]: row } }));
        persistDiff({ invoiceSeries: [row as unknown as Record<string, unknown>] });
        get().logAudit('CASH_MEMO_SERIES_STARTED', 'INVOICE_SERIES', row.id, { fy: key });
        return row;
      },

      setSeriesNextNumber: (fy: string, nextNumber: number) => {
        if (!Number.isInteger(nextNumber) || nextNumber < 1 || nextNumber > 999999999) {
          return { success: false, error: 'Next number must be a whole number of 1 or more.' };
        }
        const series = get().ensureSeries(fy);
        // Never rewind into already-issued numbers of this FY.
        let maxUsed = 0;
        for (const inv of Object.values(get().invoices)) {
          if (inv.fy === fy) {
            const n = Number(inv.invoice_number);
            if (Number.isInteger(n) && n > maxUsed) maxUsed = n;
          }
        }
        const floor = Math.max(series.start_number, maxUsed + 1);
        if (nextNumber < floor) {
          return {
            success: false,
            error: `Next number cannot go below ${floor} â€” higher numbers are already issued in FY ${fy}.`
          };
        }
        if (series.next_number === nextNumber) return { success: true };
        const updated: InvoiceSeries = { ...series, next_number: nextNumber };
        set((state) => ({ invoiceSeries: { ...state.invoiceSeries, [series.id]: updated } }));
        persistDiff({ invoiceSeries: [updated as unknown as Record<string, unknown>] });
        get().logAudit('FY_SERIES_UPDATED', 'INVOICE_SERIES', series.id, {
          fy,
          nextNumber
        });
        return { success: true };
      },

      createInvoice: ({ customerId, billingPeriodStart, billingPeriodEnd, items, otherCharges = 0, discountPercent = 0, discountAmount, notes = '', status = 'DRAFT', invoiceDate, documentType = 'GST_INVOICE', invoiceNumber }) => {
        const { customers, products, uoms, businessSettings } = get();
        const customer = customers[customerId];
        if (!customer) return { success: false, error: 'Customer not found.' };
        if (!items || items.length === 0) return { success: false, error: 'Invoice must contain at least one line item.' };
        // Last line of defence on the money path: a zero/blank price must never
        // silently bill ?0 (the UI guards BOX/KG price gaps; the store enforces
        // it for every caller).
        for (const item of items) {
          if (!(item.quantity > 0) || !Number.isFinite(item.quantity)) {
            return { success: false, error: 'All invoice quantities must be greater than zero.' };
          }
          if (!(item.unitPrice > 0) || !Number.isFinite(item.unitPrice)) {
            return { success: false, error: `Set a price before billing "${products[item.productId]?.product_name || 'item'}".` };
          }
        }

        const now = new Date().toISOString();
        // Backdated billing: the invoice belongs to its own date's FY, never the wall clock.
        const invDate = invoiceDate || now;
        if (Number.isNaN(Date.parse(invDate))) {
          return { success: false, error: 'Invoice date is invalid.' };
        }
        // "Future" means a later CALENDAR DAY (IST â€” the same calendar the FY
        // boundary uses), never a later instant: callers send date-only
        // strings (parsed as UTC midnight) or noon-pinned timestamps, so an
        // invoice dated today must be accepted at any hour of today.
        if (kolkataCalendarDay(invDate) > kolkataCalendarDay(now)) {
          return { success: false, error: 'Invoice date cannot be in the future.' };
        }
        const fy = getFyForDate(invDate);
        // CASH_MEMO: a cash sale on its OWN number series — same lifecycle as
        // a GST invoice (status per the caller, payment collected from the
        // Payments tab), just zero GST and no tax invoice number burned.
        const isCash = documentType === 'CASH_MEMO';
        // Cash memos draw from their OWN per-FY counter ('CM-<fy>' row in
        // invoice_series) and number 'CM-<n>' — a cash sale never burns a
        // GST tax invoice number, so the GST series stays gapless.
        const series = isCash ? get().ensureCashMemoSeries(fy) : get().ensureSeries(fy);
        // Manual number: reuse a gap left by a deleted invoice. Still guarded
        // by the UNIQUE(fy, invoice_number) identity — no duplicates in an FY.
        const requested = invoiceNumber?.trim();
        let effectiveNumber: string;
        let updatedSeries: InvoiceSeries;
        if (requested) {
          if (Object.values(get().invoices).some((i) => i.fy === fy && i.invoice_number === requested)) {
            return { success: false, error: `Invoice number ${requested} already exists in FY ${fy}.` };
          }
          effectiveNumber = requested;
          const parsed = Number(isCash ? requested.replace(/^CM-/i, '') : requested);
          updatedSeries =
            Number.isInteger(parsed) && parsed >= series.next_number
              ? { ...series, next_number: parsed + 1 }
              : series;
        } else {
          // Consume the next free number in this FY (skip legacy/edited collisions).
          let seq = series.next_number;
          let guard = 0;
          effectiveNumber = isCash ? `CM-${seq}` : String(seq);
          while (
            Object.values(get().invoices).some((i) => i.fy === fy && i.invoice_number === effectiveNumber) &&
            guard < 500
          ) {
            seq += 1;
            effectiveNumber = isCash ? `CM-${seq}` : String(seq);
            guard += 1;
          }
          if (guard >= 500) {
            return { success: false, error: `No free number left near ${series.next_number} in FY ${fy}.` };
          }
          updatedSeries = { ...series, next_number: seq + 1 };
        }

        const invoiceId = `inv-${Date.now()}`;

        // Build item snapshots and calculate taxes
        const newInvoiceItems: Record<string, InvoiceItem> = {};
        const newAllocations: Record<string, InvoiceCustomerInventoryAllocation> = {};
        const calculatedItemsForTotals: Array<{
          quantity: number;
          unit_price: number;
          discount?: number;
          taxable_amount?: number;
          cgst?: number;
          sgst?: number;
          igst?: number;
          line_total?: number;
        }> = [];

        items.forEach((item, index) => {
          const prod = products[item.productId];
          const uom = uoms[item.unitId];
          const itemId = `ii-${invoiceId}-${index + 1}`;

          // CASH_MEMO: rate 0 — the cash price is the full price, no GST is
          // charged or reported (taxable = line amount, taxes all zero).
          const financials = calculateLineItemFinancials(
            item.quantity,
            item.unitPrice,
            item.discount || 0,
            isCash ? 0 : businessSettings.default_gst_rate,
            0,
            businessSettings.state_code,
            getCustomerStateCode(customer),
            businessSettings.gst_price_mode
          );

          newInvoiceItems[itemId] = {
            id: itemId,
            invoice_id: invoiceId,
            product_id: item.productId,
            product_name_snapshot: prod?.product_name || 'Item',
            hsn_snapshot: prod?.hsn_code || '',
            unit_id: item.unitId,
            uom_snapshot: uom?.code || 'PCS',
            quantity: item.quantity,
            unit_price: item.unitPrice,
            discount: item.discount || 0,
            taxable_amount: financials.taxableAmount,
            gst_rate: isCash ? 0 : businessSettings.default_gst_rate,
            cgst: financials.cgst,
            sgst: financials.sgst,
            igst: financials.igst,
            extra_charges: 0,
            line_total: financials.lineTotal,
            cost_price_snapshot: get().getWeightedAverageCost(item.productId, item.unitId),
            created_at: now
          };

          calculatedItemsForTotals.push(newInvoiceItems[itemId]);

          // Process explicit customer movement allocations if provided
          if (item.movementAllocations && item.movementAllocations.length > 0) {
            item.movementAllocations.forEach((alloc, aIndex) => {
              const allocId = `ia-${invoiceId}-${index}-${aIndex}`;
              newAllocations[allocId] = {
                id: allocId,
                invoice_id: invoiceId,
                customer_inventory_movement_id: alloc.movementId,
                allocated_quantity: alloc.allocatedQuantity,
                created_at: now
              };
            });
          }
        });

        const totals = calculateInvoiceTotals(calculatedItemsForTotals, otherCharges);
        // Concession is on the PRE-GST taxable value; GST is then recalculated
        // on the discounted amount. Amount-first entry wins and derives the
        // percentage from the exact rupees the user typed.
        const frozenDiscountPercent = discountAmount === undefined
          ? normalizeDiscountPercent(discountPercent)
          : percentFromAmount(totals.taxableAmount, discountAmount);
        const discounted = applyInvoiceDiscount(totals, frozenDiscountPercent, discountAmount);
        const frozenDiscountAmount = discounted.discountAmount;

        // PERSIST IMMUTABLE SNAPSHOTS
        const newInvoice: Invoice = {
          id: invoiceId,
          invoice_number: effectiveNumber,
          customer_id: customerId,
          invoice_date: invDate,
          fy,
          billing_period_start: billingPeriodStart,
          billing_period_end: billingPeriodEnd,
          status,
          document_type: documentType,
          subtotal: totals.subtotal,
          discount: totals.discount,
          taxable_amount: discounted.taxableAmount,
          cgst: discounted.cgst,
          sgst: discounted.sgst,
          igst: discounted.igst,
          other_charges: totals.otherCharges,
          grand_total: discounted.grandTotal,
          original_grand_total: totals.grandTotal,
          discount_basis: 'TAXABLE',
          discount_percent: frozenDiscountPercent,
          discount_amount: frozenDiscountAmount,
          customer_snapshot: {
            customer_name: customer.customer_name,
            customer_number: customer.customer_number,
            gujarati_name: customer.gujarati_name?.trim() || null,
            pan: customer.pan,
            gst_number: customer.gst_number,
            email: '',
            mobile: customer.mobile,
            address: customer.address,
            city: customer.city,
            state: customer.state,
            country: customer.country,
            postal_code: customer.postal_code,
            state_code: getCustomerStateCode(customer)
          },
          business_snapshot: {
            business_name: businessSettings.business_name,
            legal_name: businessSettings.legal_name,
            gst_number: businessSettings.gst_number,
            pan: businessSettings.pan,
            address: businessSettings.address,
            city: businessSettings.city,
            state: businessSettings.state,
            country: businessSettings.country,
            postal_code: businessSettings.postal_code,
            phone: businessSettings.phone,
            order_number: businessSettings.order_number || '',
            gst_price_mode: businessSettings.gst_price_mode,
            email: businessSettings.email,
            website: businessSettings.website,
            state_code: businessSettings.state_code
          },
          bank_snapshot: {
            bank_name: businessSettings.bank_name,
            bank_account_number: businessSettings.bank_account_number,
            ifsc: businessSettings.ifsc,
            branch: businessSettings.branch
          },
          notes,
          created_at: now,
          updated_at: now
        };

        set((state) => ({
          invoices: { ...state.invoices, [invoiceId]: newInvoice },
          invoiceItems: { ...state.invoiceItems, ...newInvoiceItems },
          invoiceAllocations: { ...state.invoiceAllocations, ...newAllocations },
          invoiceSeries: { ...state.invoiceSeries, [updatedSeries.id]: updatedSeries }
        }));

        persistDiff({
          invoices: [newInvoice as unknown as Record<string, unknown>],
          invoiceItems: Object.values(newInvoiceItems) as unknown as Record<string, unknown>[],
          invoiceAllocations: Object.values(newAllocations) as unknown as Record<string, unknown>[],
          invoiceSeries: [updatedSeries as unknown as Record<string, unknown>]
        });

        get().logAudit(
          isCash ? 'CASH_MEMO_CREATED' : status === 'FINALIZED' ? 'INVOICE_FINALIZED' : 'INVOICE_CREATED',
          'INVOICE',
          invoiceId,
          {
            invoiceNumber: effectiveNumber,
            fy,
            customerName: customer.customer_name,
            grandTotal: discounted.grandTotal,
            originalGrandTotal: totals.grandTotal,
            discountPercent: frozenDiscountPercent,
            discountAmount: frozenDiscountAmount,
            status
          }
        );

        return { success: true, invoiceId };
      },

      // Challan-based period billing: net the window's deliveries and returns
      // per product, then bill the net. Allocations attach BOTH kinds of
      // movement so the invoice's ledger document is reproducible forever.
      createInvoiceFromPeriod: ({ customerId, periodStart, periodEnd, otherCharges = 0, discountPercent = 0, discountAmount, notes = '', status = 'DRAFT', invoiceDate, documentType, invoiceNumber }) => {
        const { products } = get();
        const customer = get().customers[customerId];
        if (!customer) return { success: false, error: 'Customer not found.' };
        if (!periodStart || !periodEnd) {
          return { success: false, error: 'Billing period from/to dates are required.' };
        }
        if (periodStart.slice(0, 10) > periodEnd.slice(0, 10)) {
          return { success: false, error: 'Billing period start must not be after its end.' };
        }

        const netting = get().previewPeriodNetting(customerId, periodStart, periodEnd);
        if (netting.lines.length === 0) {
          return {
            success: false,
            error: `No challans found for ${customer.customer_name} between ${periodStart} and ${periodEnd}.`
          };
        }

        // Lines with zero/negative net stay off the invoice — their unattached
        // returns carry forward to the next period automatically.
        const billable = netting.billableLines;
        if (billable.length === 0) {
          return {
            success: false,
            error: `Nothing billable in this period — returns cover every delivery for ${customer.customer_name} between ${periodStart} and ${periodEnd}.`
          };
        }

        // A missing price must refuse loudly, not silently bill zero.
        try {
          const pricedItems = billable.map((line) => {
            if (!(line.rate > 0)) {
              throw new Error(`Set a price before billing "${line.productName}" (${line.billingUnitCode}).`);
            }
            // Allocations: every challan that shaped this line's net — deliveries
            // AND returns — in the movement's own unit (positive magnitudes; the
            // movement's type carries the sign semantics).
            const challans = [...line.broughtForwardChallans, ...line.challans];
            return {
              productId: line.productId,
              unitId: line.billingUnitId,
              quantity: line.billQty,
              unitPrice: line.rate,
              discount: 0,
              movementAllocations: challans.map((c) => ({
                movementId: c.movementId,
                allocatedQuantity: c.quantity
              }))
            };
          });

          return get().createInvoice({
            customerId,
            billingPeriodStart: periodStart,
            billingPeriodEnd: periodEnd,
            items: pricedItems,
            otherCharges,
            discountPercent,
            discountAmount,
            notes,
            status,
            invoiceDate,
            documentType,
            invoiceNumber
          });
        } catch (err) {
          return { success: false, error: err instanceof Error ? err.message : 'Invoice generation failed.' };
        }
      },

      createInvoicesForFirms: ({
        splits, billingPeriodStart, billingPeriodEnd, invoiceDate, status = 'DRAFT',
        otherCharges = 0, discountPercent = 0, discountAmount, discountFirmId, notes = '', documentType = 'GST_INVOICE', expectedQuantity
      }) => {
        if (!splits || splits.length === 0) {
          return { success: false, invoiceIds: [], error: 'Choose at least one firm.' };
        }
        for (const split of splits) {
          if (!get().customers[split.customerId]) {
            return { success: false, invoiceIds: [], error: 'One of the selected firms no longer exists.' };
          }
          if (!split.items || split.items.length === 0 ||
              split.items.some((i) => !(i.quantity > 0) || !(i.unitPrice > 0))) {
            return { success: false, invoiceIds: [], error: 'Every firm needs a valid quantity and price.' };
          }
        }
        if (expectedQuantity !== undefined) {
          const total = roundCurrency(splits.reduce(
            (sum, s) => sum + s.items.reduce((n, i) => n + i.quantity, 0), 0
          ));
          if (Math.abs(total - expectedQuantity) > 0.01) {
            return {
              success: false,
              invoiceIds: [],
              error: `Firm split total ${total} does not match the billable quantity ${expectedQuantity}.`
            };
          }
        }

        const invoiceIds: string[] = [];
        for (const split of splits) {
          // A whole-bill concession belongs to ONE invoice (normally the
          // parent). Never duplicate the rupee discount across split firms.
          const getsDiscount = !discountFirmId || split.customerId === discountFirmId;
          const result = get().createInvoice({
            customerId: split.customerId,
            billingPeriodStart,
            billingPeriodEnd,
            items: split.items,
            otherCharges,
            discountPercent: getsDiscount ? discountPercent : 0,
            discountAmount: getsDiscount ? discountAmount : 0,
            notes,
            status,
            invoiceDate,
            documentType
          });
          if (!result.success || !result.invoiceId) {
            return { success: false, invoiceIds, error: result.error || 'Could not create a firm invoice.' };
          }
          invoiceIds.push(result.invoiceId);
        }
        return { success: true, invoiceIds };
      },

      finalizeInvoice: (invoiceId: string) => {
        const invoice = get().invoices[invoiceId];
        if (!invoice) return { success: false, error: 'Invoice not found.' };
        if (invoice.status !== 'DRAFT') {
          return { success: false, error: `Cannot finalize invoice with status ${invoice.status}` };
        }

        const now = new Date().toISOString();
        const updated: Invoice = {
          ...invoice,
          status: 'FINALIZED',
          updated_at: now
        };

        set((state) => ({
          invoices: { ...state.invoices, [invoiceId]: updated }
        }));

        persistDiff({ invoices: [updated as unknown as Record<string, unknown>] });

        get().logAudit('INVOICE_FINALIZED', 'INVOICE', invoiceId, {
          invoiceNumber: invoice.invoice_number,
          grandTotal: invoice.grand_total
        });

        return { success: true };
      },

      cancelInvoice: (invoiceId: string, reason: string) => {
        const invoice = get().invoices[invoiceId];
        if (!invoice) return { success: false, error: 'Invoice not found.' };
        if (invoice.status === 'CANCELLED') {
          return { success: false, error: 'Invoice is already cancelled.' };
        }

        // A cancelled invoice is void: any money recorded against it must stop
        // counting as collected. Reverse the active payments in the same action
        // so the customer's balance, ledger and payment reports drop the
        // invoice AND its receipts together — no phantom credit left behind.
        const activePayments = Object.values(get().invoicePayments).filter(
          (p) => p.invoice_id === invoiceId && p.status === 'ACTIVE'
        );
        const now = new Date().toISOString();
        for (const payment of activePayments) {
          get().cancelInvoicePayment(payment.id, `Invoice cancelled: ${reason}`);
        }

        const updated: Invoice = {
          ...invoice,
          status: 'CANCELLED',
          notes: `${invoice.notes ? invoice.notes + ' | ' : ''}Cancelled: ${reason}`,
          updated_at: now
        };

        set((state) => ({
          invoices: { ...state.invoices, [invoiceId]: updated }
        }));

        persistDiff({ invoices: [updated as unknown as Record<string, unknown>] });

        get().logAudit('INVOICE_CANCELLED', 'INVOICE', invoiceId, {
          invoiceNumber: invoice.invoice_number,
          reason,
          cancelledPaymentIds: activePayments.map((p) => p.id)
        });

        return { success: true };
      },

      updateInvoice: (invoiceId, patch) => {
        const state = get();
        const invoice = state.invoices[invoiceId];
        if (!invoice) return { success: false, error: 'Invoice not found.' };
        if (invoice.status === 'CANCELLED') {
          return {
            success: false,
            error: 'A cancelled invoice stays in the register as a record and cannot be edited.'
          };
        }

        const existingItems = Object.values(state.invoiceItems)
          .filter((i) => i.invoice_id === invoiceId)
          .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
        const allocations = Object.values(state.invoiceAllocations).filter(
          (a) => a.invoice_id === invoiceId
        );
        const activePayments = Object.values(state.invoicePayments).filter(
          (p) => p.invoice_id === invoiceId && p.status === 'ACTIVE'
        );
        const isFinalized = invoice.status === 'FINALIZED';

        if (isFinalized) {
          if (activePayments.length > 0) {
            return {
              success: false,
              error: 'This invoice has payments recorded. Cancel the payments before editing it.'
            };
          }
          if (patch.customerId && patch.customerId !== invoice.customer_id) {
            return { success: false, error: 'The customer cannot be changed on a finalized invoice.' };
          }
          if (patch.invoiceDate && patch.invoiceDate !== invoice.invoice_date) {
            return { success: false, error: 'The invoice date cannot be changed once the invoice is finalized.' };
          }
          if (patch.items) {
            return {
              success: false,
              error: 'Only notes, other charges and discount can be changed on a finalized invoice.'
            };
          }
        }

        // The document number is frozen, so its FY is frozen too: a date edit
        // may never move the bill into another financial year.
        let nextDate = invoice.invoice_date;
        if (patch.invoiceDate && patch.invoiceDate !== invoice.invoice_date) {
          if (Number.isNaN(Date.parse(patch.invoiceDate))) {
            return { success: false, error: 'Invoice date is invalid.' };
          }
          if (getFyForDate(patch.invoiceDate) !== invoice.fy) {
            return {
              success: false,
              error: `Invoice #${invoice.invoice_number} belongs to FY ${invoice.fy}. Its date cannot move it to another financial year — keep the number frozen and create a new invoice instead.`
            };
          }
          nextDate = patch.invoiceDate;
        }

        const nextCustomerId = patch.customerId || invoice.customer_id;
        const nextCustomer = state.customers[nextCustomerId];
        if (!nextCustomer) return { success: false, error: 'Customer not found.' };
        const customerChanged = nextCustomerId !== invoice.customer_id;
        if (customerChanged && allocations.length > 0) {
          return {
            success: false,
            error: 'This invoice is linked to challans of its original customer. Change the billing through the challans instead of moving the invoice.'
          };
        }

        const nextOther =
          patch.otherCharges === undefined ? invoice.other_charges : roundCurrency(patch.otherCharges);
        if (!Number.isFinite(nextOther) || nextOther < 0) {
          return { success: false, error: 'Other charges must be a valid non-negative amount.' };
        }
        const isCash = (invoice.document_type ?? 'GST_INVOICE') === 'CASH_MEMO';
        const gstRate = isCash ? 0 : state.businessSettings.default_gst_rate;
        const customerStateCode = getCustomerStateCode(nextCustomer);
        const now = new Date().toISOString();

        let nextItems: InvoiceItem[] = existingItems;
        let itemDeletes: Array<{ table: string; id: string }> = [];
        let itemUpserts: InvoiceItem[] = [];

        if (patch.items) {
          if (patch.items.length === 0) {
            return { success: false, error: 'Invoice must contain at least one line item.' };
          }
          if (allocations.length > 0) {
            // The billed challan trail is tied to these lines; changing what
            // was billed would silently desync the ledger.
            if (patch.items.length !== existingItems.length) {
              return {
                success: false,
                error: 'This invoice is linked to challans. Its lines cannot be added or removed — change the price or discount only.'
              };
            }
            for (let i = 0; i < patch.items.length; i += 1) {
              const next = patch.items[i];
              const prev = existingItems[i];
              if (
                !prev ||
                prev.product_id !== next.productId ||
                prev.unit_id !== next.unitId ||
                roundCurrency(prev.quantity) !== roundCurrency(next.quantity)
              ) {
                return {
                  success: false,
                  error: 'This invoice is linked to challans. Product, unit and quantity are locked — change the price or discount only.'
                };
              }
            }
          }
          for (const line of patch.items) {
            if (!(line.quantity > 0) || !Number.isFinite(line.quantity)) {
              return { success: false, error: 'All invoice quantities must be greater than zero.' };
            }
            if (!(line.unitPrice > 0) || !Number.isFinite(line.unitPrice)) {
              return {
                success: false,
                error: `Set a price before billing "${state.products[line.productId]?.product_name || 'item'}".`
              };
            }
            if (!state.products[line.productId]) {
              return { success: false, error: `Product not found: ${line.productId}` };
            }
          }

          const built: InvoiceItem[] = patch.items.map((line, index) => {
            const prod = state.products[line.productId];
            const uom = state.uoms[line.unitId];
            const prev = existingItems[index];
            const financials = calculateLineItemFinancials(
              line.quantity,
              line.unitPrice,
              line.discount || 0,
              gstRate,
              0,
              state.businessSettings.state_code,
              customerStateCode,
              state.businessSettings.gst_price_mode
            );
            return {
              id: prev?.id ?? `ii-${invoiceId}-e${index}-${Date.now()}`,
              invoice_id: invoiceId,
              product_id: line.productId,
              product_name_snapshot: prod?.product_name || 'Item',
              hsn_snapshot: prod?.hsn_code || '',
              unit_id: line.unitId,
              uom_snapshot: uom?.code || 'PCS',
              quantity: line.quantity,
              unit_price: line.unitPrice,
              discount: line.discount || 0,
              taxable_amount: financials.taxableAmount,
              gst_rate: gstRate,
              cgst: financials.cgst,
              sgst: financials.sgst,
              igst: financials.igst,
              extra_charges: 0,
              line_total: financials.lineTotal,
              cost_price_snapshot: prev?.cost_price_snapshot ?? get().getWeightedAverageCost(line.productId, line.unitId),
              created_at: prev?.created_at ?? now
            };
          });

          itemDeletes = existingItems
            .slice(built.length)
            .map((i) => ({ table: 'invoice_items', id: i.id }));
          itemUpserts = built;
          nextItems = built;
        }

        const totals = calculateInvoiceTotals(nextItems, nextOther);
        const discountEdited = patch.discountAmount !== undefined || patch.discountPercent !== undefined;
        const taxableBasis = discountEdited || invoice.discount_basis === 'TAXABLE';
        let nextTotals = totals;
        let nextDiscountAmount: number;
        let nextDiscountPercent: number;
        if (taxableBasis) {
          const requestedAmount = patch.discountAmount;
          nextDiscountPercent = requestedAmount === undefined
            ? (patch.discountPercent === undefined
                ? normalizeDiscountPercent(invoice.discount_percent ?? 0)
                : normalizeDiscountPercent(patch.discountPercent))
            : percentFromAmount(totals.taxableAmount, requestedAmount);
          const discounted = applyInvoiceDiscount(totals, nextDiscountPercent, requestedAmount);
          nextDiscountAmount = discounted.discountAmount;
          nextTotals = {
            ...totals,
            taxableAmount: discounted.taxableAmount,
            cgst: discounted.cgst,
            sgst: discounted.sgst,
            igst: discounted.igst,
            grandTotal: discounted.grandTotal
          };
        } else {
          // Legacy GRAND-basis rows keep their original concession semantics.
          nextDiscountPercent = normalizeDiscountPercent(invoice.discount_percent ?? 0);
          nextDiscountAmount = computeDiscountAmount(totals.grandTotal, nextDiscountPercent);
        }
        const updated: Invoice = {
          ...invoice,
          customer_id: nextCustomerId,
          invoice_date: nextDate,
          subtotal: totals.subtotal,
          discount: totals.discount,
          taxable_amount: nextTotals.taxableAmount,
          cgst: nextTotals.cgst,
          sgst: nextTotals.sgst,
          igst: nextTotals.igst,
          other_charges: totals.otherCharges,
          grand_total: nextTotals.grandTotal,
          original_grand_total: taxableBasis
            ? totals.grandTotal
            : invoice.original_grand_total ?? invoice.grand_total,
          discount_basis: taxableBasis ? 'TAXABLE' : 'GRAND',
          discount_percent: nextDiscountPercent,
          discount_amount: nextDiscountAmount,
          notes: patch.notes === undefined ? invoice.notes : patch.notes,
          customer_snapshot: customerChanged
            ? {
                customer_name: nextCustomer.customer_name,
                gujarati_name: nextCustomer.gujarati_name?.trim() || null,
                pan: nextCustomer.pan,
                gst_number: nextCustomer.gst_number,
                email: '',
                mobile: nextCustomer.mobile,
                address: nextCustomer.address,
                city: nextCustomer.city,
                state: nextCustomer.state,
                country: nextCustomer.country,
                postal_code: nextCustomer.postal_code,
                state_code: customerStateCode
              }
            : invoice.customer_snapshot,
          updated_at: now
        };

        set((s) => {
          const nextInvoiceItems = { ...s.invoiceItems };
          for (const d of itemDeletes) delete nextInvoiceItems[d.id];
          for (const item of itemUpserts) nextInvoiceItems[item.id] = item;
          return {
            invoices: { ...s.invoices, [invoiceId]: updated },
            invoiceItems: nextInvoiceItems
          };
        });

        persistChanges(
          {
            invoices: [updated as unknown as Record<string, unknown>],
            ...(itemUpserts.length > 0
              ? { invoiceItems: itemUpserts as unknown as Record<string, unknown>[] }
              : {})
          },
          itemDeletes
        );

        get().logAudit(
          'INVOICE_UPDATED',
          'INVOICE',
          invoiceId,
          {
            invoiceNumber: invoice.invoice_number,
            customerId: nextCustomerId,
            invoiceDate: nextDate,
            grandTotal: updated.grand_total,
            discountPercent: nextDiscountPercent,
            discountAmount: nextDiscountAmount,
            status: updated.status,
            lineCount: nextItems.length
          },
          {
            customerId: invoice.customer_id,
            invoiceDate: invoice.invoice_date,
            grandTotal: invoice.grand_total,
            discountPercent: invoice.discount_percent ?? 0,
            discountAmount: invoice.discount_amount ?? 0,
            otherCharges: invoice.other_charges,
            notes: invoice.notes
          }
        );

        return { success: true };
      },

      deleteInvoice: (invoiceId) => {
        const state = get();
        const invoice = state.invoices[invoiceId];
        if (!invoice) return { success: false, error: 'Invoice not found.' };

        const items = Object.values(state.invoiceItems).filter((i) => i.invoice_id === invoiceId);
        const allocations = Object.values(state.invoiceAllocations).filter(
          (a) => a.invoice_id === invoiceId
        );
        const payments = Object.values(state.invoicePayments).filter(
          (p) => p.invoice_id === invoiceId
        );
        // A live invoice with money recorded must be cancelled first — the
        // cancel action reverses those payments, so the customer balance and
        // reports adjust before the record is removed. A cancelled invoice is
        // already void and can be deleted with its (cancelled) payments.
        if (invoice.status !== 'CANCELLED' && payments.some((p) => p.status === 'ACTIVE')) {
          return {
            success: false,
            error: `Invoice #${invoice.invoice_number} has payments recorded. Cancel the invoice first, then delete it.`
          };
        }

        // Release the number only when it is the LAST one issued in its series
        // (GST or CM): the next invoice then reuses it. An older number leaves
        // a gap and is never re-issued, so two live documents can never share
        // a number.
        const isCash = (invoice.document_type ?? 'GST_INVOICE') === 'CASH_MEMO';
        const seriesKey = isCash ? `CM-${invoice.fy}` : invoice.fy;
        const series = Object.values(state.invoiceSeries).find((s) => s.fy === seriesKey);
        const seq = isCash
          ? (() => {
              const m = /^CM-(\d+)$/.exec(invoice.invoice_number.trim());
              return m ? Number(m[1]) : null;
            })()
          : /^\d+$/.test(invoice.invoice_number.trim())
            ? Number(invoice.invoice_number.trim())
            : null;
        let seriesUpdate: InvoiceSeries | null = null;
        if (series && seq !== null && Number.isInteger(seq) && series.next_number === seq + 1) {
          const otherMax = Object.values(state.invoices).reduce((max, other) => {
            if (other.id === invoiceId || other.fy !== invoice.fy) return max;
            if ((other.document_type ?? 'GST_INVOICE') !== (invoice.document_type ?? 'GST_INVOICE')) {
              return max;
            }
            const n = isCash
              ? (() => {
                  const m = /^CM-(\d+)$/.exec(other.invoice_number.trim());
                  return m ? Number(m[1]) : null;
                })()
              : /^\d+$/.test(other.invoice_number.trim())
                ? Number(other.invoice_number.trim())
                : null;
            return n !== null && Number.isInteger(n) ? Math.max(max, n) : max;
          }, 0);
          if (otherMax < seq) {
            seriesUpdate = { ...series, next_number: seq };
          }
        }

        const now = new Date().toISOString();
        set((s) => {
          const invoices = { ...s.invoices };
          delete invoices[invoiceId];
          const invoiceItems = { ...s.invoiceItems };
          for (const i of items) delete invoiceItems[i.id];
          const invoiceAllocations = { ...s.invoiceAllocations };
          for (const a of allocations) delete invoiceAllocations[a.id];
          const invoicePayments = { ...s.invoicePayments };
          for (const p of payments) delete invoicePayments[p.id];
          const invoiceSeries = seriesUpdate
            ? { ...s.invoiceSeries, [seriesUpdate.id]: seriesUpdate }
            : s.invoiceSeries;
          return { invoices, invoiceItems, invoiceAllocations, invoicePayments, invoiceSeries };
        });

        persistChanges(
          seriesUpdate
            ? { invoiceSeries: [seriesUpdate as unknown as Record<string, unknown>] }
            : {},
          [
            ...allocations.map((a) => ({ table: 'invoice_allocations', id: a.id })),
            ...items.map((i) => ({ table: 'invoice_items', id: i.id })),
            ...payments.map((p) => ({ table: 'invoice_payments', id: p.id })),
            { table: 'invoices', id: invoiceId }
          ]
        );

        get().logAudit(
          'INVOICE_DELETED',
          'INVOICE',
          invoiceId,
          {
            invoiceNumber: invoice.invoice_number,
            fy: invoice.fy,
            customerName: invoice.customer_snapshot.customer_name,
            grandTotal: invoice.grand_total,
            status: invoice.status,
            releasedNumber: seriesUpdate ? seq : null
          },
          null,
          { deletedAt: now }
        );

        return { success: true };
      },

      createInvoicePayment: ({ invoiceId, amount, paymentMethod, referenceNumber, notes, paymentDate, returnCredit = 0 }) => {
        const cashAmount = roundCurrency(amount);
        const creditAmount = roundCurrency(returnCredit);
        if (cashAmount < 0 || creditAmount < 0) {
          return { success: false, error: 'Payment amounts cannot be negative.' };
        }
        // Credit may cover the whole outstanding (cash 0); nothing to settle at all is an error.
        if (cashAmount <= 0 && creditAmount <= 0) {
          return { success: false, error: 'Payment amount must be greater than zero.' };
        }

        const invoice = get().invoices[invoiceId];
        if (!invoice) return { success: false, error: 'Invoice not found.' };
        if (invoice.status !== 'FINALIZED') {
          return { success: false, error: 'Payments can only be recorded against finalized invoices.' };
        }

        const { outstanding } = get().getInvoiceOutstanding(invoiceId);
        const total = roundCurrency(cashAmount + creditAmount);
        // Credit availability first â€” the more specific rejection (the
        // outstanding cap may also trip, but "only X available" explains why).
        if (creditAmount > 0) {
          const available = get().getCustomerReturnCredit(invoice.customer_id);
          if (creditAmount > available) {
            return { success: false, error: `Only ${available} return credit available.` };
          }
        }
        if (total > roundCurrency(outstanding)) {
          return {
            success: false,
            error: `Payment amount (${total}) exceeds remaining outstanding balance (${outstanding}).`
          };
        }

        const now = new Date().toISOString();
        const newPayments: InvoicePayment[] = [];
        let appliedMovs: CustomerInventoryMovement[] = [];

        // Credit portion: consume the customer's RETURN movements oldest-first
        // (same policy as applyReturnCreditToInvoice) and record it as its own
        // OTHER / RETURN-CREDIT payment row â€” no cash moves.
        if (creditAmount > 0) {
          const returnMovs = Object.values(get().customerInventoryMovements)
            .filter((m) => m.customer_id === invoice.customer_id && m.movement_type === 'RETURN' && (m.rate ?? 0) > 0)
            .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

          let remaining = creditAmount;
          for (const m of returnMovs) {
            if (remaining <= 0) break;
            const earned = roundCurrency((m.rate ?? 0) * m.quantity);
            const unspent = roundCurrency(earned - (m.credit_applied_amount ?? 0));
            if (unspent <= 0) continue;
            const take = Math.min(unspent, remaining);
            appliedMovs.push({
              ...m,
              credit_applied_amount: roundCurrency((m.credit_applied_amount ?? 0) + take)
            });
            remaining = roundCurrency(remaining - take);
          }

          newPayments.push({
            id: `pay-${Date.now()}-credit`,
            invoice_id: invoiceId,
            payment_date: paymentDate || now,
            amount: creditAmount,
            payment_method: 'OTHER',
            reference_number: 'RETURN-CREDIT',
            notes: 'Applied return credit',
            status: 'ACTIVE',
            created_at: now,
            updated_at: now
          });
        }

        if (cashAmount > 0) {
          const payId = `pay-${Date.now()}`;
          newPayments.push({
            id: payId,
            invoice_id: invoiceId,
            payment_date: paymentDate || now,
            amount: cashAmount,
            payment_method: paymentMethod,
            reference_number: referenceNumber || `REF-${Math.floor(100000 + Math.random() * 900000)}`,
            notes: notes || '',
            status: 'ACTIVE',
            created_at: now,
            updated_at: now
          });
        }

        set((state) => {
          const payments = { ...state.invoicePayments };
          for (const p of newPayments) payments[p.id] = p;
          const movements = { ...state.customerInventoryMovements };
          for (const m of appliedMovs) movements[m.id] = m;
          return { invoicePayments: payments, customerInventoryMovements: movements };
        });

        persistDiff({ invoicePayments: newPayments as unknown as Record<string, unknown>[] });
        if (appliedMovs.length > 0) {
          persistDiff({ customerInventoryMovements: appliedMovs as unknown as Record<string, unknown>[] });
        }

        for (const p of newPayments) {
          get().logAudit('PAYMENT_CREATED', 'INVOICE_PAYMENT', p.id, {
            invoiceId,
            invoiceNumber: invoice.invoice_number,
            amount: p.amount,
            paymentMethod: p.payment_method
          });
        }
        if (appliedMovs.length > 0) {
          get().logAudit('RETURN_CREDIT_APPLIED', 'INVOICE', invoiceId, {
            invoiceNumber: invoice.invoice_number,
            customerId: invoice.customer_id,
            amount: creditAmount,
            movementsConsumed: appliedMovs.map((m) => m.id)
          });
        }

        return { success: true, paymentId: newPayments[newPayments.length - 1]?.id };
      },

      createBulkInvoicePayment: ({ customerId, invoiceIds, amount, paymentMethod, referenceNumber, notes, paymentDate }) => {
        const cashAmount = roundCurrency(amount);
        if (cashAmount <= 0) return { success: false, error: 'Payment amount must be greater than zero.' };
        const ids = [...new Set(invoiceIds)];
        if (ids.length === 0) return { success: false, error: 'Select at least one bill to settle.' };

        // Every selected bill must belong to the customer, be FINALIZED and
        // still carry a balance — the UI only offers such bills, so any
        // mismatch means a stale selection and must fail loudly, not skip.
        const selected: Array<{ invoice: Invoice; outstanding: number }> = [];
        for (const id of ids) {
          const invoice = get().invoices[id];
          if (!invoice) return { success: false, error: `Invoice not found: ${id}.` };
          if (invoice.customer_id !== customerId) {
            return { success: false, error: `Invoice ${invoice.invoice_number} does not belong to this customer.` };
          }
          if (invoice.status !== 'FINALIZED') {
            return { success: false, error: `Invoice ${invoice.invoice_number} is not finalized.` };
          }
          const { outstanding } = get().getInvoiceOutstanding(invoice.id);
          if (outstanding <= 0) {
            return { success: false, error: `Invoice ${invoice.invoice_number} has nothing left to settle.` };
          }
          selected.push({ invoice, outstanding: roundCurrency(outstanding) });
        }

        // Settlement order: oldest bill first (by date, then number) — the
        // same order a collector would close them in.
        selected.sort((a, b) =>
          a.invoice.invoice_date.slice(0, 10).localeCompare(b.invoice.invoice_date.slice(0, 10)) ||
          a.invoice.invoice_number.localeCompare(b.invoice.invoice_number, undefined, { numeric: true })
        );
        const totalSelected = roundCurrency(selected.reduce((s, x) => s + x.outstanding, 0));
        if (cashAmount > totalSelected) {
          return {
            success: false,
            error: `Bulk amount (${cashAmount}) exceeds the selected bills' total outstanding (${totalSelected}).`
          };
        }

        // FIFO spread (same math the modal previews): earliest bills close
        // fully; the newest touched bill takes the remainder (partial).
        const now = new Date().toISOString();
        const ref = referenceNumber || `REF-${Math.floor(100000 + Math.random() * 900000)}`;
        const plan = allocateBulkAmount(
          selected.map((x) => ({ id: x.invoice.id, outstanding: x.outstanding })),
          cashAmount
        );
        const newPayments: InvoicePayment[] = plan.map((a, i) => ({
          id: `pay-${Date.now()}-b${i}`,
          invoice_id: a.id,
          payment_date: paymentDate || now,
          amount: a.amount,
          payment_method: paymentMethod,
          reference_number: ref,
          notes: notes || '',
          status: 'ACTIVE' as const,
          created_at: now,
          updated_at: now
        }));
        const allocations = plan.map((a) => ({
          invoiceId: a.id,
          amount: a.amount,
          fullySettled: a.fullySettled
        }));

        set((state) => {
          const payments = { ...state.invoicePayments };
          for (const p of newPayments) payments[p.id] = p;
          return { invoicePayments: payments };
        });
        persistDiff({ invoicePayments: newPayments as unknown as Record<string, unknown>[] });

        for (const p of newPayments) {
          get().logAudit('PAYMENT_CREATED', 'INVOICE_PAYMENT', p.id, {
            invoiceId: p.invoice_id,
            amount: p.amount,
            paymentMethod: p.payment_method,
            bulkReceipt: ref,
            bulkCount: newPayments.length,
            bulkTotal: cashAmount
          });
        }

        return { success: true, paymentIds: newPayments.map((p) => p.id), allocations };
      },

      cancelInvoicePayment: (paymentId: string, reason: string) => {
        const payment = get().invoicePayments[paymentId];
        if (!payment) return { success: false, error: 'Payment not found.' };
        if (payment.status === 'CANCELLED') {
          return { success: false, error: 'Payment is already cancelled.' };
        }

        const now = new Date().toISOString();
        const updated: InvoicePayment = {
          ...payment,
          status: 'CANCELLED',
          notes: `${payment.notes ? payment.notes + ' | ' : ''}Reversed/Cancelled: ${reason}`,
          updated_at: now
        };

        set((state) => ({
          invoicePayments: { ...state.invoicePayments, [paymentId]: updated }
        }));

        persistDiff({ invoicePayments: [updated as unknown as Record<string, unknown>] });
        get().logAudit('PAYMENT_CANCELLED', 'INVOICE_PAYMENT', paymentId, {
          invoiceId: payment.invoice_id,
          amount: payment.amount,
          reason
        });

        return { success: true };
      },

      logAudit: (action, entityType, entityId, newData = null, oldData = null, metadata = null) => {
        const newLog: AuditLog = {
          id: `aud-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          user_id: OWNER_ID,
          user_name: OWNER_NAME,
          action,
          entity_type: entityType,
          entity_id: entityId,
          new_data: newData,
          old_data: oldData,
          metadata,
          created_at: new Date().toISOString()
        };

        set((state) => ({
          auditLogs: [newLog, ...state.auditLogs]
        }));
        if (window.electronAPI && action !== 'APP_START') window.electronAPI.audit_logs.upsert(newLog);
      },

      resetToSeedData: () => {
        // Remove rows that exist in SQLite but not in the seed snapshot,
        // otherwise they would resurrect on the next launch. Audit logs are
        // intentionally append-only (compliance trail) and are not deleted.
        const before = get();
        const seedMaps: Array<[Record<string, unknown>, Record<string, unknown>, string]> = [
          [before.uoms as unknown as Record<string, unknown>, SEED_UOMS as unknown as Record<string, unknown>, 'uoms'],
          [before.customers as unknown as Record<string, unknown>, SEED_CUSTOMERS as unknown as Record<string, unknown>, 'customers'],
          [before.vendors as unknown as Record<string, unknown>, {} as Record<string, unknown>, 'vendors'],
          [before.vendorPrices as unknown as Record<string, unknown>, {} as Record<string, unknown>, 'vendorPrices'],
          [before.vendorPriceHistory as unknown as Record<string, unknown>, {} as Record<string, unknown>, 'vendorPriceHistory'],
          [before.vendorPayments as unknown as Record<string, unknown>, {} as Record<string, unknown>, 'vendorPayments'],
          [before.vendorChallanSeries as unknown as Record<string, unknown>, {} as Record<string, unknown>, 'vendorChallanSeries'],
          [before.vendorReturns as unknown as Record<string, unknown>, {} as Record<string, unknown>, 'vendorReturns'],
          [before.vendorReturnItems as unknown as Record<string, unknown>, {} as Record<string, unknown>, 'vendorReturnItems'],
          [before.vendorReturnSeries as unknown as Record<string, unknown>, {} as Record<string, unknown>, 'vendorReturnSeries'],
          [before.products as unknown as Record<string, unknown>, SEED_PRODUCTS as unknown as Record<string, unknown>, 'products'],
          [before.productUnits as unknown as Record<string, unknown>, SEED_PRODUCT_UNITS as unknown as Record<string, unknown>, 'productUnits'],
          [before.productPrices as unknown as Record<string, unknown>, SEED_PRODUCT_PRICES as unknown as Record<string, unknown>, 'productPrices'],
          [before.customerPrices as unknown as Record<string, unknown>, {} as Record<string, unknown>, 'customerPrices'],
          [before.customerPriceHistory as unknown as Record<string, unknown>, {} as Record<string, unknown>, 'customerPriceHistory'],
          [before.stockReceipts as unknown as Record<string, unknown>, SEED_STOCK_RECEIPTS as unknown as Record<string, unknown>, 'stockReceipts'],
          [before.stockReceiptItems as unknown as Record<string, unknown>, SEED_STOCK_RECEIPT_ITEMS as unknown as Record<string, unknown>, 'stockReceiptItems'],
          [before.inventoryMovements as unknown as Record<string, unknown>, SEED_INVENTORY_MOVEMENTS as unknown as Record<string, unknown>, 'inventoryMovements'],
          [before.customerInventoryMovements as unknown as Record<string, unknown>, SEED_CUSTOMER_INVENTORY_MOVEMENTS as unknown as Record<string, unknown>, 'customerInventoryMovements'],
          [before.dispatchDocuments as unknown as Record<string, unknown>, {} as Record<string, unknown>, 'dispatchDocuments'],
          [before.invoices as unknown as Record<string, unknown>, SEED_INVOICES as unknown as Record<string, unknown>, 'invoices'],
          [before.invoiceItems as unknown as Record<string, unknown>, SEED_INVOICE_ITEMS as unknown as Record<string, unknown>, 'invoiceItems'],
          [before.invoiceAllocations as unknown as Record<string, unknown>, SEED_INVOICE_ALLOCATIONS as unknown as Record<string, unknown>, 'invoiceAllocations'],
          [before.invoiceSeries as unknown as Record<string, unknown>, {} as Record<string, unknown>, 'invoiceSeries'],
          [before.invoicePayments as unknown as Record<string, unknown>, SEED_INVOICE_PAYMENTS as unknown as Record<string, unknown>, 'invoicePayments']
        ];
        for (const [currentMap, seedMap, entityType] of seedMaps) {
          for (const id of Object.keys(currentMap)) {
            if (!seedMap[id]) {
              try {
                window.electronAPI?.store.delete(entityType, id)?.catch(() => {});
              } catch {
                // IPC unavailable â€” memory state remains the source of truth.
              }
            }
          }
        }
        // Business settings is a single row: upsert covers it via persistDiff below.
        set({
          businessSettings: { ...SEED_BUSINESS_SETTINGS },
          uoms: { ...SEED_UOMS },
          customers: { ...SEED_CUSTOMERS },
          vendors: {},
          vendorPrices: {},
          vendorPriceHistory: {},
          vendorPayments: {},
          vendorChallanSeries: {},
      vendorReturns: {},
      vendorReturnItems: {},
      vendorReturnSeries: {},
          products: { ...SEED_PRODUCTS },
          productUnits: { ...SEED_PRODUCT_UNITS },
          productPrices: { ...SEED_PRODUCT_PRICES },
          customerPrices: {},
          customerPriceHistory: {},
          stockReceipts: { ...SEED_STOCK_RECEIPTS },
          stockReceiptItems: { ...SEED_STOCK_RECEIPT_ITEMS },
          inventoryMovements: { ...SEED_INVENTORY_MOVEMENTS },
          customerInventoryMovements: { ...SEED_CUSTOMER_INVENTORY_MOVEMENTS },
          dispatchDocuments: {},
          invoices: { ...SEED_INVOICES },
          invoiceItems: { ...SEED_INVOICE_ITEMS },
          invoiceAllocations: { ...SEED_INVOICE_ALLOCATIONS },
          invoiceSeries: {},
          invoicePayments: { ...SEED_INVOICE_PAYMENTS },
          auditLogs: [...SEED_AUDIT_LOGS]
        });
        // Reset must survive reload: overwrite SQLite with the seed snapshot.
        persistDiff({
          businessSettings: [SEED_BUSINESS_SETTINGS as unknown as Record<string, unknown>],
          uoms: Object.values(SEED_UOMS) as unknown as Record<string, unknown>[],
          customers: Object.values(SEED_CUSTOMERS) as unknown as Record<string, unknown>[],
          products: Object.values(SEED_PRODUCTS) as unknown as Record<string, unknown>[],
          productUnits: Object.values(SEED_PRODUCT_UNITS) as unknown as Record<string, unknown>[],
          productPrices: Object.values(SEED_PRODUCT_PRICES) as unknown as Record<string, unknown>[],
          stockReceipts: Object.values(SEED_STOCK_RECEIPTS) as unknown as Record<string, unknown>[],
          stockReceiptItems: Object.values(SEED_STOCK_RECEIPT_ITEMS) as unknown as Record<string, unknown>[],
          inventoryMovements: Object.values(SEED_INVENTORY_MOVEMENTS) as unknown as Record<string, unknown>[],
          customerInventoryMovements: Object.values(SEED_CUSTOMER_INVENTORY_MOVEMENTS) as unknown as Record<string, unknown>[],
          invoices: Object.values(SEED_INVOICES) as unknown as Record<string, unknown>[],
          invoiceItems: Object.values(SEED_INVOICE_ITEMS) as unknown as Record<string, unknown>[],
          invoiceAllocations: Object.values(SEED_INVOICE_ALLOCATIONS) as unknown as Record<string, unknown>[],
          invoicePayments: Object.values(SEED_INVOICE_PAYMENTS) as unknown as Record<string, unknown>[],
          auditLogs: [...SEED_AUDIT_LOGS] as unknown as Record<string, unknown>[]
        });
      },

    }),
    {
      name: 'acculedger_accounting_store_v1',
      storage: createJSONStorage(() => electronStorage),
      version: 4,
      migrate: (persistedState: any) => {
        if (!persistedState) return persistedState;
        // v3: single-owner â€” drop any legacy multi-user session payload.
        const { users: _legacyUsers, currentUser: _legacyCurrent, ...rest } = persistedState;
        // GST slab change: 18% total (9% CGST + 9% SGST) -> 5% total (2.5% + 2.5%).
        // Bump only known old app defaults (18, and the transient 10 from the
        // intermediate change); a deliberately custom rate is preserved.
        let businessSettings = persistedState.businessSettings;
        if (
          businessSettings &&
          (businessSettings.default_gst_rate === 18 || businessSettings.default_gst_rate === 10)
        ) {
          businessSettings = {
            ...businessSettings,
            default_gst_rate: 5,
            updated_at: new Date().toISOString()
          };
        }
        // v4: FY numbering â€” default the series start number and map for old payloads.
        if (
          businessSettings &&
          (typeof businessSettings.invoice_start_number !== 'number' ||
            !Number.isInteger(businessSettings.invoice_start_number) ||
            businessSettings.invoice_start_number < 1)
        ) {
          businessSettings = {
            ...businessSettings,
            invoice_start_number: 1,
            updated_at: new Date().toISOString()
          };
        }
        if (
          businessSettings &&
          (typeof businessSettings.customer_next_number !== 'number' ||
            !Number.isInteger(businessSettings.customer_next_number) ||
            businessSettings.customer_next_number < 1)
        ) {
          businessSettings = {
            ...businessSettings,
            customer_next_number: 1,
            updated_at: new Date().toISOString()
          };
        }
        if (
          businessSettings &&
          (typeof businessSettings.document_next_number !== 'number' ||
            !Number.isInteger(businessSettings.document_next_number) ||
            businessSettings.document_next_number < 1)
        ) {
          businessSettings = {
            ...businessSettings,
            document_next_number: 1,
            updated_at: new Date().toISOString()
          };
        }
        return {
          ...rest,
          invoiceSeries: (rest as { invoiceSeries?: unknown }).invoiceSeries ?? {},
          dispatchDocuments: (rest as { dispatchDocuments?: unknown }).dispatchDocuments ?? {},
          businessSettings: businessSettings ?? persistedState.businessSettings
        };
      },
      onRehydrateStorage: () => (state) => {
        // Mirror of the migrate() GST slab bump for payloads already at
        // the current version (e.g. web-mode localStorage). Idempotent.
        if (
          state?.businessSettings &&
          (state.businessSettings.default_gst_rate === 18 ||
            state.businessSettings.default_gst_rate === 10)
        ) {
          state.businessSettings = {
            ...state.businessSettings,
            default_gst_rate: 5,
            updated_at: new Date().toISOString()
          };
        }
        if (
          state?.businessSettings &&
          (typeof state.businessSettings.invoice_start_number !== 'number' ||
            !Number.isInteger(state.businessSettings.invoice_start_number) ||
            state.businessSettings.invoice_start_number < 1)
        ) {
          state.businessSettings = {
            ...state.businessSettings,
            invoice_start_number: 1,
            updated_at: new Date().toISOString()
          };
        }
        if (
          state?.businessSettings &&
          (typeof state.businessSettings.customer_next_number !== 'number' ||
            !Number.isInteger(state.businessSettings.customer_next_number) ||
            state.businessSettings.customer_next_number < 1)
        ) {
          state.businessSettings = {
            ...state.businessSettings,
            customer_next_number: 1,
            updated_at: new Date().toISOString()
          };
        }
        if (
          state?.businessSettings &&
          (typeof state.businessSettings.document_next_number !== 'number' ||
            !Number.isInteger(state.businessSettings.document_next_number) ||
            state.businessSettings.document_next_number < 1)
        ) {
          state.businessSettings = {
            ...state.businessSettings,
            document_next_number: 1,
            updated_at: new Date().toISOString()
          };
        }
        if (state && !state.invoiceSeries) {
          (state as unknown as Record<string, unknown>).invoiceSeries = {};
        }
        if (state && !state.dispatchDocuments) {
          (state as unknown as Record<string, unknown>).dispatchDocuments = {};
        }
        if (state && !(state as unknown as Record<string, unknown>).dispatchDocuments) {
          (state as unknown as Record<string, unknown>).dispatchDocuments = {};
        }
        // Strip legacy multi-user payload if present.
        if (state && 'users' in (state as unknown as object)) delete (state as unknown as Record<string, unknown>).users;
        if (state && 'currentUser' in (state as unknown as object)) delete (state as unknown as Record<string, unknown>).currentUser;
      }
    }
  )
);

