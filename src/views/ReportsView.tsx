import React, { useState } from 'react';
import { useAccountingStore } from '../store/accountingStore';
import { formatINR, roundCurrency, kolkataCalendarDay, formatDateDMY } from '../utils/calculations';
import { Download, Printer, X } from 'lucide-react';
import { Button, CardHeader, Input, DateInput, KpiCard, Label, PageHeader, TableShell, Table, THead, TBody, TR, TH, TD, Well, Tabs } from '../components/ui';
import { buildPartyPaymentReportPdf, docToBase64 } from '../utils/pdfDocuments';
import { printPdfDocument } from '../utils/printDocument';
import { buildPartyPaymentRows, inRange } from '../utils/partyPayments';
import { buildGstr1Model, buildGstr1Csv } from '../utils/gstr1';
import { invoiceDiscountAmount } from '../utils/invoiceDiscount';
import { buildVendorReportRows } from '../utils/vendorReport';
import { buildProfitabilityModel } from '../utils/profitability';
import { useT } from '../i18n';

/** '2026-01-31' → '31-01-2026'; empty shows an ellipsis for partial ranges. */
const dmy = (day: string): string => formatDateDMY(day) || '…';

/** Shared little date-range bar. Defined at module level so typing/picking a
 *  date does not unmount (and blur) the field on every parent re-render. */
const RangeBar: React.FC<{
  from: string; to: string;
  setFrom: (v: string) => void; setTo: (v: string) => void;
  fromLabel: string; toLabel: string; clearLabel: string; allLabel: string;
}> = ({ from, to, setFrom, setTo, fromLabel, toLabel, clearLabel, allLabel }) => (
  <div className="no-print flex flex-wrap items-end gap-3 p-3 bg-muted border border-input rounded-lg">
    <div>
      <Label className="mb-1">{fromLabel}</Label>
      <DateInput value={from} onChange={setFrom} className="w-40 font-mono" ariaLabel="Report from date" />
    </div>
    <div>
      <Label className="mb-1">{toLabel}</Label>
      <DateInput value={to} onChange={setTo} className="w-40 font-mono" ariaLabel="Report to date" />
    </div>
    {(from || to) && (
      <Button variant="secondary" size="sm" onClick={() => { setFrom(''); setTo(''); }}>
        <X className="w-3.5 h-3.5" />
        <span>{clearLabel}</span>
      </Button>
    )}
    <div className="text-[11px] font-mono text-muted-foreground pb-2.5">
      {(from || to) ? `${dmy(from)} → ${dmy(to)}` : allLabel}
    </div>
  </div>
);

/** Current month's first and last calendar day (Kolkata day, like billing). */
const currentMonthRange = (): { from: string; to: string } => {
  const ym = kolkataCalendarDay(new Date()).slice(0, 7);
  const year = Number(ym.slice(0, 4));
  const month = Number(ym.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    from: `${ym}-01`,
    to: `${ym}-${String(lastDay).padStart(2, '0')}`
  };
};

/** Column totals for a GSTR-1 table block — B2B and B2C rows carry the same
    money fields, so one reduction serves both totals rows. */
const sumGstr1 = (
  rows: Array<{ taxableValue: number; cess: number; cgst: number; sgst: number; igst: number }>
) =>
  rows.reduce(
    (acc, r) => ({
      taxableValue: roundCurrency(acc.taxableValue + r.taxableValue),
      cess: roundCurrency(acc.cess + r.cess),
      cgst: roundCurrency(acc.cgst + r.cgst),
      sgst: roundCurrency(acc.sgst + r.sgst),
      igst: roundCurrency(acc.igst + r.igst)
    }),
    { taxableValue: 0, cess: 0, cgst: 0, sgst: 0, igst: 0 }
  );

