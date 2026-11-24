// GST price mode — how the prices entered in customer pricing and billing
// relate to the GST rate. 'inclusive' (the default): the entered price is the
// final customer-facing amount and the taxable value is extracted from it
// (price ÷ (1 + rate/100)); 'exclusive': GST is added on top of the price.
// NOT NULL with a default so existing rows adopt the inclusive mode without
// a backfill pass.
// NEVER edit this file after release. Create a new 002N_*.ts instead.
export const version = 22;
export const name = '0022_business_gst_price_mode';

export const sql = `
ALTER TABLE business_settings ADD COLUMN gst_price_mode TEXT NOT NULL DEFAULT 'inclusive';
`;
