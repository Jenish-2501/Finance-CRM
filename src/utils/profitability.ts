// Cash and accrual profitability for the admin. Income = customer collections;
// expense = vendor payments. Accrual views use finalized invoices and the
// purchase cost frozen on each invoice line at billing time.
import type {
  Invoice, InvoiceItem, InvoicePayment, VendorPayment, Customer
} from '../types/database';
import { roundCurrency } from './calculations';
import { invoiceDiscountFactor } from './invoiceDiscount';
import { inRange, type DateRange } from './partyPayments';

export interface ProfitabilityProductRow {
  productId: string;
  productName: string;
  quantity: number;
  revenue: number;
  cost: number;
  margin: number;
}

export interface ProfitabilityCustomerRow {
  customerId: string;
  customerName: string;
  revenue: number;
  cost: number;
  margin: number;
  collected: number;
}

export interface ProfitabilityModel {
  cash: { income: number; expense: number; net: number };
  accrual: { sales: number; cogs: number; grossMargin: number; gst: number; net: number };
  byProduct: ProfitabilityProductRow[];
  byCustomer: ProfitabilityCustomerRow[];
}

export function buildProfitabilityModel(input: {
  invoices: Record<string, Invoice>;
  invoiceItems: Record<string, InvoiceItem>;
  invoicePayments: Record<string, InvoicePayment>;
  vendorPayments: Record<string, VendorPayment>;
  customers: Record<string, Customer>;
  from?: string;
  to?: string;
}): ProfitabilityModel {
  const range: DateRange = { from: input.from, to: input.to };
  const cashIncome = Object.values(input.invoicePayments)
    .filter((p) => p.status === 'ACTIVE' && inRange(p.payment_date, range))
    .reduce((s, p) => roundCurrency(s + p.amount), 0);
  const cashExpense = Object.values(input.vendorPayments)
    .filter((p) => p.status === 'ACTIVE' && inRange(p.payment_date, range))
    .reduce((s, p) => roundCurrency(s + p.amount), 0);

  const productMap = new Map<string, ProfitabilityProductRow>();
  const customerMap = new Map<string, ProfitabilityCustomerRow>();
  let sales = 0;
  let cogs = 0;
  let gst = 0;

  for (const inv of Object.values(input.invoices)) {
    if (inv.status !== 'FINALIZED' || !inRange(inv.invoice_date, range)) continue;
    const factor = invoiceDiscountFactor(inv);
    gst = roundCurrency(gst + inv.cgst + inv.sgst + inv.igst);
    for (const item of Object.values(input.invoiceItems)) {
      if (item.invoice_id !== inv.id) continue;
      const revenue = roundCurrency(item.taxable_amount * factor);
      const cost = roundCurrency(item.quantity * (item.cost_price_snapshot ?? 0));
      sales = roundCurrency(sales + revenue);
      cogs = roundCurrency(cogs + cost);
      const p = productMap.get(item.product_id) ?? {
        productId: item.product_id, productName: item.product_name_snapshot,
        quantity: 0, revenue: 0, cost: 0, margin: 0
      };
      p.quantity = roundCurrency(p.quantity + item.quantity);
      p.revenue = roundCurrency(p.revenue + revenue);
      p.cost = roundCurrency(p.cost + cost);
      productMap.set(item.product_id, p);
      const c = customerMap.get(inv.customer_id) ?? {
        customerId: inv.customer_id,
        customerName: input.customers[inv.customer_id]?.customer_name || inv.customer_snapshot.customer_name || '',
        revenue: 0, cost: 0, margin: 0, collected: 0
      };
      c.revenue = roundCurrency(c.revenue + revenue);
      c.cost = roundCurrency(c.cost + cost);
      customerMap.set(inv.customer_id, c);
    }
  }

  for (const p of Object.values(input.invoicePayments)) {
    if (p.status !== 'ACTIVE' || !inRange(p.payment_date, range)) continue;
    const inv = input.invoices[p.invoice_id];
    if (!inv) continue;
    const c = customerMap.get(inv.customer_id);
    if (c) c.collected = roundCurrency(c.collected + p.amount);
  }
  for (const row of [...productMap.values(), ...customerMap.values()]) {
    row.margin = roundCurrency(row.revenue - row.cost);
  }

  return {
    cash: {
      income: cashIncome, expense: cashExpense,
      net: roundCurrency(cashIncome - cashExpense)
    },
    accrual: {
      sales, cogs,
      grossMargin: roundCurrency(sales - cogs),
      gst,
      net: roundCurrency(sales - cogs)
    },
    byProduct: [...productMap.values()].sort((a, b) => b.margin - a.margin),
    byCustomer: [...customerMap.values()].sort((a, b) => b.margin - a.margin)
  };
}