export const ReportsView: React.FC = () => {
  const { t } = useT();
  const {
    invoices,
    invoiceItems,
    invoicePayments,
    customers,
    businessSettings,
    vendors,
    stockReceipts,
    stockReceiptItems,
    vendorPayments,
    vendorReturns,
    vendorReturnItems
  } = useAccountingStore();

  const [activeReport, setActiveReport] = useState<'partyPayments' | 'gst' | 'vendors' | 'profit'>('partyPayments');
  const [vendorFrom, setVendorFrom] = useState(() => currentMonthRange().from);
  const [vendorTo, setVendorTo] = useState(() => currentMonthRange().to);
  const [profitFrom, setProfitFrom] = useState(() => currentMonthRange().from);
  const [profitTo, setProfitTo] = useState(() => currentMonthRange().to);
  // Party payments opens on the current month by default; "Clear range"
  // still switches it back to all-time.
  const [partyFrom, setPartyFrom] = useState(() => currentMonthRange().from);
  const [partyTo, setPartyTo] = useState(() => currentMonthRange().to);
  const [gstFrom, setGstFrom] = useState('');
  const [gstTo, setGstTo] = useState('');

  const finalizedInvoices = Object.values(invoices).filter((i) => i.status === 'FINALIZED');

  // Party payment report — ONE shared row model (src/utils/partyPayments.ts)
  // for the table and the PDF. Ranged: bills by invoice_date, collections by
  // payment_date inside the window (old dues settled inside the window count
  // as collected — the balance is then the period net). All-time: true
  // outstanding with per-bill clamping.
  const partyRanged = Boolean(partyFrom || partyTo);
  const partyRows = buildPartyPaymentRows({
    customers, invoices, payments: invoicePayments,
    from: partyFrom || undefined, to: partyTo || undefined
  });
  const partyPeriodLabel = partyRanged ? `${dmy(partyFrom)} to ${dmy(partyTo)}` : '';

  const buildPartyPaymentsDoc = () =>
    buildPartyPaymentReportPdf({
      business: businessSettings,
      logoDataUrl: businessSettings.logo_data ?? undefined,
      reportDate: formatDateDMY(new Date()),
      ...(partyRanged ? { periodLabel: partyPeriodLabel } : {}),
      rows: partyRows
    });

  const partyPdfFilename = partyRanged
    ? `Party-Payment-Report-${partyFrom || 'start'}-to-${partyTo || 'end'}.pdf`
    : `Party-Payment-Report-${new Date().toISOString().slice(0, 10)}.pdf`;

  const handleDownloadPartyPaymentsPdf = () => {
    const doc = buildPartyPaymentsDoc();
    if (window.electronAPI?.files?.savePDFBytes) {
      void window.electronAPI.files.savePDFBytes(partyPdfFilename, docToBase64(doc));
      return;
    }
    doc.save(partyPdfFilename);
  };

  // Prints the same PDF bytes as Download — the on-screen table is NOT what
  // goes to the printer, so paper and the saved PDF can never disagree.
  const handlePrintPartyPaymentsPdf = async () => {
    const doc = buildPartyPaymentsDoc();
    if (!window.electronAPI?.printing) {
      window.print();
      return;
    }
    const result = await printPdfDocument(doc, { silent: false });
    if (result && !result.ok && result.error && result.error !== 'PRINT_FAILED') {
      window.alert(`Print failed: ${result.error}`);
    }
  };

  // GST / GSTR-1 — the same FINALIZED bills, filtered by invoice date, laid
  // out the way the GST portal's GSTR-1 tables take entry (B2B invoice+rate
  // rows; B2C rate-wise summary for unregistered parties).
  const gstRanged = Boolean(gstFrom || gstTo);
  const gstInvoices = finalizedInvoices.filter((i) => inRange(i.invoice_date, { from: gstFrom, to: gstTo }));
  const gstr1 = buildGstr1Model({
    invoices: gstInvoices,
    invoiceItems,
    from: gstFrom || undefined,
    to: gstTo || undefined
  });
  // Cash sales settled at the counter — real money, deliberately outside the
  // return. Shown as an info count so the GST numbers stay GST-only.
  const cashMemos = gstInvoices.filter((i) => i.document_type === 'CASH_MEMO');
  const cashMemoTotal = roundCurrency(cashMemos.reduce((s, i) => s + i.grand_total, 0));
  const gstDiscountTotal = roundCurrency(
    gstInvoices
      .filter((i) => i.document_type !== 'CASH_MEMO')
      .reduce((s, i) => s + invoiceDiscountAmount(i), 0)
  );
  const gstPeriodLabel = gstRanged ? `${dmy(gstFrom)} to ${dmy(gstTo)}` : '';
  const b2bSums = sumGstr1(gstr1.b2b);
  const b2cSums = sumGstr1(gstr1.b2c);
  const hsnSums = sumGstr1(gstr1.hsn);
  const hsnQtyTotal = roundCurrency(gstr1.hsn.reduce((s, r) => s + r.quantity, 0));

  const handleDownloadGstr1Csv = () => {
    const { filename, content } = buildGstr1Csv(gstr1, {
      businessName: businessSettings.business_name,
      gstin: businessSettings.gst_number,
      periodLabel: gstRanged ? `${dmy(gstFrom)} to ${dmy(gstTo)}` : 'All time',
      from: gstFrom || undefined,
      to: gstTo || undefined,
      cashMemos: { count: cashMemos.length, total: cashMemoTotal }
    });
    if (window.electronAPI?.files?.saveCSV) {
      void window.electronAPI.files.saveCSV(filename, content);
      return;
    }
    const link = document.createElement('a');
    link.setAttribute('href', 'data:text/csv;charset=utf-8,' + encodeURIComponent(content));
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const totalTaxCollected = roundCurrency(gstr1.totals.cgst + gstr1.totals.sgst + gstr1.totals.igst);
  const vendorRows = buildVendorReportRows({
    vendors, stockReceipts, stockReceiptItems, vendorPayments, vendorReturns, vendorReturnItems,
    to: vendorTo || undefined
  });
  const profitability = buildProfitabilityModel({
    invoices, invoiceItems, invoicePayments, vendorPayments, customers,
    from: profitFrom || undefined, to: profitTo || undefined
  });

  const rangeLabels = {
    fromLabel: t('reports.rangeFrom'),
    toLabel: t('reports.rangeTo'),
    clearLabel: t('reports.rangeClear'),
    allLabel: t('reports.rangeAll')
  };

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <PageHeader
        title={t('reports.title')}
        subtitle={t('reports.subtitle')}
        actions={
          <>
            {activeReport === 'partyPayments' && (
              <>
                <Button variant="secondary" size="sm" onClick={() => void handlePrintPartyPaymentsPdf()}>
                  <Printer className="w-3.5 h-3.5" />
                  <span>{t('reports.partyPrintPdf')}</span>
                </Button>
                <Button variant="primary" size="sm" onClick={handleDownloadPartyPaymentsPdf}>
                  <Download className="w-3.5 h-3.5" />
                  <span>{t('reports.partyDownloadPdf')}</span>
                </Button>
              </>
            )}
            {activeReport === 'gst' && (
              <Button variant="primary" size="sm" onClick={handleDownloadGstr1Csv}>
                <Download className="w-3.5 h-3.5" />
                <span>{t('reports.gstDownloadCsv')}</span>
              </Button>
            )}
          </>
        }
      />

      {/* Report Selection Tabs */}
      <Tabs
        ariaLabel={t('reports.tabsLabel')}
        activeId={activeReport}
        onSelect={(id) => setActiveReport(id as 'partyPayments' | 'gst' | 'vendors' | 'profit')}
        tabs={[
          { id: 'partyPayments', label: t('reports.tabPartyPayments') },
          { id: 'gst', label: t('reports.tabGst') },
          { id: 'vendors', label: 'Vendor Report' },
          { id: 'profit', label: 'Net Income / Margin' },
        ]}
      />

      {/* Report 1: Party Payment Report — every active party's collections */}
      {activeReport === 'partyPayments' && (
        <>
          <RangeBar from={partyFrom} to={partyTo} setFrom={setPartyFrom} setTo={setPartyTo} {...rangeLabels} />

          <TableShell>
            <CardHeader>
              <span className="font-bold text-foreground uppercase tracking-wide text-xs">
                {t('reports.partyTitle', { count: partyRows.length })}
                {partyRanged && (
                  <span className="normal-case font-mono text-muted-foreground"> — {partyPeriodLabel}</span>
                )}
              </span>
              <div className="font-mono text-muted-foreground text-xs">
                {t('reports.partyOutstanding')}{' '}
                <span className={`font-bold ${partyRows.reduce((s, r) => s + r.balance, 0) > 0 ? 'text-amber-800 dark:text-amber-300' : 'text-emerald-800 dark:text-emerald-300'}`}>
                  {formatINR(roundCurrency(partyRows.reduce((s, r) => s + r.balance, 0)))}
                </span>
              </div>
            </CardHeader>

            <div className="overflow-x-auto">
              <Table className="text-left border-collapse">
              <caption className="sr-only">{t('reports.partyCaption')}</caption>
              <THead>
                <TR className="hover:bg-transparent">
                  <TH scope="col">{t('reports.thCustomer')}</TH>
                  <TH scope="col">{t('reports.thMobile')}</TH>
                  <TH scope="col" className="text-right">{t('reports.partyBills')}</TH>
                  <TH scope="col" className="text-right">{t('reports.thBilled')}</TH>
                  <TH scope="col" className="text-right">{t('reports.thCollected')}</TH>
                  <TH scope="col" className="text-right px-4">{t('reports.thNet')}</TH>
                </TR>
              </THead>
              <TBody>
                {partyRows.map((row) => (
                  <TR key={row.customerId}>
                    <TD className="font-semibold">
                      {row.customerName}
                      <span className="block text-[11px] text-muted-foreground font-mono">{row.customerNumber}</span>
                    </TD>
                    <TD className="font-mono text-[11px]">{row.mobile || '-'}</TD>
                    <TD className="text-right font-mono">{row.billCount}</TD>
                    <TD className="text-right font-mono">{formatINR(row.totalBilled)}</TD>
                    <TD className="text-right font-mono text-emerald-800 dark:text-emerald-300">
                      {formatINR(row.totalPaid)}
                    </TD>
                    <TD className="text-right font-mono font-bold text-sm">
                      <span className={row.balance > 0 ? 'text-amber-800 dark:text-amber-300' : 'text-emerald-800 dark:text-emerald-300'}>
                        {formatINR(row.balance)}
                      </span>
                    </TD>
                  </TR>
                ))}
              </TBody>
              </Table>
            </div>
          </TableShell>
        </>
      )}

      {/* Report 2: GST / GSTR-1 */}
      {activeReport === 'gst' && (
        <div className="space-y-6">
          <RangeBar from={gstFrom} to={gstTo} setFrom={setGstFrom} setTo={setGstTo} {...rangeLabels} />

          <div className="grid grid-cols-4 gap-4">
            <KpiCard label={t('reports.kpiTaxable')} value={formatINR(gstr1.totals.taxable)} />
            <KpiCard label={t('reports.kpiCgst')} value={formatINR(gstr1.totals.cgst)} />
            <KpiCard label={t('reports.kpiSgst')} value={formatINR(gstr1.totals.sgst)} />
            <KpiCard
              label={t('reports.kpiIgst')}
              value={formatINR(gstr1.totals.igst)}
              tone="info"
              valueClassName="text-sky-800 dark:text-sky-300"
            />
          </div>

          {gstDiscountTotal > 0 && (
            <div className="text-[11px] font-mono text-amber-800 dark:text-amber-300">
              Concession applied before GST in this range: {formatINR(gstDiscountTotal)}
              {' '}— the taxable and tax columns above are net of it.
            </div>
          )}

          {gstr1.discounts.length > 0 && (
            <TableShell>
              <div className="p-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Discount details (pre-GST — for your CA; not a GSTR-1 table)
              </div>
              <div className="overflow-x-auto">
                <Table className="text-left border-collapse">
                  <THead>
                    <TR className="hover:bg-transparent">
                      <TH scope="col">Invoice No.</TH>
                      <TH scope="col">Date</TH>
                      <TH scope="col">Party</TH>
                      <TH scope="col" className="text-right">Original Taxable</TH>
                      <TH scope="col" className="text-right">Discount %</TH>
                      <TH scope="col" className="text-right">Discount Amount</TH>
                      <TH scope="col" className="text-right">Taxable After</TH>
                      <TH scope="col" className="text-right">GST After</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {gstr1.discounts.map((d, index) => (
                      <TR key={`${d.invoiceNumber}-${index}`}>
                        <TD className="font-mono font-semibold">{d.invoiceNumber}</TD>
                        <TD className="font-mono text-[11px] text-muted-foreground">{d.invoiceDate}</TD>
                        <TD>
                          {d.customerName}
                          {d.gstin && <span className="block text-[10px] font-mono text-muted-foreground">GSTIN: {d.gstin}</span>}
                        </TD>
                        <TD className="text-right font-mono">{formatINR(d.originalTaxable)}</TD>
                        <TD className="text-right font-mono">{d.percent}%</TD>
                        <TD className="text-right font-mono text-amber-800 dark:text-amber-300">− {formatINR(d.discountAmount)}</TD>
                        <TD className="text-right font-mono">{formatINR(d.taxableAfter)}</TD>
                        <TD className="text-right font-mono">{formatINR(d.taxAfter)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </div>
            </TableShell>
          )}

          {/* B2B — Table 4: one row per invoice and rate. Every column the
              CSV carries, so the client reads the return without opening it. */}
          <TableShell>
            <CardHeader>
              <span className="font-bold text-foreground uppercase tracking-wide text-xs">
                {t('reports.gstB2bTitle')}
                {gstRanged && (
                  <span className="normal-case font-mono text-muted-foreground"> — {gstPeriodLabel}</span>
                )}
              </span>
            </CardHeader>
            <div className="overflow-x-auto">
              <Table className="text-left border-collapse">
                <caption className="sr-only">{t('reports.gstB2bTitle')}</caption>
                <THead>
                  <TR className="hover:bg-transparent">
                    <TH scope="col">{t('reports.gstThGstin')}</TH>
                    <TH scope="col">{t('reports.gstThReceiver')}</TH>
                    <TH scope="col">{t('reports.gstThInvNo')}</TH>
                    <TH scope="col">{t('reports.gstThInvDate')}</TH>
                    <TH scope="col" className="text-right">{t('reports.gstThInvValue')}</TH>
                    <TH scope="col">{t('reports.gstThPos')}</TH>
                    <TH scope="col">{t('reports.gstThRevCharge')}</TH>
                    <TH scope="col">{t('reports.gstThInvType')}</TH>
                    <TH scope="col">{t('reports.gstThHsn')}</TH>
                    <TH scope="col" className="text-right">{t('reports.gstThRate')}</TH>
                    <TH scope="col" className="text-right">{t('reports.gstThTaxable')}</TH>
                    <TH scope="col" className="text-right">{t('reports.gstThCess')}</TH>
                    <TH scope="col" className="text-right">{t('reports.thCgst')}</TH>
                    <TH scope="col" className="text-right">{t('reports.thSgst')}</TH>
                    <TH scope="col" className="text-right">{t('reports.thIgst')}</TH>
                  </TR>
                </THead>
                <TBody>
                  {gstr1.b2b.length === 0 ? (
                    <TR>
                      <TD colSpan={15} className="text-center text-muted-foreground">{t('reports.gstNoRows')}</TD>
                    </TR>
                  ) : (
                    <>
                      {gstr1.b2b.map((r, i) => (
                        <TR key={`${r.invoiceNumber}-${r.rate}-${i}`}>
                          <TD className="font-mono text-[11px]">{r.gstin}</TD>
                          <TD className="font-semibold">{r.receiverName}</TD>
                          <TD className="font-mono text-[11px]">{r.invoiceNumber}</TD>
                          <TD className="font-mono text-[11px]">{r.invoiceDate}</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.invoiceValue)}</TD>
                          <TD>{r.placeOfSupply}</TD>
                          {/* 'N' / 'Regular' are the portal's own values — the CSV
                              writes them literally, so the UI shows them as-is. */}
                          <TD className="text-center">N</TD>
                          <TD>Regular</TD>
                          <TD className="font-mono text-[11px]">{r.hsn || '—'}</TD>
                          <TD className="text-right font-mono text-[11px]">{r.rate}%</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.taxableValue)}</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.cess)}</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.cgst)}</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.sgst)}</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.igst)}</TD>
                        </TR>
                      ))}
                      <TR className="font-bold bg-muted/50">
                        <TD colSpan={10} className="text-right">{t('reports.gstTotal')}</TD>
                        <TD className="text-right font-mono text-[11px]">{formatINR(b2bSums.taxableValue)}</TD>
                        <TD className="text-right font-mono text-[11px]">{formatINR(b2bSums.cess)}</TD>
                        <TD className="text-right font-mono text-[11px]">{formatINR(b2bSums.cgst)}</TD>
                        <TD className="text-right font-mono text-[11px]">{formatINR(b2bSums.sgst)}</TD>
                        <TD className="text-right font-mono text-[11px]">{formatINR(b2bSums.igst)}</TD>
                      </TR>
                    </>
                  )}
                </TBody>
              </Table>
            </div>
          </TableShell>

          {/* B2C — Table 7: rate-wise summary per place of supply for the
              unregistered parties (the portal takes no invoice detail there). */}
          <TableShell>
            <CardHeader>
              <span className="font-bold text-foreground uppercase tracking-wide text-xs">
                {t('reports.gstB2cTitle')}
                {gstRanged && (
                  <span className="normal-case font-mono text-muted-foreground"> — {gstPeriodLabel}</span>
                )}
              </span>
            </CardHeader>
            <div className="overflow-x-auto">
              <Table className="text-left border-collapse">
                <caption className="sr-only">{t('reports.gstB2cTitle')}</caption>
                <THead>
                  <TR className="hover:bg-transparent">
                    <TH scope="col">{t('reports.gstThPos')}</TH>
                    <TH scope="col" className="text-right">{t('reports.gstThRate')}</TH>
                    <TH scope="col" className="text-right">{t('reports.gstThTaxable')}</TH>
                    <TH scope="col" className="text-right">{t('reports.gstThCess')}</TH>
                    <TH scope="col" className="text-right">{t('reports.thCgst')}</TH>
                    <TH scope="col" className="text-right">{t('reports.thSgst')}</TH>
                    <TH scope="col" className="text-right">{t('reports.thIgst')}</TH>
                  </TR>
                </THead>
                <TBody>
                  {gstr1.b2c.length === 0 ? (
                    <TR>
                      <TD colSpan={7} className="text-center text-muted-foreground">{t('reports.gstNoRows')}</TD>
                    </TR>
                  ) : (
                    <>
                      {gstr1.b2c.map((r, i) => (
                        <TR key={`${r.placeOfSupply}-${r.rate}-${i}`}>
                          <TD>{r.placeOfSupply}</TD>
                          <TD className="text-right font-mono text-[11px]">{r.rate}%</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.taxableValue)}</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.cess)}</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.cgst)}</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.sgst)}</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.igst)}</TD>
                        </TR>
                      ))}
                      <TR className="font-bold bg-muted/50">
                        <TD colSpan={2} className="text-right">{t('reports.gstTotal')}</TD>
                        <TD className="text-right font-mono text-[11px]">{formatINR(b2cSums.taxableValue)}</TD>
                        <TD className="text-right font-mono text-[11px]">{formatINR(b2cSums.cess)}</TD>
                        <TD className="text-right font-mono text-[11px]">{formatINR(b2cSums.cgst)}</TD>
                        <TD className="text-right font-mono text-[11px]">{formatINR(b2cSums.sgst)}</TD>
                        <TD className="text-right font-mono text-[11px]">{formatINR(b2cSums.igst)}</TD>
                      </TR>
                    </>
                  )}
                </TBody>
              </Table>
            </div>
          </TableShell>

          {/* HSN — Table 12: HSN × rate × unit totals, the block the portal
              asks for separately. The CSV carries the same rows. */}
          <TableShell>
            <CardHeader>
              <span className="font-bold text-foreground uppercase tracking-wide text-xs">
                {t('reports.gstHsnTitle')}
                {gstRanged && (
                  <span className="normal-case font-mono text-muted-foreground"> — {gstPeriodLabel}</span>
                )}
              </span>
            </CardHeader>
            <div className="overflow-x-auto">
              <Table className="text-left border-collapse">
                <caption className="sr-only">{t('reports.gstHsnTitle')}</caption>
                <THead>
                  <TR className="hover:bg-transparent">
                    <TH scope="col">{t('reports.gstThHsn')}</TH>
                    <TH scope="col">{t('reports.gstThDesc')}</TH>
                    <TH scope="col">{t('reports.gstThUqc')}</TH>
                    <TH scope="col" className="text-right">{t('reports.gstThQty')}</TH>
                    <TH scope="col" className="text-right">{t('reports.gstThRate')}</TH>
                    <TH scope="col" className="text-right">{t('reports.gstThTaxable')}</TH>
                    <TH scope="col" className="text-right">{t('reports.thIgst')}</TH>
                    <TH scope="col" className="text-right">{t('reports.thCgst')}</TH>
                    <TH scope="col" className="text-right">{t('reports.thSgst')}</TH>
                    <TH scope="col" className="text-right">{t('reports.gstThCess')}</TH>
                  </TR>
                </THead>
                <TBody>
                  {gstr1.hsn.length === 0 ? (
                    <TR>
                      <TD colSpan={10} className="text-center text-muted-foreground">{t('reports.gstNoRows')}</TD>
                    </TR>
                  ) : (
                    <>
                      {gstr1.hsn.map((r, i) => (
                        <TR key={`${r.hsn}-${r.rate}-${r.uqc}-${i}`}>
                          <TD className="font-mono text-[11px]">{r.hsn || '—'}</TD>
                          <TD className="text-[11px]">{r.description || '—'}</TD>
                          <TD className="font-mono text-[11px]">{r.uqc}</TD>
                          <TD className="text-right font-mono text-[11px]">{r.quantity}</TD>
                          <TD className="text-right font-mono text-[11px]">{r.rate}%</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.taxableValue)}</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.igst)}</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.cgst)}</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.sgst)}</TD>
                          <TD className="text-right font-mono text-[11px]">{formatINR(r.cess)}</TD>
                        </TR>
                      ))}
                      <TR className="font-bold bg-muted/50">
                        <TD colSpan={3} className="text-right">{t('reports.gstTotal')}</TD>
                        <TD className="text-right font-mono text-[11px]">{hsnQtyTotal}</TD>
                        <TD />
                        <TD className="text-right font-mono text-[11px]">{formatINR(hsnSums.taxableValue)}</TD>
                        <TD className="text-right font-mono text-[11px]">{formatINR(hsnSums.igst)}</TD>
                        <TD className="text-right font-mono text-[11px]">{formatINR(hsnSums.cgst)}</TD>
                        <TD className="text-right font-mono text-[11px]">{formatINR(hsnSums.sgst)}</TD>
                        <TD className="text-right font-mono text-[11px]">{formatINR(hsnSums.cess)}</TD>
                      </TR>
                    </>
                  )}
                </TBody>
              </Table>
            </div>
          </TableShell>

          <Well className="text-xs space-y-2">
            <div className="font-bold text-foreground">{t('reports.taxLiability', { amount: formatINR(totalTaxCollected) })}</div>
            <div className="text-muted-foreground leading-relaxed">
              {t('reports.gstCounts', { b2b: gstr1.b2b.length, b2c: gstr1.b2c.length, count: gstr1.totals.invoiceCount })}
            </div>
            {cashMemos.length > 0 && (
              <div className="text-muted-foreground leading-relaxed">
                {t('reports.gstCashNote', { count: cashMemos.length, total: formatINR(cashMemoTotal) })}
              </div>
            )}
            <div className="text-muted-foreground leading-relaxed">
              {t('reports.taxNote', { rate: businessSettings.default_gst_rate, half: businessSettings.default_gst_rate / 2 })}
            </div>
          </Well>
        </div>
      )}

      {/* Vendor Report — cumulative purchases, payments and dues */}
      {activeReport === 'vendors' && (
        <div className="space-y-4">
          <RangeBar from={vendorFrom} to={vendorTo} setFrom={setVendorFrom} setTo={setVendorTo} {...rangeLabels} />
          <div className="flex justify-end">
            <Button variant="secondary" size="sm" onClick={() => {
              const lines = [
                'Vendor Number,Vendor Name,Purchases,Paid,Outstanding',
                ...vendorRows.map((r) => [
                  r.vendorNumber, `"${r.vendorName.replace(/"/g, '""')}"`,
                  r.purchases.toFixed(2), r.paid.toFixed(2), r.outstanding.toFixed(2)
                ].join(','))
              ];
              const blob = new Blob([lines.join('\r\n')], { type: 'text/csv' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `Vendor-Report-${vendorTo || 'all-time'}.csv`;
              a.click();
              URL.revokeObjectURL(url);
            }}>
              <Download className="w-3.5 h-3.5" /> Download Vendor Report CSV
            </Button>
          </div>
          <TableShell>
            <Table className="text-left border-collapse">
              <THead>
                <TR className="hover:bg-transparent">
                  <TH>Vendor</TH><TH className="text-right">Purchases</TH>
                  <TH className="text-right">Paid</TH><TH className="text-right">Outstanding</TH>
                </TR>
              </THead>
              <TBody>
                {vendorRows.length === 0 ? (
                  <tr><TD colSpan={4} className="py-8 text-center text-muted-foreground">No vendor activity for this range.</TD></tr>
                ) : vendorRows.map((row) => (
                  <TR key={row.vendorId}>
                    <TD>
                      <div className="font-semibold">{row.vendorName}</div>
                      <div className="text-[10px] font-mono text-muted-foreground">{row.vendorNumber}</div>
                    </TD>
                    <TD className="text-right font-mono">{formatINR(row.purchases)}</TD>
                    <TD className="text-right font-mono text-emerald-800 dark:text-emerald-300">{formatINR(row.paid)}</TD>
                    <TD className="text-right font-mono font-bold text-amber-800 dark:text-amber-300">{formatINR(row.outstanding)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableShell>
          <div className="text-[11px] font-mono text-muted-foreground">
            Amounts are cumulative as of {dmy(vendorTo) || 'today'}. Purchase challans count by challan date; payments by payment date.
          </div>
        </div>
      )}

      {/* Profitability — cash and accrual views with margin detail */}
      {activeReport === 'profit' && (
        <div className="space-y-4">
          <RangeBar from={profitFrom} to={profitTo} setFrom={setProfitFrom} setTo={setProfitTo} {...rangeLabels} />
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <KpiCard label="Cash income" value={formatINR(profitability.cash.income)} tone="success" />
            <KpiCard label="Cash expense" value={formatINR(profitability.cash.expense)} tone="warning" />
            <KpiCard label="Net cash income" value={formatINR(profitability.cash.net)} tone="primary" />
            <KpiCard label="Accrual gross margin" value={formatINR(profitability.accrual.grossMargin)} tone="info" />
          </div>
          <div className="text-[11px] font-mono text-muted-foreground">
            Accrual sales {formatINR(profitability.accrual.sales)} · purchase cost {formatINR(profitability.accrual.cogs)} · GST {formatINR(profitability.accrual.gst)}.
            Cash view is customer money collected minus vendor money paid.
          </div>
          <TableShell>
            <div className="p-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Margin by product</div>
            <Table className="text-left border-collapse">
              <THead>
                <TR className="hover:bg-transparent">
                  <TH>Product</TH><TH className="text-right">Qty</TH><TH className="text-right">Revenue</TH>
                  <TH className="text-right">Cost</TH><TH className="text-right">Margin</TH>
                </TR>
              </THead>
              <TBody>
                {profitability.byProduct.length === 0 ? (
                  <tr><TD colSpan={5} className="py-6 text-center text-muted-foreground">No billed products in this range.</TD></tr>
                ) : profitability.byProduct.map((row) => (
                  <TR key={row.productId}>
                    <TD>{row.productName}</TD>
                    <TD className="text-right font-mono">{row.quantity}</TD>
                    <TD className="text-right font-mono">{formatINR(row.revenue)}</TD>
                    <TD className="text-right font-mono">{formatINR(row.cost)}</TD>
                    <TD className="text-right font-mono font-bold">{formatINR(row.margin)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableShell>
          <TableShell>
            <div className="p-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Contribution by customer</div>
            <Table className="text-left border-collapse">
              <THead>
                <TR className="hover:bg-transparent">
                  <TH>Party</TH><TH className="text-right">Billed</TH><TH className="text-right">Cost</TH>
                  <TH className="text-right">Margin</TH><TH className="text-right">Collected</TH>
                </TR>
              </THead>
              <TBody>
                {profitability.byCustomer.length === 0 ? (
                  <tr><TD colSpan={5} className="py-6 text-center text-muted-foreground">No customer sales in this range.</TD></tr>
                ) : profitability.byCustomer.map((row) => (
                  <TR key={row.customerId}>
                    <TD>{row.customerName}</TD>
                    <TD className="text-right font-mono">{formatINR(row.revenue)}</TD>
                    <TD className="text-right font-mono">{formatINR(row.cost)}</TD>
                    <TD className="text-right font-mono font-bold">{formatINR(row.margin)}</TD>
                    <TD className="text-right font-mono">{formatINR(row.collected)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableShell>
        </div>
      )}
    </div>
  );
};
