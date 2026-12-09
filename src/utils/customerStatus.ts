// A disabled customer is hidden from master lists and pickers, but remains
// selectable while it still has challans that have not been billed — otherwise
// those movements would be stranded. Once every movement is linked to a live
// invoice, the customer drops out of all creation flows. Collections are the
// exception: dues are still shown in the party payment report.
import type {
  Customer,
  CustomerInventoryMovement,
  Invoice,
  InvoiceCustomerInventoryAllocation
} from '../types/database';

export function customerHasPendingChallans(
  customerId: string,
  movements: Record<string, CustomerInventoryMovement>,
  allocations: Record<string, InvoiceCustomerInventoryAllocation>,
  invoices: Record<string, Invoice>
): boolean {
  const billed = new Set(
    Object.values(allocations)
      .filter((a) => invoices[a.invoice_id] && invoices[a.invoice_id].status !== 'CANCELLED')
      .map((a) => a.customer_inventory_movement_id)
  );
  return Object.values(movements).some(
    (m) => m.customer_id === customerId && !billed.has(m.id)
  );
}

export function isCustomerSelectable(
  customer: Customer,
  movements: Record<string, CustomerInventoryMovement>,
  allocations: Record<string, InvoiceCustomerInventoryAllocation>,
  invoices: Record<string, Invoice>
): boolean {
  return customer.is_active || customerHasPendingChallans(customer.id, movements, allocations, invoices);
}

export function selectableCustomers(
  customers: Record<string, Customer>,
  movements: Record<string, CustomerInventoryMovement>,
  allocations: Record<string, InvoiceCustomerInventoryAllocation>,
  invoices: Record<string, Invoice>
): Record<string, Customer> {
  const out: Record<string, Customer> = {};
  for (const [id, customer] of Object.entries(customers)) {
    if (isCustomerSelectable(customer, movements, allocations, invoices)) out[id] = customer;
  }
  return out;
}
