// A customer can hold several firms (each its own GSTIN). Firms are ordinary
// customer records linked to a parent customer; blank parent = standalone.
// Existing customers keep the previous behaviour (null parent/label).
// NEVER edit this file after release. Create a new 002N_*.ts instead.
export const version = 25;
export const name = '0025_customer_firms';

export const sql = `
ALTER TABLE customers ADD COLUMN parent_customer_id TEXT;
ALTER TABLE customers ADD COLUMN firm_label TEXT;
CREATE INDEX IF NOT EXISTS idx_customers_parent ON customers(parent_customer_id);
`;
