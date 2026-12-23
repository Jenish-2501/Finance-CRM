// Vendor return challans: goods sent back to a vendor, reducing company stock
// and the amount owed to that vendor at the original purchase cost.
// NEVER edit this file after release. Create a new 002N_*.ts instead.
export const version = 29;
export const name = '0029_vendor_returns';

export const sql = `
CREATE TABLE vendor_returns (
  id TEXT PRIMARY KEY NOT NULL,
  vendor_id TEXT NOT NULL,
  return_number TEXT NOT NULL UNIQUE,
  return_date TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE vendor_return_items (
  id TEXT PRIMARY KEY NOT NULL,
  vendor_return_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  unit_id TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit_cost REAL NOT NULL,
  total_cost REAL NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE vendor_return_series (
  id TEXT PRIMARY KEY NOT NULL,
  vendor_id TEXT NOT NULL UNIQUE,
  next_number INTEGER NOT NULL,
  start_number INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_vendor_returns_vendor ON vendor_returns(vendor_id);
`;
