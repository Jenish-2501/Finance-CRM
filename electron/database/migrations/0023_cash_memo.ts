// Cash memos — a second invoice document type for sales the client settles
// in cash (per their trade practice, such a sale does NOT raise a GST tax
// invoice and must NOT consume a tax invoice number). Every invoice row is
// now explicitly typed:
//   'GST_INVOICE' (the default — every existing row adopts it untouched)
//   'CASH_MEMO'   (zero GST, its own per-FY "CM-<fy>" counter row in
//                  invoice_series, invoice_number 'CM-<n>'; lifecycle like
//                  any invoice — status per creation, payment collected
//                  afterwards from the Payments tab in cash)
// NOT NULL with a default so existing rows and old databases converge without
// a backfill pass.
// NEVER edit this file after release. Create a new 002N_*.ts instead.
export const version = 23;
export const name = '0023_cash_memo';

export const sql = `
ALTER TABLE invoices ADD COLUMN document_type TEXT NOT NULL DEFAULT 'GST_INVOICE';
`;
