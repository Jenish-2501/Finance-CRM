// Second phone ("order no.") for the business profile — the number customers
// call to place orders, printed beside/below the Ph.No on challans, invoices
// and ledgers. Nullable with no default: existing rows read back as NULL, no
// backfill.
// NEVER edit this file after release. Create a new 002N_*.ts instead.
export const version = 21;
export const name = '0021_business_order_number';

export const sql = `
ALTER TABLE business_settings ADD COLUMN order_number TEXT;
`;
