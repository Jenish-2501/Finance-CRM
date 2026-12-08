// Invoice-level concession: a percentage of the (tax-inclusive) grand total,
// frozen on the invoice as both the percentage and the computed amount. Old
// rows get 0/0 and keep their existing payable amount. The stored grand_total
// remains the ORIGINAL bill; net payable = grand_total - discount_amount.
// NEVER edit this file after release. Create a new 002N_*.ts instead.
export const version = 26;
export const name = '0026_invoice_discount';

export const sql = `
ALTER TABLE invoices ADD COLUMN discount_percent REAL NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN discount_amount REAL NOT NULL DEFAULT 0;
`;
