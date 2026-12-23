import { sqliteTable, text, integer, real } from 'drizzle-orm/sqlite-core';

export const vendors = sqliteTable('vendors', {
  id: text('id').primaryKey(),
  vendorName: text('vendor_name').notNull(),
  vendorNumber: text('vendor_number').notNull(),
  gstNumber: text('gst_number'),
  pan: text('pan'),
  mobile: text('mobile').notNull().default(''),
  address: text('address').notNull().default(''),
  city: text('city').notNull().default(''),
  state: text('state').notNull().default(''),
  country: text('country').notNull().default(''),
  postalCode: text('postal_code').notNull().default(''),
  bankDetails: text('bank_details'), // JSON string | null
  isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const vendorProductPrices = sqliteTable('vendor_product_prices', {
  id: text('id').primaryKey(),
  vendorId: text('vendor_id').notNull(),
  productId: text('product_id').notNull(),
  unitId: text('unit_id').notNull(),
  price: real('price').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const vendorPriceHistory = sqliteTable('vendor_price_history', {
  id: text('id').primaryKey(),
  vendorId: text('vendor_id').notNull(),
  productId: text('product_id').notNull(),
  unitId: text('unit_id').notNull(),
  oldPrice: real('old_price'),
  newPrice: real('new_price'),
  changedAt: text('changed_at').notNull(),
  changedBy: text('changed_by').notNull(),
});

export const vendorPayments = sqliteTable('vendor_payments', {
  id: text('id').primaryKey(),
  vendorId: text('vendor_id').notNull(),
  paymentDate: text('payment_date').notNull(),
  amount: real('amount').notNull(),
  paymentMethod: text('payment_method').notNull(),
  referenceNumber: text('reference_number').notNull().default(''),
  notes: text('notes').notNull().default(''),
  status: text('status').notNull().default('ACTIVE'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const vendorChallanSeries = sqliteTable('vendor_challan_series', {
  id: text('id').primaryKey(),
  vendorId: text('vendor_id').notNull(),
  nextNumber: integer('next_number').notNull(),
  startNumber: integer('start_number').notNull(),
  createdAt: text('created_at').notNull(),
});

export const vendorReturns = sqliteTable('vendor_returns', {
  id: text('id').primaryKey(),
  vendorId: text('vendor_id').notNull(),
  returnNumber: text('return_number').notNull(),
  returnDate: text('return_date').notNull(),
  notes: text('notes').notNull().default(''),
  status: text('status').notNull().default('ACTIVE'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const vendorReturnItems = sqliteTable('vendor_return_items', {
  id: text('id').primaryKey(),
  vendorReturnId: text('vendor_return_id').notNull(),
  productId: text('product_id').notNull(),
  unitId: text('unit_id').notNull(),
  quantity: real('quantity').notNull(),
  unitCost: real('unit_cost').notNull(),
  totalCost: real('total_cost').notNull(),
  createdAt: text('created_at').notNull(),
});

export const vendorReturnSeries = sqliteTable('vendor_return_series', {
  id: text('id').primaryKey(),
  vendorId: text('vendor_id').notNull(),
  nextNumber: integer('next_number').notNull(),
  startNumber: integer('start_number').notNull(),
  createdAt: text('created_at').notNull(),
});

export type VendorRow = typeof vendors.$inferSelect;
export type VendorProductPriceRow = typeof vendorProductPrices.$inferSelect;
export type VendorPaymentRow = typeof vendorPayments.$inferSelect;
