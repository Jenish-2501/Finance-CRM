// v26 applied the whole-bill discount to the tax-inclusive grand total.
// v27 changes the basis to the PRE-GST taxable amount: GST is then charged on
// the discounted value. Existing invoices are tagged 'GRAND' and keep their
// old payable; new invoices are 'TAXABLE' and carry their pre-discount total
// in original_grand_total for the printed comparison.
// NEVER edit this file after release. Create a new 002N_*.ts instead.
export const version = 27;
export const name = '0027_taxable_discount';

export const sql = `
ALTER TABLE invoices ADD COLUMN original_grand_total REAL NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN discount_basis TEXT NOT NULL DEFAULT 'GRAND';
UPDATE invoices SET original_grand_total = grand_total WHERE original_grand_total = 0;
`;
