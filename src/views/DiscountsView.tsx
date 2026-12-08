// Party-wise discount register. Read-only record of every concession given on
// a finalized bill: original amount, discount %/amount, and net payable. The
// same date-range semantics as the party payment report (invoice date filter).
import React, { useMemo, useState } from 'react';
import { useAccountingStore } from '../store/accountingStore';
import { formatINR, roundCurrency, formatDateDMY } from '../utils/calculations';
import { invoiceDiscountAmount, invoiceNetPayable } from '../utils/invoiceDiscount';
import { invoiceDisplayNumber } from '../utils/invoiceNumber';
import { inRange } from '../utils/partyPayments';
import {
  Button, DateInput, KpiCard, Label, PageHeader, TableShell, Table, THead, TBody, TR, TH, TD, Well
} from '../components/ui';

interface DiscountBill {
  id: string;
  date: string;
  number: string;
  customerId: string;
  customerName: string;
  customerNumber: string;
  original: number;
  percent: number;
  discount: number;
  net: number;
}

interface PartyDiscountRow {
  customerId: string;
  customerName: string;
  customerNumber: string;
  billCount: number;
  original: number;
  discount: number;
  net: number;
}

export const DiscountsView: React.FC = () => {
  const { invoices, customers } = useAccountingStore();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const bills = useMemo<DiscountBill[]>(() => {
    const range = { from: from || undefined, to: to || undefined };
    return Object.values(invoices)
      .filter((inv) => inv.status === 'FINALIZED')
      .filter((inv) => invoiceDiscountAmount(inv) > 0 || (inv.discount_percent ?? 0) > 0)
      .filter((inv) => inRange(inv.invoice_date, range))
      .map((inv) => {
        const party = customers[inv.customer_id];
        return {
          id: inv.id,
          date: inv.invoice_date,
          number: invoiceDisplayNumber(inv),
          customerId: inv.customer_id,
          customerName: party?.customer_name || inv.customer_snapshot.customer_name,
          customerNumber: party?.customer_number || inv.customer_snapshot.customer_number || '',
          original: inv.grand_total,
          percent: inv.discount_percent ?? 0,
          discount: invoiceDiscountAmount(inv),
          net: invoiceNetPayable(inv)
        };
      })
      .sort((a, b) => b.date.localeCompare(a.date) || a.customerName.localeCompare(b.customerName));
  }, [invoices, customers, from, to]);

  const parties = useMemo<PartyDiscountRow[]>(() => {
    const byParty = new Map<string, PartyDiscountRow>();
    for (const bill of bills) {
      const row = byParty.get(bill.customerId) ?? {
        customerId: bill.customerId,
        customerName: bill.customerName,
        customerNumber: bill.customerNumber,
        billCount: 0,
        original: 0,
        discount: 0,
        net: 0
      };
      row.billCount += 1;
      row.original = roundCurrency(row.original + bill.original);
      row.discount = roundCurrency(row.discount + bill.discount);
      row.net = roundCurrency(row.net + bill.net);
      byParty.set(bill.customerId, row);
    }
    return [...byParty.values()].sort((a, b) => a.customerName.localeCompare(b.customerName));
  }, [bills]);

  const totals = useMemo(() => ({
    original: roundCurrency(bills.reduce((s, b) => s + b.original, 0)),
    discount: roundCurrency(bills.reduce((s, b) => s + b.discount, 0)),
    net: roundCurrency(bills.reduce((s, b) => s + b.net, 0))
  }), [bills]);

  const ranged = Boolean(from || to);
  const periodLabel = ranged
    ? `${from || 'start'} → ${to || 'end'}`
    : 'All time';

  return (
    <div className="space-y-6">
      <PageHeader
        title="Party Discounts"
        subtitle="Concessions given on finalized bills — original amount, discount and net payable, by party."
      />

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label className="mb-1">From</Label>
          <DateInput value={from} onChange={setFrom} className="w-40 font-mono" ariaLabel="From date" />
        </div>
        <div>
          <Label className="mb-1">To</Label>
          <DateInput value={to} onChange={setTo} className="w-40 font-mono" ariaLabel="To date" />
        </div>
        {ranged && (
          <Button variant="secondary" size="sm" onClick={() => { setFrom(''); setTo(''); }}>
            Clear range
          </Button>
        )}
        <span className="text-[11px] font-mono text-muted-foreground pb-1">{periodLabel}</span>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard label="Discounted bills" value={String(bills.length)} sub={periodLabel} />
        <KpiCard label="Original billed" value={formatINR(totals.original)} tone="info" />
        <KpiCard label="Discount given" value={formatINR(totals.discount)} tone="warning" />
        <KpiCard label="Net payable" value={formatINR(totals.net)} tone="success" />
      </div>

      {bills.length === 0 ? (
        <Well>
          <p className="text-xs text-muted-foreground">
            No discounts recorded{ranged ? ' in this date range' : ''}. Discounts are added while creating or editing an invoice.
          </p>
        </Well>
      ) : (
        <>
          <section className="space-y-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Party-wise summary
            </h2>
            <TableShell>
              <div className="overflow-x-auto">
                <Table className="text-left border-collapse">
                  <THead>
                    <TR className="hover:bg-transparent">
                      <TH scope="col">Party</TH>
                      <TH scope="col" className="text-right">Bills</TH>
                      <TH scope="col" className="text-right">Original Amount</TH>
                      <TH scope="col" className="text-right">Discount</TH>
                      <TH scope="col" className="text-right">Net Payable</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {parties.map((row) => (
                      <TR key={row.customerId}>
                        <TD>
                          <div className="font-semibold">{row.customerName}</div>
                          <div className="text-[10px] font-mono text-muted-foreground">{row.customerNumber}</div>
                        </TD>
                        <TD className="text-right font-mono">{row.billCount}</TD>
                        <TD className="text-right font-mono">{formatINR(row.original)}</TD>
                        <TD className="text-right font-mono text-amber-800 dark:text-amber-300">− {formatINR(row.discount)}</TD>
                        <TD className="text-right font-mono font-bold text-emerald-800 dark:text-emerald-300">{formatINR(row.net)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </div>
            </TableShell>
          </section>

          <section className="space-y-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Bill-wise details
            </h2>
            <TableShell>
              <div className="overflow-x-auto">
                <Table className="text-left border-collapse">
                  <THead>
                    <TR className="hover:bg-transparent">
                      <TH scope="col">Date</TH>
                      <TH scope="col">Invoice No.</TH>
                      <TH scope="col">Party</TH>
                      <TH scope="col" className="text-right">Original Amount</TH>
                      <TH scope="col" className="text-right">Discount %</TH>
                      <TH scope="col" className="text-right">Discount Amount</TH>
                      <TH scope="col" className="text-right">Net Payable</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {bills.map((bill) => (
                      <TR key={bill.id}>
                        <TD className="font-mono text-[11px] text-muted-foreground">
                          {formatDateDMY(bill.date)}
                        </TD>
                        <TD className="font-mono font-semibold">{bill.number}</TD>
                        <TD>{bill.customerName}</TD>
                        <TD className="text-right font-mono">{formatINR(bill.original)}</TD>
                        <TD className="text-right font-mono">{bill.percent}%</TD>
                        <TD className="text-right font-mono text-amber-800 dark:text-amber-300">− {formatINR(bill.discount)}</TD>
                        <TD className="text-right font-mono font-bold text-emerald-800 dark:text-emerald-300">{formatINR(bill.net)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </div>
            </TableShell>
          </section>
        </>
      )}
    </div>
  );
};
