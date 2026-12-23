/**
 * Database Domain Types matching SQLite Relational Schema.
 * Single-owner desktop app: no roles, no permissions, no users table.
 * Audit / created-by fields always carry the fixed owner identity below.
 */

export const OWNER_ID = 'owner';
export const OWNER_NAME = 'Owner';

/**
 * How the prices entered for products/customers relate to the GST rate (v22).
 * 'inclusive' (default): the entered price IS the final customer-facing amount
 * and the taxable value is extracted out of it (price ÷ (1 + rate/100)).
 * 'exclusive': GST is added on top of the entered price.
 */
export type GstPriceMode = 'inclusive' | 'exclusive';

export interface BusinessSettings {
  id: string;
  business_name: string;
  legal_name: string;
  gst_number: string;
  pan: string;
  address: string;
  city: string;
  state: string;
  country: string;
  postal_code: string;
  phone: string;
  email: string;
  website: string;
  bank_name: string;
  bank_account_number: string;
  ifsc: string;
  branch: string;
  invoice_prefix: string;
  invoice_next_number: number;
  invoice_start_number: number; // first number of each FY series (default 1)
  customer_next_number: number; // floor for auto-assigned plain customer numbers
  document_next_number: number; // floor for auto dispatch-document numbers (shared DISPATCH+RETURN)
  currency: string;
  default_gst_rate: number; // e.g. 5 for 5% total (2.5% CGST + 2.5% SGST intra-state)
  state_code: string; // e.g. "24" for Gujarat to distinguish intra-state (CGST+SGST) vs inter-state (IGST)
  logo_data?: string | null; // optional PNG/JPEG data URL printed as PDF watermark
  gujarati_name?: string | null; // optional Gujarati business name — challan PDF header title (v19)
  order_number?: string | null; // second phone ("order no.") printed beside Ph.No on challans, invoices and ledgers (v22)
  gst_price_mode: GstPriceMode; // v22: 'inclusive' = GST inside the entered price (default), 'exclusive' = GST added on top
  default_hsn_code?: string | null; // v24: business-level HSN prefilled into the product form, null = none
  created_at: string;
  updated_at: string;
}

