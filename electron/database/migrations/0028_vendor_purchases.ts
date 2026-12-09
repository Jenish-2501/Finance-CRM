// Vendor master, vendor product pricing, purchase challans (as stock receipts
// carrying a vendor), vendor payments and a frozen cost price on invoice lines.
// Manual stock receipts remain valid (source='MANUAL', no vendor fields).
// NEVER edit this file after release. Create a new 002N_*.ts instead.
export const version = 28;
export const name = '0028_vendor_purchases';

export const sql = `
CREATE TABLE vendors (
  id TEXT PRIMARY KEY NOT NULL,
  vendor_name TEXT NOT NULL,
  vendor_number TEXT NOT NULL UNIQUE,
  gst_number TEXT,
  pan TEXT,
  mobile TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  postal_code TEXT NOT NULL DEFAULT '',
  bank_details TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE vendor_product_prices (
  id TEXT PRIMARY KEY NOT NULL,
  vendor_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  unit_id TEXT NOT NULL,
  price REAL NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(vendor_id, product_id, unit_id)
);
CREATE TABLE vendor_price_history (
  id TEXT PRIMARY KEY NOT NULL,
  vendor_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  unit_id TEXT NOT NULL,
  old_price REAL,
  new_price REAL,
  changed_at TEXT NOT NULL,
  changed_by TEXT NOT NULL
);
CREATE TABLE vendor_payments (
  id TEXT PRIMARY KEY NOT NULL,
  vendor_id TEXT NOT NULL,
  payment_date TEXT NOT NULL,
  amount REAL NOT NULL,
  payment_method TEXT NOT NULL,
  reference_number TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE vendor_challan_series (
  id TEXT PRIMARY KEY NOT NULL,
  vendor_id TEXT NOT NULL UNIQUE,
  next_number INTEGER NOT NULL,
  start_number INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
ALTER TABLE stock_receipts ADD COLUMN vendor_id TEXT;
ALTER TABLE stock_receipts ADD COLUMN challan_number TEXT;
ALTER TABLE stock_receipts ADD COLUMN challan_date TEXT;
ALTER TABLE stock_receipts ADD COLUMN source TEXT NOT NULL DEFAULT 'MANUAL';
ALTER TABLE invoice_items ADD COLUMN cost_price_snapshot REAL;
CREATE INDEX IF NOT EXISTS idx_vendor_prices_vendor ON vendor_product_prices(vendor_id);
CREATE INDEX IF NOT EXISTS idx_vendor_payments_vendor ON vendor_payments(vendor_id);
CREATE INDEX IF NOT EXISTS idx_stock_receipts_vendor ON stock_receipts(vendor_id);
`;
