// HSN code replaces the SKU everywhere. A business-level default HSN lives in
// business_settings and auto-fills the product form (still editable per
// product); invoice items freeze hsn_snapshot at billing time (same snapshot
// discipline as product_name_snapshot); the SKU columns — never shown to the
// client by their trade practice and auto-generated noise — are dropped.
// Development-stage removal: existing products get a dummy HSN backfill
// ('7318' — fasteners) and old invoice items inherit their product's HSN.
// NEVER edit this file after release. Create a new 002N_*.ts instead.
export const version = 24;
export const name = '0024_business_hsn';

export const sql = `
ALTER TABLE business_settings ADD COLUMN default_hsn_code TEXT;
ALTER TABLE products ADD COLUMN hsn_code TEXT;
UPDATE products SET hsn_code = '7318';
ALTER TABLE products DROP COLUMN sku;
ALTER TABLE invoice_items ADD COLUMN hsn_snapshot TEXT;
UPDATE invoice_items
  SET hsn_snapshot = (SELECT hsn_code FROM products WHERE products.id = invoice_items.product_id)
  WHERE hsn_snapshot IS NULL;
ALTER TABLE invoice_items DROP COLUMN sku_snapshot;
`;