export interface UnitOfMeasure {
  id: string;
  code: string; // PCS, KG, BOX, GRAM, LITRE, ML, METER, DOZEN, PACK
  name: string;
  description: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Customer {
  id: string;
  customer_name: string;
  customer_number: string; // searchable short code, unique (e.g. C-1001)
  /** Optional parent customer — when set, this record is one "firm" of that group. */
  parent_customer_id?: string | null;
  /** Short label for the firm (e.g. "Firm A"). */
  firm_label?: string | null;
  gujarati_name?: string | null; // optional Gujarati nickname, printed under the legal name on invoices/challans/ledgers
  pan: string;
  gst_number: string;
  mobile: string;
  address: string;
  city: string;
  state: string;
  country: string;
  postal_code: string;
  bank_details?: {
    bank_name?: string;
    account_number?: string;
    ifsc?: string;
  };
  credit_limit?: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Vendor {
  id: string;
  vendor_name: string;
  vendor_number: string; // searchable short code, unique (e.g. V-1001)
  gst_number?: string | null;
  pan?: string | null;
  mobile: string;
  address: string;
  city: string;
  state: string;
  country: string;
  postal_code: string;
  bank_details?: {
    bank_name?: string;
    account_number?: string;
    ifsc?: string;
  };
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface VendorProductPrice {
  id: string;
  vendor_id: string;
  product_id: string;
  unit_id: string;
  price: number;
  created_at: string;
  updated_at: string;
}

export interface VendorPriceHistory {
  id: string;
  vendor_id: string;
  product_id: string;
  unit_id: string;
  old_price: number | null;
  new_price: number | null;
  changed_at: string;
  changed_by: string;
}

export interface VendorPayment {
  id: string;
  vendor_id: string;
  payment_date: string;
  amount: number;
  payment_method: string;
  reference_number: string;
  notes: string;
  status: 'ACTIVE' | 'CANCELLED';
  created_at: string;
  updated_at: string;
}

export interface VendorChallanSeries {
  id: string;
  vendor_id: string;
  next_number: number;
  start_number: number;
  created_at: string;
}

export interface VendorReturn {
  id: string;
  vendor_id: string;
  return_number: string;
  return_date: string;
  notes: string;
  status: 'ACTIVE' | 'CANCELLED';
  created_at: string;
  updated_at: string;
}

export interface VendorReturnItem {
  id: string;
  vendor_return_id: string;
  product_id: string;
  unit_id: string;
  quantity: number;
  unit_cost: number;
  total_cost: number;
  created_at: string;
}

export interface VendorReturnSeries {
  id: string;
  vendor_id: string;
  next_number: number;
  start_number: number;
  created_at: string;
}

export interface Product {
  id: string;
  product_name: string;
  gujarati_name?: string | null; // optional Gujarati display name, shown alongside the English name in the catalog
  hsn_code?: string | null; // HSN tariff code (v24), prefilled from the business default — null = none
  description: string;
  image?: string;
  primary_unit_id: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProductUnit {
  id: string;
  product_id: string;
  unit_id: string;
  conversion_to_primary: number; // e.g., 1 BOX = 20 PCS => conversion_to_primary is 20
  is_stock_unit: boolean;
  is_billing_unit: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProductPrice {
  id: string;
  product_id: string;
  unit_id: string;
  price: number;
  effective_from: string; // ISO date
  effective_to?: string | null; // ISO date or null for active
  created_at: string;
  updated_at: string;
}

// Per-customer selling-price override. No effective dating: the row holds the
// currently agreed price and applies immediately; every change is appended to
// CustomerPriceHistory (separate, append-only table).
export interface CustomerProductPrice {
  id: string;
  customer_id: string;
  product_id: string;
  unit_id: string;
  price: number;
  created_at: string;
  updated_at: string;
}

export interface CustomerPriceHistory {
  id: string;
  customer_id: string;
  product_id: string;
  unit_id: string;
  old_price: number | null; // null = first price ever set
  new_price: number | null; // null = override removed
  changed_at: string;
  changed_by: string; // owner identity
}

export interface StockReceipt {
  id: string;
  receipt_number: string;
  receipt_date: string;
  supplier_name: string;
  reference_number: string;
  /** v28: vendor purchase challan (source='VENDOR') or legacy manual receipt. */
  vendor_id?: string | null;
  challan_number?: string | null;
  challan_date?: string | null;
  source?: 'MANUAL' | 'VENDOR';
  notes: string;
  status: 'RECEIVED' | 'CANCELLED';
  created_at: string;
  updated_at: string;
}

export interface StockReceiptItem {
  id: string;
  stock_receipt_id: string;
  product_id: string;
  unit_id: string;
  quantity: number;
  unit_cost: number;
  total_cost: number;
  created_at: string;
}

export type InventoryMovementType =
  | 'STOCK_IN'
  | 'CUSTOMER_DISPATCH'
  | 'CUSTOMER_RETURN'
  | 'ADJUSTMENT_IN'
  | 'ADJUSTMENT_OUT'
  | 'VENDOR_RETURN';

export interface InventoryMovement {
  id: string;
  product_id: string;
  unit_id: string;
  quantity: number; // Always positive magnitude; sign is governed by movement_type
  movement_type: InventoryMovementType;
  movement_date: string;
  reference_type: 'STOCK_RECEIPT' | 'CUSTOMER_DISPATCH' | 'CUSTOMER_RETURN' | 'MANUAL_ADJUSTMENT' | 'VENDOR_RETURN';
  reference_id: string;
  notes: string;
  created_at: string;
  created_by: string; // user id
}

export type CustomerMovementType =
  | 'DISPATCH'
  | 'RETURN'
  | 'ADJUSTMENT_IN'
  | 'ADJUSTMENT_OUT';

export interface CustomerInventoryMovement {
  id: string;
  customer_id: string;
  product_id: string;
  unit_id: string;
  quantity: number; // Always positive magnitude
  movement_type: CustomerMovementType;
  movement_date: string;
  reference_type: 'DISPATCH' | 'RETURN' | 'MANUAL_ADJUSTMENT';
  reference_id: string;
  document_id: string | null; // FK → dispatch_documents.id (backfilled by v9)
  // v20: RETURN rows carry the taken-back unit rate (rate × quantity = the
  // customer's return credit) and the amount of that credit already applied
  // to invoices (manual apply, oldest returns first). Other rows leave them.
  rate?: number | null;
  credit_applied_amount?: number;
  created_at: string;
  created_by: string; // user id
}

export type DispatchDocumentType = 'DISPATCH' | 'RETURN';

// One row per dispatch challan / return slip. The document number lives ONCE
// here (UNIQUE per customer + type); movements point at it via document_id.
export interface DispatchDocument {
  id: string;
  document_number: string;
  customer_id: string;
  document_type: DispatchDocumentType;
  document_date: string;
  created_at: string;
}

export type InvoiceStatus = 'DRAFT' | 'FINALIZED' | 'CANCELLED';

export interface InvoiceCustomerSnapshot {
  customer_name: string;
  /** Frozen customer number/code (M/3-style prefix on the attached invoice). */
  customer_number?: string;
  /** Frozen Gujarati nickname, printed under the legal name on invoices. */
  gujarati_name?: string | null;
  pan: string;
  gst_number: string;
  email: string;
  mobile: string;
  address: string;
  city: string;
  state: string;
  country: string;
  postal_code: string;
  state_code: string;
}

export interface InvoiceBusinessSnapshot {
  business_name: string;
  legal_name: string;
  gst_number: string;
  pan: string;
  address: string;
  city: string;
  state: string;
  country: string;
  postal_code: string;
  phone: string;
  email: string;
  website: string;
  state_code: string;
  order_number?: string; // second phone ("order no."); absent on invoices billed before v22
  gst_price_mode?: GstPriceMode; // how the billed prices relate to GST; absent on invoices billed before v22
}

export interface InvoiceBankSnapshot {
  bank_name: string;
  bank_account_number: string;
  ifsc: string;
  branch: string;
}

/**
 * Invoice document type. 'GST_INVOICE' is the tax invoice on the per-FY GST
 * series (GSTR-1 B2B/B2C). 'CASH_MEMO' is a cash sale: zero GST, its own
 * per-FY "CM-<fy>" number series (invoice_number 'CM-<n>') — it never
 * consumes a tax invoice number and never enters GSTR-1. Lifecycle matches
 * a GST invoice exactly: status per creation, payment collected afterwards
 * from the Payments tab (in cash).
 */
export type InvoiceDocType = 'GST_INVOICE' | 'CASH_MEMO';

export interface Invoice {
  id: string;
  invoice_number: string;
  customer_id: string;
  invoice_date: string;
  fy: string; // financial year of invoice_date, e.g. '2025-26'; number is unique within it
  billing_period_start: string;
  billing_period_end: string;
  status: InvoiceStatus;
  /** Absent on rows persisted before migration 0023 — treat as 'GST_INVOICE'. */
  document_type?: InvoiceDocType;
  subtotal: number;
  discount: number;
  taxable_amount: number;
  cgst: number;
  sgst: number;
  igst: number;
  other_charges: number;
  grand_total: number;
  /** Invoice-level concession as a percentage of grand_total (0 = none). */
  discount_percent?: number;
  /** Concession amount. From v27 it is taken on the pre-GST taxable amount. */
  discount_amount?: number;
  /** Total before the discount (v27); printed on the invoice for comparison. */
  original_grand_total?: number;
  /** 'TAXABLE' = discount before GST (v27+); 'GRAND' = legacy v26 behaviour. */
  discount_basis?: 'TAXABLE' | 'GRAND';
  customer_snapshot: InvoiceCustomerSnapshot;
  business_snapshot: InvoiceBusinessSnapshot;
  bank_snapshot: InvoiceBankSnapshot;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface InvoiceItem {
  id: string;
  invoice_id: string;
  product_id: string;
  product_name_snapshot: string;
  hsn_snapshot?: string | null; // HSN at billing time (v24), null = bill created before v24
  unit_id: string;
  uom_snapshot: string;
  quantity: number;
  unit_price: number;
  discount: number;
  taxable_amount: number;
  gst_rate: number;
  cgst: number;
  sgst: number;
  igst: number;
  extra_charges: number;
  line_total: number;
  /** v28: weighted-average purchase cost frozen at billing time. */
  cost_price_snapshot?: number | null;
  created_at: string;
}

/**
 * CRITICAL ARCHITECTURAL TABLE:
 * Explicit link between Invoice and Customer Inventory Movements.
 * Eliminates naive date or "is_billed" hacks.
 */
export interface InvoiceCustomerInventoryAllocation {
  id: string;
  invoice_id: string;
  customer_inventory_movement_id: string;
  allocated_quantity: number;
  created_at: string;
}

// Per-financial-year invoice numbering series. Plain numbers restart at
// start_number every FY; created on first use (automatic rollover).
export interface InvoiceSeries {
  id: string;
  fy: string;
  next_number: number;
  start_number: number;
  created_at: string;
}

export type PaymentMethod = 'CASH' | 'BANK_TRANSFER' | 'UPI' | 'CHEQUE' | 'OTHER';

export interface InvoicePayment {
  id: string;
  invoice_id: string;
  payment_date: string;
  amount: number;
  payment_method: PaymentMethod;
  reference_number: string;
  notes: string;
  status: 'ACTIVE' | 'CANCELLED';
  created_at: string;
  updated_at: string;
}

export interface AuditLog {
  id: string;
  user_id: string;
  user_name: string;
  action: string;
  entity_type: string;
  entity_id: string;
  old_data?: Record<string, unknown> | null;
  new_data?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  created_at: string;
}
