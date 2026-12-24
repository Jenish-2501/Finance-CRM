# Maruti Infotech — Module Map (Phase 1 Audit)

Date: 2026-10-09. No code changes in Phase 1 — this document is the audit output.
Stack: Electron 44 + React 19 + Vite 8 + Tailwind 4 + Zustand + better-sqlite3 + drizzle-orm.
Scope: `src/` (52 files) + `electron/` (46 files). Build artifacts (`dist/`, `dist-electron/`, `release/`)
and `node_modules/` excluded. App is single-owner (RBAC removed); all money is float64 `REAL`, rounded
to 2 decimals by one shared function. There is NO integer-minor-units representation anywhere.

Conventions below: **CRITICAL** = contains financial calculations (wrong number = critical bug).
Public functions list the testable surface (inputs → outputs).

---

## Modules (20)

### M01 money-utils — CRITICAL
Files: `src/utils/calculations.ts` (roundCurrency, formatINR, numberToWordsINR)
Public functions:
- `roundCurrency(amount: number) → number` — `Math.round((amount + EPSILON) * 100) / 100`
- `formatINR(amount, showSymbol?) → string` — Indian grouping (3-then-2), NaN guard
- `numberToWordsINR(amount) → string` — floors to integer, Crore/Lakh/Thousand
Dependencies: none (leaf). Depended on by: M02, M03, M04, M05, M06, M07, M08, M18.

### M02 tax-gst — CRITICAL
Files: `src/utils/calculations.ts` (calculateTax, TaxBreakdown), `electron/services/businessService.ts`
(GST_SLABS, settings/UOM validation), `src/views/SettingsView.tsx` (GST_SLABS duplicate + form validation)
Public functions:
- `calculateTax(taxable, rate, bizState, custState) → TaxBreakdown` — intra-state splits rate/2 into
  CGST+SGST (each half rounded separately), else full rate as IGST; rate≤0 or taxable≤0 → zero tax
- businessService: `getBusinessSettings / updateBusinessSettings / listUoms / createUom / setUomActive`
  (envelope `{ok, error}` results; GSTIN/PAN/state-code regexes, slab allow-list)
Inputs/outputs: (taxable ₹, slab %, 2-char state codes) → (cgst, sgst, igst, totalTax, isInterState).
Business profile extras: `order_number` (v21, migration 0021) — an optional SECOND phone printed
beside/below `Ph.No` on every document: challan header row `Ph.No : x | Order No. : y` (fit-to-width
shrink), invoice/ledger/movement-ledger meta line `Order No: y`; new invoices snapshot it into
`business_snapshot.order_number` and old snapshots fall back to live settings
(`businessOrderNumber` on `InvoicePdfInput`).
`gst_price_mode` (v22, migration 0022) — `'inclusive' | 'exclusive'`, DB default `'inclusive'`:
how the prices entered for products/customers relate to the GST rate. Inclusive (default) = the
entered price IS the final customer-facing amount and the taxable value is extracted from it
(price ÷ (1 + rate/100)); exclusive = GST added on top. Writable via `updateBusinessSettings`
(unknown values → `INVALID_GST_PRICE_MODE`); new invoices snapshot it into
`business_snapshot.gst_price_mode`. Tests in `tests/tax-mode/`.
`default_hsn_code` (v24, migration 0024) — the business-level HSN tariff code, set once in
Settings → Business; new products prefill it (still editable per product, M10) and billing
freezes it into `invoice_items.hsn_snapshot`.
Dependencies: M01. Depended on by: M03, M07, M11.

### M03 invoice-calc — CRITICAL
Files: `src/utils/calculations.ts` (calculateLineItemFinancials, calculateInvoiceTotals),
`src/utils/periodNetting.ts` (previewPeriodNetting — pure netting engine),
`src/utils/invoiceLedger.ts` (buildInvoiceLedgerModel — pure per-invoice ledger model),
`src/utils/invoiceDocs.ts` (buildInvoiceModeDoc + invoiceDocFilename — ONE doc builder shared by
preview modal and table actions),
`src/store/accountingStore.ts` (createInvoice, createInvoiceFromPeriod, previewPeriodNetting,
finalizeInvoice, cancelInvoice),
`src/views/BillingView.tsx`, `src/views/InvoicesView.tsx`, `src/components/invoice/InvoicePrintView.tsx`
Public functions:
- `calculateLineItemFinancials(qty, price, discount, rate, extra, bizState, custState, priceMode?)` —
  per-line rounding. `priceMode` (v22) defaults to `'exclusive'` for legacy callers; `'inclusive'`
  (the shipped business default) treats the price as the FINAL customer-facing amount: the discount
  comes off the gross first, the taxable value is back-computed (gross ÷ (1 + rate/100)), tax flows
  through the same `calculateTax`, and the line total stays the gross (+ extras) — the customer pays
  exactly the entered price (±1 paisa of component rounding is inherent). The invoice grand total is
  the component sum (`calculateInvoiceTotals`), so a multi-line inclusive bill can land a paisa off
  the Σ of entered prices.
- `calculateInvoiceTotals(items, otherCharges?) → InvoiceTotals` — running-round accumulation
- `previewPeriodNetting(input) → PeriodNetting` — per-product delivered/returned/brought-forward/net
  over a from/to window; billing unit = KG (piece-mapped), BOX/PCS anchor (box products, unit of the
  first delivery challan), else primary; `billQty = max(0, net)`; BOX-billed lines also carry
  `boxPcs {pcsPerBox, boxUnitCode, pcsUnitCode}` so screens split 50.15 BOX into "50 BOX" + "3 PCS"
  for display (`boxPcsQuantityLines`) without touching the quantity or money math
- store: create (snapshot customer/business/bank JSON + per-FY plain invoice_number + allocations),
  finalize DRAFT→FINALIZED, cancel (reverses ACTIVE payments in the same action, so a paid bill can be
  voided and later deleted without leaving a phantom credit on the customer)
- `createInvoiceFromPeriod({customerId, periodStart, periodEnd, ...})` — nets the window's challans
  (plus unattached pre-period leftovers as brought-forward), refuses when nothing is billable or a
  price is missing, and links BOTH delivery and return movements via `invoice_allocations` (positive
  magnitudes; the movement type carries the sign semantics) so the per-invoice ledger is reproducible.
Cash memos (v23, migration 0023 — the client's cash-sale rule): `createInvoice({documentType:
'CASH_MEMO'})` bills a CASH sale — zero GST (items at rate 0) — numbered `CM-<n>` from its OWN
per-FY counter row in `invoice_series` (fy key `CM-<fy>`, `ensureCashMemoSeries`, restarts at 1
each April just like the GST series), so a cash sale NEVER consumes a tax invoice number and the
GST series stays gapless. Lifecycle is IDENTICAL to a GST invoice: created in the caller's chosen
status (FINALIZED or DRAFT — never forced), the payment is collected afterwards from the Payments
tab (in cash), so an unsettled memo shows a real outstanding. Excluded from GSTR-1
(`buildGstr1Model` filters `document_type !== 'CASH_MEMO'`; the CSV prints an informational
"CASH MEMOS - NOT PART OF GSTR-1" footer when any exist), included in the party report as
billed + paid (balance-neutral once collected), printed as CASH MEMO with NO GST and NO bank
details anywhere: no business/customer GSTIN or PAN, no Place of Supply, no GST% column, no tax
rows ("Taxable Amount:" relabelled "Subtotal:", "Invoice No:" → "Memo No:", footer stamp
"Maruti Infotech - Cash Memo"), no bank-remittance block (`CashMemo-<n>.pdf`). Its challan
ledger rides with the same rule (business GSTIN/PAN header dropped, customer GSTIN dropped
from the meta line, "Taxable Value" → "Amount", "Taxable Amount:" → "Subtotal:", footer
"Maruti Infotech - Cash Memo Ledger" / combined "+ Cash Memo"; a GST invoice's ledger KEEPS
its GSTIN lines). BillingView
"Cash Sale" toggle switches mode + shows the next CM number; SettingsView hides CM counters from
the GST series list. Locked by `tests/cash-memo/cashMemo.test.tsx`.
Challan-based net billing (the client model): returns are recorded in QUANTITY only (no rate, no
rupee credit); the invoice bills the NET of delivery − return challans (500 out − 200 back → 300
billed). One challan shapes ONE invoice (attached movements are excluded from later netting and
reported in `excluded`); returns beyond the available deliveries stay UNATTACHED and carry forward
implicitly (negative brought-forward nets against a later period's deliveries — the arithmetic
closes across periods). Zero-net products stay off the invoice. The Billing view is a period wizard:
customer + from/to + invoice date + finalize toggle (the chosen from/to range is saved in
`localStorage` under `acculedger-billing-period` and restored on every return to the wizard), live
challan table and per-product net summary
whose quantity cells split mixed box quantities for display ("50 BOX" on one line, "3 PCS" on the next
— `boxPcsQuantityLines`) while storing/billing 50.15 BOX at the BOX rate.
The Invoices table's action menu offers View / Download Ledger·Invoice·Both / Print Ledger·Invoice·Both
/ Collect; "Both" is ONE merged PDF (ledger pages first, invoice appended via `reuseDoc`). Every row
carries an expand chevron (v21): the expanded band lists the invoice's FULL challan trail — the same
`buildInvoiceLedgerModel` rows the ledger PDF prints, grouped per challan (merged Date / Challan /
Type cells via rowSpan), returns signed `−` with their KG weight, plus a per-product
Delivered/Returned/Net strip tying the trail to the billed quantity. Tests in
`tests/invoices-expand/`.
Numbering (v7): `invoice_series` counters (UNIQUE fy), `invoices.fy` anchors every number, plain
sequences restart at `invoice_start_number` (default 1, no prefix/padding); `createInvoice` accepts
backdated `invoiceDate` (past only) and files by that date's FY with collision skip; Billing has a
date picker + double-submit guard; Header shows live FY. Identity backstop (v8, owner-approved
fail-fast): `UNIQUE(fy, invoice_number)` — same number across FYs legal, twice in one FY rejected
at SQLite. Tests in `tests/fiscal-year/`, `tests/period-netting/`, `tests/invoice-ledger/`.
Dependencies: M01, M02, M09 (customer), M10 (product/price), M06 (allocations ↔ dispatch movements).
Depended on by: M04, M05, M07, M08.

### M04 ledger — CRITICAL
Files: `src/store/accountingStore.ts` (getCustomerLedger, getInvoiceOutstanding, getCustomerOutstanding),
`src/utils/calculations.ts` (calculateInvoiceOutstanding); `getCustomerLedger` also powers the
per-customer statement tab inside the Customers drawer (the standalone CustomerLedgerView was removed
— its job is absorbed by the per-invoice challan ledger, M03/M08)
Public functions:
- `calculateInvoiceOutstanding(grandTotal, status, payments)` — CANCELLED → 0/0; only ACTIVE payments count;
  outstanding clamped ≥ 0
- `getCustomerLedger(customerId) → LedgerEntry[]` — FINALIZED invoices = DEBIT, ACTIVE payments = CREDIT,
  date-sorted (INVOICE before PAYMENT on ties), running balance
- `getCustomerOutstanding` — sums FINALIZED invoice outstandings
Note: single-entry running-balance ledger (no double-entry chart of accounts; trial-balance/P&L/balance-sheet
do not exist — the task brief's double-entry scenarios are NOT APPLICABLE, flagged as gap G1).
Dependencies: M01, M03. Depended on by: M07.

### M05 payments — CRITICAL
Files: `src/store/accountingStore.ts` (createInvoicePayment, createBulkInvoicePayment,
cancelInvoicePayment), `src/views/PaymentsView.tsx`
Public functions:
- create: amount>0, invoice must be FINALIZED, amount ≤ outstanding (overpayment rejected), ACTIVE status
- bulk create: ONE receipt amount across SEVERAL of the same customer's FINALIZED unsettled bills —
  `allocateBulkAmount` (pure helper, `src/utils/calculations.ts`) spreads it oldest-first (date, then
  numeric number): earliest selected bills close fully, the last bill the money reaches takes the
  remainder (possibly partial); every touched invoice gets its OWN InvoicePayment row sharing one
  reference_number (per-invoice books — outstanding, challan-ledger summary, reports — stay untouched
  while the money arrived as a single milestone); rejects amount > selection total and stale
  selections (foreign customer / non-FINALIZED / already-settled bill) writing nothing.
  UI (v21): bulk is the ONLY payment path — the single-invoice "Record Payment" modal is removed;
  the Payments header's primary "Bulk Collect" button opens the bulk modal, and the Invoices →
  Collect shortcut mounts this view with `initialInvoiceId`, which opens the same modal with that
  bill's customer preselected, the bill pre-ticked and the amount = its outstanding. `createInvoicePayment`
  (single-invoice store action, with return-credit consumption) stays for legacy data and tests —
  no UI reaches it since v21, so return credit has no spending path in the UI (returns have been
  quantity-only since period billing anyway). Tests in `tests/payments-bulk/`.
- cancel: ACTIVE→CANCELLED with reason appended to notes (no hard delete). `cancelInvoice` calls this for
  every ACTIVE payment on the voided bill, so the customer balance/ledger/reports drop the receipts with it.
Methods: CASH/BANK_TRANSFER/UPI/CHEQUE/OTHER. No refunds/credit-notes/advance payments (gap G2).
Dependencies: M01, M03, M04. Depended on by: M07.

### M06 inventory — CRITICAL
Files: `src/utils/calculations.ts` (convertQuantity), `src/store/accountingStore.ts`
(createStockReceipt, dispatchBatchInventoryToCustomer, returnBatchFromCustomer, createCustomerReturn [legacy
wrapper], createInventoryAdjustment, getCurrentCompanyStock, getCustomerProductInventory,
getCustomerInventorySummary, getBillableMovementsForCustomer, getCustomerReturnCredit,
getCustomerDeliveredRates, applyReturnCreditToInvoice), `src/views/CompanyInventoryView.tsx`,
`src/views/CustomerInventoryView.tsx`, `src/components/challan/DeliveryChallanPrintView.tsx`
Public functions: dual-ledger stock (company `inventory_movements` + consignment
`customer_inventory_movements`, Rule 55 challan fields); dispatch validates company stock AGGREGATED
per product across the batch's lines (box challans legitimately carry the same product twice — one
BOX line + one loose PCS line — so per-line checks would jointly overdraw); return validates
customer holding (billed or unbilled stock alike — v20 allows billed returns; the only cap is
delivered − returned, aggregate across duplicate lines); explicit `invoice_allocations` link movement↔invoice
(no `is_billed` flags). Challan form line uniqueness is per product+UNIT for box-packed products
(same product may appear as BOX and as loose PCS, never twice in the same unit; unit toggles of a
claimed unit are disabled with `unitTakenOther`); availability/held previews subtract sibling
same-product lines (`CustomerInventoryView`). Challan creation form: the header has a required
Challan Date (today in Kolkata by default, no future dates) passed as `movementDate` to
`dispatchBatchInventoryToCustomer`, so the document, both stock ledgers and the printable challan
share it; every new line starts with NO product and NO quantity — the admin chooses both, and
submit refuses any line missing either. Tests in `tests/customer-inventory/challanCreateForm.test.tsx`.
Dispatch documents (v9): one shared plain sequence for challans + returns — number lives ONCE in
`dispatch_documents` (UNIQUE per customer + type), movements carry `document_id`, creation is
header-atomic with counter advance and per-customer+type duplicate rejection; challan print groups
by document with legacy fallback. A row-level UNIQUE was proven unworkable (multi-row challans
legitimately share numbers); grouping key == unique key makes the backfill inherently safe.
Logistics capture removed (v15): vehicle/transporter/e-way/purpose/site-notes columns dropped
from movements (other tables' notes untouched); dispatch/return forms, challan screen + PDF show
place of supply only. Tests in `tests/dispatch-documents/`.
Return rate + credit (v20 → period billing): `customer_inventory_movements.rate` /
`credit_applied_amount` remain for LEGACY data only — returns recorded since challan-based net
billing are QUANTITY-ONLY (`rate: null`, no rupee credit earned; the return form has no rate
fields). `getCustomerReturnCredit` counts only legacy RETURN rows with `rate > 0`; credit is spent
AT PAYMENT TIME: `createInvoicePayment` takes an optional `returnCredit` — the Payments/Collect
modal auto-uses min(credit, outstanding), cash covers the remainder, validation caps cash + credit
at outstanding, the credit portion is recorded as its own OTHER / RETURN-CREDIT payment row and
consumed oldest-first with partial consumption (shared policy with the standalone
`applyReturnCreditToInvoice` store action, kept for tests). The old row-level Apply Credit button on
Invoices was removed (single path through the payment modal); the standalone Customer Credit view
was removed with it.
No FIFO/average valuation — quantities only, no cost tracking (gap G3).
Dependencies: M01, M09, M10. Depended on by: M03, M07.

### M07 reports — CRITICAL
Files: `src/views/ReportsView.tsx` (TWO tabs only, per user call: Party Payments + GST; the party sheet
uses `buildPartyPaymentReportPdf`),
`src/views/DashboardView.tsx` (KPI aggregation) — the standalone CustomerLedgerView and
CustomerCreditView were removed (per-invoice challan ledger + Payments apply-credit absorb their jobs)
Behavior: re-aggregates from store in the view. The sales register, receivables summary (+ CSV), inventory
valuation, consignments and the movement-ledger tab were REMOVED at user request — risk R6 (same metric
computed in 3 places) dies with the sales/outstanding duplicates; `buildMovementLedgerPdf` stays in
pdfDocuments.ts but is currently unused. No P&L / balance-sheet / cash-flow / aging / trial-balance (gap G1).
Party Payments tab: `src/utils/partyPayments.ts` (`buildPartyPaymentRows`) is the SINGLE source for the
screen table and the one-PDF party payment report — FINALIZED bills only, inactive customers excluded,
ONLY parties with money still to collect are listed, sorted by party code ascending (then name). From/To uses a dd-mm-yyyy
field with a calendar picker and defaults to the current month. The figures are CUMULATIVE as of the
To date (all-time when no To): bills by `invoice_date` up to that date, ACTIVE payments by
`payment_date` up to that date, clamped per bill so an overpaid bill cannot cancel another's balance;
`Total Billed` is every bill up to that date, `Total Collected` every receipt, `Balance` the amount
still owed. The From date is informational and does not change these cumulative totals.
PDF (`buildPartyPaymentReportPdf` in pdfDocuments.ts) = every active party in ONE A4 sheet: #, Party Name,
Mobile, Bills, Total Billed, Total Paid, Balance + TOTAL foot row + `Period:` meta line when ranged;
filename `Party-Payment-Report-<from>-to-<to>.pdf` ranged, `Party-Payment-Report-YYYY-MM-DD.pdf` all-time.
GST tab: From/To range filters FINALIZED invoices by `invoice_date` (cash memos excluded from every
GSTR-1 number; shown as a separate info count when present), then `src/utils/gstr1.ts`
(`buildGstr1Model`) lays out GSTR-1 portal-entry rows: B2B (registered snapshot GSTIN) = ONE row per invoice
PER RATE PER HSN in the portal's Table-4 column order (GSTIN, Receiver Name, Invoice Number/Date dd-mm-yyyy/Value,
Place of Supply '24-Gujarat', Reverse Charge 'N', Invoice Type 'Regular', HSN, Rate, Taxable Value, Cess +
trailing Cgst/Sgst/Igst cross-check columns); B2C (blank GSTIN) = rate-wise summary per place of supply
(Table 7); plus an HSN-wise summary (Table 12) = HSN × rate × UQC with quantity, taxable value and tax,
covering B2B and B2C invoices alike. `buildGstr1Csv` emits every field quoted, CRLF-joined,
`GSTR1-Entry-<from>-to-<to>.csv` (`-All-Time` when empty), the HSN column inside the B2B block and the
Table-12 block after B2C; a separate informational DISCOUNT DETAILS block (invoice, party, original
taxable, discount %/amount, taxable after, GST after) is appended for the CA when pre-GST concessions
exist — it is not a portal table. GST KPI cards + tax-liability note come from the same model's
invoice-level totals; flagged rows and the CSV are scaled by the invoice's discount factor.
In-app detail tables (ReportsView GST tab, below the KPIs): the SAME model renders as three TableShells —
B2B Table-4 grid (all CSV columns incl. HSN and static 'N'/'Regular' portal values, totals row, `gstNoRows`
empty state), B2C Table-7 summary (POS/Rate/Taxable/Cess/Cgst/Sgst/Igst + totals) and the HSN Table-12
summary (HSN/Description/UQC/Qty/Rate/Taxable/Igst/Cgst/Sgst/Cess + totals) — so the client
reads the return without opening the CSV; ranged suffix on all card headers.
Locked by `tests/party-report/partyPaymentReport.test.ts` (model + pure edges + ranged semantics + PDF runs)
and `tests/gstr1/gstr1Export.test.ts` (per-rate+HSN split, B2C collapse, HSN summary across B2B/B2C, range
filter, CSV column order); the in-app tables are locked by `tests/reports/gstr1View.test.tsx` (jsdom:
Table 4/7/12 render with the CSV's fields, cash memo + draft rows excluded, info note counts the memo).
Dependencies: M01–M06, M16 (file export). Depended on by: M08 (shared totals).

### M08 pdf-export — CRITICAL (numbers must match screen/DB exactly)
Files: `src/utils/pdfDocuments.ts` (buildInvoicePdf, buildInvoiceLedgerPdf, buildInvoiceWithLedgerPdf,
buildChallanPdf, buildChallanBookletPdf, buildMovementLedgerPdf, buildPartyPaymentReportPdf,
docToBase64, input interfaces),
`src/utils/invoiceDocs.ts` (buildInvoiceModeDoc — shared assembly for every exit path),
`src/components/common/PdfPreview.tsx`, print views (`InvoicePrintView`, `DeliveryChallanPrintView`)
PDF parity: the print views build ONE memoized jsPDF document; the on-screen preview embeds it via
`PdfPreview` (`doc.output('bloburl')` iframe) and print sends those exact bytes through
`printing:printPdf` (hidden plugins-enabled window renders the PDF, then prints — silent to a chosen
printer or with the OS dialog). Browser fallback: `window.print()`. No HTML document replica remains.
Inputs: invoice+items+payments+allocations / challan movement → jsPDF document → base64 → `files:savePDFBytes`.
Invoice document modes (period billing): `buildInvoiceModeDoc(invoice, items, payments, allocations,
mode, state)` — 'invoice' = the tax invoice / cash memo (BILLED TO cell only — the old
"Inventory Allocation Audit Link" annex column was removed from the paper for BOTH document
types; `invoiceAllocChallanLines` deleted, the challan ledger is the audit surface), 'ledger' = the CHALLAN LEDGER
(per-invoice justification sheet: `buildInvoiceLedgerModel` rebuilds every delivery/return challan
that shaped the net from `invoice_allocations` — brought-forward rows flagged, per-line
delivered/returned/net summary tied to the money), 'both' = ONE merged document
(`buildInvoiceWithLedgerPdf`: ledger pages first, invoice appended via `buildInvoicePdf`'s
`reuseDoc`/`skipFooterStamp`, single footer/watermark). The Invoices table's Download/Print
Ledger·Invoice·Both actions and the preview modal all emit the same bytes. The invoice paper follows the attached stationery design: subject line, devotional heading, large
business name from the frozen snapshot, static `Mfg. of` line, address, phone/order number, party
prefix from the frozen `customer_number`, Invoice No + Date box, six-column item grid
(`No / Product Name / HSN Code / Qty (Kg.) / Rate / Amount`) with a blank ruled tail, split
bank/cheque fields and CGST/SGST/Net Amount strip, In Word, bank/state/GST block, static 7-line
Terms & Conditions and the `FOR … / E.& O.E. / Receiver's Sign / Prepared By / Authorized
Signatory` sign-off. Both invoice and ledger tables use the same plain ruled grid (no dark fills)
with compact even rows, matching the attached stationery; the old "Payment Receipts Applied
Against This Invoice" annex is gone — collections live in the Payments register. Qty converts to KG when a weight mapping exists (KG/GRAM direct, piece
mapping otherwise); non-weight products print their real quantity + unit. Party name is always
ENGLISH on both invoice and ledger (Gujarati nickname stays on the delivery challan booklet), and
the Invoice Date is back on both documents. Tests in `tests/billing/periodPersistence.test.tsx`,
`tests/invoice/` and `tests/invoice-ledger/`.
The ledger paper follows the attached statement design: A/C No box (frozen customer number),
business name/address/phone/order number, From/To period and print date, party name + GSTIN,
then a six-column challan grid (`Challan No / Date / Product / Qty / Rate / Amount`) with a
`Total Bill` foot. Returns carry a negative quantity and negative extended amount. Below it a
product-wise Qty/Rate/Amount block and a month-wise `OUTSTANDING SUMMARY` close with their
totals, and the footer prints `Page No : n`. Piece-mapped rows still print `1 Pcs = 500 g`
under the product name. The TAX INVOICE's own item lines
carry the same note: `buildInvoiceModeDoc` attaches `gramsPerPiece` to lines billed in a
piece-mapped product's PCS or KG unit and `withPcsNote` (module helper, shared with the ledger)
prints it under the product name (`tests/invoice/invoicePcsNote.test.tsx`). The invoice's item
table prints an HSN column per line (v24 — the old SKU column; the value is the item's
`hsn_snapshot`, falling back to the product's current HSN for pre-v24 bills). Box-packed lines
billed in BOX print the quantity as two lines inside the same Qty cell — "50 BOX" then "3 PCS"
(`boxPcsQuantityLines`/`formatBoxPcsQty` in calculations.ts; `buildInvoiceModeDoc` attaches
`boxPcs` to BOX-unit lines) — instead of the fractional "50.15 BOX"; the stored quantity, unit price
and every rupee figure stay in BOX (`tests/invoice/invoiceBoxQty.test.tsx`). The ledger draws from the
same model: its "Net Quantity Billed" Delivered/Returned/Net cells and the challan Qty column split the
same way (`InvoiceLedgerLineSummary.boxPcs` / `InvoiceLedgerRow.boxPcs`, fed by `getBoxMapping`), so a
fractional "50.15 BOX" never appears on paper.
Outstanding summary section (collection aid): the ledger closes with "OUTSTANDING SUMMARY (PREVIOUS
MONTHS + THIS BILL)" — month-wise `Month | Bills | Yet To Settle` rows for the customer's FINALIZED,
unsettled bills dated in months BEFORE the invoice's own month (newest first), then one BOLD row for
the anchor month itself — `MM/YYYY (This Bill)` when it is the only unsettled bill of that month,
`MM/YYYY (This Month)` when siblings share it (this invoice included) — and two foot rows:
`Total - Previous Months` (only when older months are pending) and always `Total Pending Till Now`
= previous total + current month, the single number a collector needs. Anchored to invoice_date
(reprints never drift with the wall clock); the section always prints (even a first-of-history bill
states its own total). Same math as `getInvoiceOutstanding` (`calculateInvoiceOutstanding`); the
whole-customer slices are passed by `buildInvoiceModeDoc`.
Challan is a Gujarati booklet replica on A6 (static labels/notice/signature captions drawn as
canvas-rasterised images via `gujaratiInlineImage` — values stay Latin text): header = title left /
Gujarati business name (`business_settings.gujarati_name`, v19) centre / `Ph.No :` phone right
(title and phone share font, size 8, bold and baseline; `order_number` (v21) joins the same row as
`Ph.No : x | Order No. : y`, fit-to-width shrink); info box (નામ name + મોબાઈલ mobile +
સરનામું address — mobile between name and address, v21 — | ચલન નં. / તારીખ dd-mm-yyyy with the
clock time on the SAME line after a `|` (`15-01-2026 | 07:30 PM`; fit-to-width shrink, floor 6.5pt;
`formatChallanDateDMY`/`formatChallanTimeHM`, Kolkata clock))
sits flush under the header with the grid directly beneath; fixed-height 10-row grid per page
(# | Prod Name | Box | Pcs | Weight (KG) — a line counts in exactly one column: BOX-dispatched
goods fill Box and blank Pcs/Weight, piece-mapped products print gramsPerPiece × qty in KG with the
per-piece conversion as a small second line under the name (`1 Pcs = 500 g`, `gramsPerPc` on the
item row — the slip shows both the transferred piece count and how it becomes KG), else
`-`), blank ruled filler rows keep the footer position stable; કુલ totals row (per-column Σ);
bulleted fixed Gujarati notice printed at one uniform glyph size; centred low-opacity logo
watermark on every page; two signature lines pinned to the page bottom (far left / far right,
line after the label). Printing uses `buildChallanA4BookletPdf` (`DeliveryChallanPrintView`): an **A4 LANDSCAPE** sheet
(297×210) laid out as a **2×2 grid of four 148.5×105 mm quadrants** with dashed cut lines at x=148.5
and y=105. Two quadrants are filled per print — top-left CUSTOMER COPY, top-right OFFICE COPY — with
bottom row left blank. `drawChallanLandscapeCell` retains every design element of the portrait booklet
(header band, Gujarati info box, 10 fixed item rows/page, totals, 5-line notice, both signature lines,
footer stamp and watermark), adjusting only spacing/font size. Extra item rows paginate in lockstep.
`buildChallanBookletPdf` (A5 landscape two-up) and `buildChallanPdf` (single A6) remain for compatibility.
Layout locked by `tests/challan-pdf/` (jsdom: Gujarati images absent — tests assert Latin values only).
On paper the booklet is printed as a 300 DPI raster of that exact PDF (`printing:printPages`); the
bridge auto-detects named **A4 landscape** from the page size, so no rotation is needed.
All invoice/ledger PDFs are ASCII-only ("Rs. " for the rupee sign; the "≈" glyph is banned — it
rendered as garbage in the WinAnsi core fonts, see `tests/invoice/invoicePcsRef.test.tsx`).
Invoice print type scale: the A4 invoice paper was stepped up after client feedback that the printed
type was too small — `INVOICE_FONT` in `pdfDocuments.ts` is the single source of sizes (letterhead
scale 1.18 on the shared `businessHeader`, bill-to 8pt, item grid 7.5pt/8pt header, totals 8pt,
amount-in-words 8.5pt, bank/payments 8pt, footer 9pt). The letterhead scale also applies to the
invoice's challan ledger so the merged 'both' print carries one consistent letterhead; the challan
booklet keeps its own tighter metrics (fixed 10-row pages). Item column widths are budgeted for the
larger figures so a 16-character money run ("Rs. 11,22,000.00") never wraps. Contract + one-A4-page
fit for a 10-line invoice: `tests/invoice/invoicePrintSize.test.ts`.
The per-invoice challan ledger is locked by `tests/invoice-ledger/ledgerPdf.test.tsx`.
Shared print scale for the remaining customer prints: `PRINT_FONT` (header 1.18, body/label/meta/note
8.5pt) in `pdfDocuments.ts` drives the invoice's challan ledger, the standalone movement ledger and the
party payment report, so every customer-facing A4 print matches the invoice's enlarged type. The
delivery challan booklet is deliberately excluded — it keeps its fixed A5 page-fit metrics. Table
column widths were re-budgeted (measured with jsPDF `getTextWidth`) so a 16-character money run stays
on one line. Contract: `tests/print/printFontScale.test.ts` plus the ledger assertion in
`tests/invoice-ledger/ledgerPdf.test.tsx`; challan geometry stays locked by `tests/challan-pdf/`.
Dependencies: M03, M06, M07, M16.

### M09 customers
Files: `src/types/database.ts` (Customer), `electron/database/schema/customers.ts`,
`src/store/accountingStore.ts` (create/update/deleteCustomer, isCustomerNumberTaken),
`src/views/CustomersView.tsx`, `src/components/common/CustomerPicker.tsx` (customerMatchesQuery,
formatCustomerLabel)
Behavior: `customer_number` TEXT NOT NULL UNIQUE (v5 migration, backfilled `C-1001…`); store validates
required+unique (case-insensitive); delete is soft-disable when invoices/movements reference the customer.
Auto-numbering (v8): plain global sequence from 1, no prefix, no FY link — `suggestCustomerNumber()`
(plain-integers-only scan, floor, skip-taken) + `business_settings.customer_next_number` floor
(Settings-editable, backend-validated); create form auto-fills (editable override fast-forwards);
failures burn nothing. Tests in `tests/customer-numbers/`.
Soft disable: the owner can disable a customer from the master list after entering the owner passcode
(counter passcode refused). Disabled customers disappear from the list and from every picker/billing
flow (CustomerPicker/BillingView/CustomerInventoryView/CustomerPricingView) but stay selectable while
they still have unbilled challans (`src/utils/customerStatus.ts`), and stay in Party Payments while
money is owed. A "Disabled Customers" toggle next to Add Customer lists them with an Enable button.
Firm groups (v25): a customer can have `parent_customer_id` + `firm_label` — firms are child customer
records with their own GSTIN/number; cycle/self-parent rejected. CustomersView groups them under the
parent with `+ Firm`. Billing can split one netted challan window into one invoice per firm by share
(`createInvoicesForFirms` wraps `createInvoice`; shares must total 100%). `src/utils/firmSplit.ts`
allocates whole units for PCS/BOX by largest remainder (7 pcs at 60/40 → 4 + 3, never 4.2 + 2.8),
keeps fractions for KG/GRAM, and BillingView shows editable per-firm quantities with a sum check;
challan links follow each firm's final allocated quantity. Tests in `tests/customer-firms/`.
Dependencies: M13, M14 (persistence). Depended on by: M03, M04, M06.

### M10 products-uom
Files: `src/types/database.ts`, `electron/database/schema/products.ts`, store (create/updateProduct,
configureProductUnit, createProductPrice — closes prior active price, getBoxMapping — box packing
selector), `src/views/ProductsView.tsx` (create modal "PCS per BOX" → BOX unit row + BOX-anchored
price; "N BOX + M PCS" stock card), businessService UOM guards (code format, uniqueness, cannot
deactivate in-use UOM)
Behavior (box packing): PCS-primary products may attach BOX with an integer factor ≥ 2 at creation.
The BOX price is the single pricing anchor — PCS price NEVER stores, it derives (BOX ÷ factor) in
`getProductEffectivePrice`/`resolvePriceForCustomer`, including customer BOX overrides. Company stock
intake for box products is box-only with a "= N PCS" preview; billing/challan lines toggle BOX/PCS
per line (mixed invoices produce one line per product+unit). History is safe: movements store the
entry unit and convert at read time; factor editing is deferred to a future admin feature.
HSN replaces the SKU (v24, migration 0024): `products.sku` and `invoice_items.sku_snapshot` are
dropped — nullable `products.hsn_code` and `invoice_items.hsn_snapshot` (frozen at billing;
pre-v24 items fall back to the product's current HSN on the papers) take over. The create form no
longer asks for a code: HSN prefills from the business default (`business_settings.default_hsn_code`,
M02) when the modal opens and stays editable there; `createProduct` semantics — omitted `hsn_code`
→ business default, an explicit value (blank → null) wins. The product detail modal edits HSN per
product (same editor pattern as the Gujarati name); the products list + search, Company Inventory,
Customer Pricing, Billing line chips, Customers view and every printed paper show HSN. Dev-stage
backfill gave existing products a dummy HSN ('7318' fasteners; per-product overrides in seed data).
Locked by `tests/products/hsn.test.ts`.
Dependencies: M01, M02 (slabs unaffected), M13, M14. Depended on by: M03, M06.

### M11 business-settings
Files: `electron/database/schema/business.ts`, `electron/services/businessService.ts`,
`electron/services/systemSeed.ts` (first-launch business+UOM seeding), `src/views/SettingsView.tsx`
Behavior: single `biz-1` row (GSTIN, state_code, invoice_prefix/next_number, default_gst_rate,
default_hsn_code v24);
renderer+main both validate GSTIN/PAN/state-code/slabs; invoice numbering is renderer read-modify-write
(see risk R8). Depended on by: M02, M03.

### M12 auth-passcode
Files: `electron/services/authService.ts` (scrypt hash in `auth_settings`, throttle/lockout, 4–64 chars),
`electron/database/schema/auth.ts`, `src/views/LoginView.tsx`, `src/App.tsx` (sessionStorage gate),
`src/utils/shellEnv.ts` (hasDesktopBridge, isElectronShell)
Behavior: device lock, not accounts; canonical `passcode:*` + legacy `auth:*` channels.
Dependencies: M13, M14.

### M13 database-core — CRITICAL (money representation + atomicity live here)
Files: `electron/database/client.ts` (WAL, foreign_keys=ON, dev/prod file split, legacy adoption —
mode-aware since the v23 rename incident: a DEV launch adopts only the legacy `dev.sqlite`, a
PRODUCTION launch only `app.sqlite`/`application.db`, so adopting one mode's file can no longer
block the other),
`electron/database/index.ts` (initDatabase, health, integrity_check), `electron/database/migrate.ts` +
`migrations/0001–0005`, `electron/database/schema/*`, `electron/services/transactionService.ts`
(saveDiffTransaction single-SQLite-transaction upserts; applyChangesTransaction upserts + allow-listed
row deletes in the same transaction, deletes-first so FK children leave before parents; loadFullState),
`electron/services/systemSeed.ts`
Behavior: money as REAL float; repositories map snake_case↔camelCase + JSON snapshot columns.
Dependencies: none (leaf alongside M01). Depended on by: all persistence.

### M14 repositories-ipc
Files: `electron/database/repositories/*` (tableMap, toDrizzleRow/fromDrizzleRow, fetchAll/upsert/deleteRow),
`electron/ipc/handlers.ts` (store lifecycle incl. `store:applyChanges` — one transactional channel for
upserts plus explicit row deletes addressed by allow-listed SQL table name, so invoice/challan edit and
delete never rely on the legacy `store:delete` camelCase/snake_case mismatch; domain upserts,
invoices:transaction, business-settings/uoms validated routes, maintenance, files), `electron/preload.ts`
(typed bridge),
`electron/utils/validate.ts` (allow-listed entities, id shapes), `electron/utils/errors.ts` (AppDbError,
no SQL leaks), `src/main.tsx` (bridge typings)
Dependencies: M13. Depended on by: M09–M12, M15–M18.

### M15 migration-legacy
Files: `electron/services/migrationService.ts` (localStorage→SQLite one-shot + marker),
`electron/database/client.ts` (legacy application.db adoption), `electron/database/__tests__/m1.test.ts`
M1-6, `desktop.test.ts` D-5, `src/store/accountingStore.ts` (electronStorage, v3 strip of legacy user payload)
Dependencies: M13, M14.

### M16 backup-files
Files: `electron/services/backupService.ts` (VACUUM INTO + retention), `electron/utils/backupPaths.ts`
(nextBackupPath, pruneBackups, MAX_BACKUPS=7), `electron/services/schemaService.ts`
(getDatabaseStructure — PRAGMA introspection, no row data), files:saveCSV/savePDFBytes handlers,
`src/views/DatabaseStructureView.tsx`
Printing (added later, same module): `printers:list` (OS printer list via `getPrintersAsync`) +
`printing:printPage` (legacy whole-page print), `printing:printPdf` (prints the exact PDF bytes
the preview shows — writes a temp file, loads it in a hidden plugins-enabled `BrowserWindow`, then
`webContents.print`: silent to a chosen printer with copies 1–99, or OS dialog; envelope results)
in `electron/ipc/handlers.ts` + `preload.ts`; picker UI in `DeliveryChallanPrintView`
(printer dropdown, remembered choice, copies, direct/system paths) and `InvoicePrintView`.
Document print output is now byte-identical to the on-screen preview and the downloaded file.

All document printing now goes through `printing:printPages`: loading a PDF in a hidden
plugins-enabled window and calling `webContents.print` on it printed the PDF *viewer* surface on
several Windows drivers (a blank sheet with one black band) even though `printToPDF` of the same window
was correct. Every print button (delivery challan, invoice/challan preview, invoice row actions and
the party-payment report) therefore rasterises its own PDF pages to PNGs at 300 DPI on an opaque white
canvas (`src/utils/pdfRaster.ts`, pdf.js, lazily imported) via the shared `src/utils/printDocument.ts`
helper, and prints one full-bleed image per sheet from a plain white HTML page
(`electron/utils/printPages.ts`, `buildPrintSheets`): `@page` and `webContents.print` both use the
page's own size with `marginType: 'none'`, and named paper formats (`resolvePrintPaper`) are used so
Windows drivers pick the right tray instead of a custom micron size. Invoices/reports keep their
natural A4 portrait; the challan booklet's A4 landscape PDF (2×2 four-slot grid, two copies filled)
resolves via `resolvePrintPaper(297, 210)` to named **A4 landscape** with no rotation: `buildPrintSheets`
builds one white sheet per rasterized PDF page at that exact size. The pixels are the PDF's own — the same bytes Preview shows and
Download saves — so there is no HTML re-render and no download-then-print double work. Pagination is
`break-before` on every sheet after the first, which cannot leave a trailing blank page. If
rasterisation is unavailable the helper falls back to `printing:printPdf` unchanged (without rotation);
with no desktop bridge the browser falls back to `window.print()`. Tests: `tests/print/printPages.test.ts`
(paper mapping, portrait rotation, sheet HTML, pagination), `tests/print/pdfRaster.test.ts` (pt→mm page
geometry: 595.28 x 419.53 pt = 210 x 148 mm) and `tests/print/printDocument.test.ts` (raster path, PDF
fallback, no-bridge case).
Backup download UI + restore-with-override UI: App Settings tab (`src/views/AppSettingsView.tsx`,
tests in `tests/app-settings/`) driving `maintenance:exportBackup` — VACUUM snapshot + owner-chosen
save location for periodic full (data + structure) backups — and `maintenance:restoreBackup`
(`electron/services/backupService.ts` validate + checkpoint/close/replace/reopen with safety copy
and rollback; `electron/database/__tests__/restore.test.ts`, `npm run test:restore`).
Reset-to-blank (same module): Settings → "Reset All Data" (`AppSettingsView.tsx`) collects the OWNER
passcode (counter role refused) + a confirm checkbox and calls `maintenance:wipeAllData`; the handler
verifies the passcode in the main process, then `wipeAllData(userDataDir, downloadsDir)` takes a
VACUUM backup, copies it to Downloads as `maruti-backup-before-reset-YYYY-MM-DD-HHmm.sqlite`, deletes
every business table row inside one FK-off transaction (keeping `auth_settings` and `_migrations`),
and re-seeds the boot defaults (business_settings + 4 standard UOMs) via `ensureSystemDefaults()`.
The passcode survives, so the same credential unlocks the blank app; nothing is deleted unless the
backup succeeded. Tests: `tests/app-settings/backup.test.tsx` (UI gating + error copy) and
`electron/database/__tests__/wipe.test.ts` (`npm run test:wipe`: backup valid, tables empty,
passcode + migrations intact, defaults re-seeded).
Dependencies: M13, M14.

### M17 app-shell
Files: `electron/main.ts` (lifecycle, --smoke harness, --user-data-dir, dialog-gated errors),
`electron/utils/capabilities.ts`, `electron/utils/appPaths.ts`, `electron/utils/logger.ts`,
`src/utils/shellEnv.ts`, `src/components/layout/*` (Sidebar nav, Header)
Note: test isolation hook LANDED (owner-approved): `ACCULEDGER_TEST_USERDATA` in `electron/main.ts`
is honored only when `!app.isPackaged && isDev` (VITE_DEV_SERVER_URL present) and the value is absolute;
explicit `--user-data-dir` wins; packaged builds ignore the variable entirely. E2E launcher asserts the
active db file via the Database Structure view's dbFile label.
Dependencies: M12, M13, M14.

### M18 state-store
Files: `src/store/accountingStore.ts` (persist/electronStorage, v3 migrate, onRehydrate, resetToSeedData,
persistChanges/applyChanges bridge for transactional upserts + row deletes), `src/data/seedData.ts`,
`src/types/database.ts`
Behavior: memory-first, fire-and-forget `persistChanges`; seed reset deletes non-seed rows (audit append-only).
Document edit/delete actions: `updateInvoice` (number and FY frozen; DRAFT edits customer/date-in-same-FY/
lines/charges/notes, FINALIZED edits notes+other charges only while no ACTIVE payment; challan-linked lines
lock product/unit/qty and allow price/discount), `deleteInvoice` (DRAFT, unpaid FINALIZED, or a CANCELLED
invoice; a FINALIZED invoice with ACTIVE payments must be cancelled first — cancel reverses those receipts
— then it removes items/allocations/payments children and releases the number only when it was the LAST
issued, older numbers leave a gap), `updateChallan` (date + per-line quantities only, refuses when billed or
when a return's credit was applied), `deleteChallan` (unbilled only; removes customer movements, paired
company CUSTOMER_DISPATCH/CUSTOMER_RETURN rows and the header, restoring stock; same last-number-only
release).
Audit actions `INVOICE_UPDATED/DELETED`, `INVOICE_CANCELLED` (lists the reversed payment ids),
`CHALLAN_UPDATED/DELETED`.
Whole-bill discount (v26/v27): `Invoice.discount_percent` + `discount_amount` are frozen on create
(`createInvoice`, `createInvoiceFromPeriod`, `createInvoicesForFirms` all accept `discountPercent` or a
direct `discountAmount`; amount-first entry wins and derives the percent) and recomputed on
`updateInvoice`. From v27 the concession is on the PRE-GST taxable amount and GST is recalculated on the
reduced value; `grand_total` is the final discounted total and `original_grand_total` carries the
pre-discount total for the printed comparison. Legacy rows carry `discount_basis='GRAND'` and keep the
v26 behaviour. `src/utils/invoiceDiscount.ts` (`applyInvoiceDiscount`, `invoiceRawPayable`,
`invoiceNetPayable`, `invoiceRoundOff`) is the single source for net payable — the payable is rounded to
whole rupees and the signed round-off (`+` = pay more, `-` = pay less) is printed on the invoice/ledger
and shown live in BillingView. Every money path converts to net payable before comparing with receipts:
`getInvoiceOutstanding`, `getCustomerOutstanding`, `getCustomerLedger` debit, `partyPayments`,
`invoiceLedger` previous-outstanding, Dashboard, PDFs and the payment screens — so selecting a customer
in Payments shows only the discounted amount to collect. Tests in `tests/invoice-discount/`.
Invoice display number: `src/utils/invoiceNumber.ts` renders `<dynamic>-gst-<FY short>` (the middle
segment is the STATIC word `gst` — no GSTIN is printed) for UI, PDFs, filenames and GSTR-1; the stored
`invoice_number` stays the plain dynamic number so all numbering/uniqueness/gap logic is untouched
(tests in `tests/invoice-number/`).
Dependencies: M01, M13, M14, M15.

### Vendors & purchases (v28)
Vendors are a separate master (`vendors`, V-xxxx numbers), hidden/disabled with the owner passcode just
like customers. `vendor_product_prices` holds one current purchase price per vendor/product/unit, with
`vendor_price_history` for every change. A purchase challan is a stock receipt with `source='VENDOR'`,
`vendor_id`, `challan_number` and `challan_date`; the Add Stock form lets admin choose manual vs vendor
mode, and in vendor mode rate/amount are read-only from the vendor price (no price entry at stock add).
`createVendorStockReceipt` refuses lines without a vendor price and fills `unit_cost`/`total_cost` from
it. `vendor_payments` are flat ACTIVE receipts; `getVendorOutstanding`/`getVendorLedger` track what is
owed, oldest bills treated as settled first. Vendor purchase challans can be edited (date/lines) and deleted; deleting reverses stock and payable.
v29 adds `vendor_returns` / `vendor_return_items` / `vendor_return_series`: returning goods to a vendor
creates a `VENDOR_RETURN` stock-out movement and credits the vendor at the weighted-average purchase
price actually paid to that vendor (`getVendorPurchaseCost`). Returns can be cancelled, reversing the
stock and credit. Reports: Vendor Report (cumulative as of To date, sorted by vendor code ascending)
and
Net Income / Margin — cash = customer collections − vendor payments; accrual = net sales − COGS using
`invoice_items.cost_price_snapshot` (weighted-average cost frozen at billing). Tests in `tests/vendors/`.

### M19 ui-flows
Files: `src/App.tsx`, all 14 views (incl. `src/views/DiscountsView.tsx`), print views,
`src/components/common/*`, `src/index.css`, `index.html`
Scope: navigation, modals, CustomerPicker keyboard/mouse flows, print parity, empty states.
The `discounts` sidebar tab sits immediately after Payments: a read-only party-wise discount register
(finalized discounted bills only) with From/To invoice-date filter, per-party totals and a bill-wise
table showing original amount, discount %/amount and net payable. BillingView adds a `Discount (% of
bill)` input and shows original vs net payable live; InvoiceEditModal can revise the percent while no
ACTIVE payment exists. Printed invoices keep the original stationery at 0% and add Original Amount /
Discount / Net Payable lines when a discount is present.
Document edit/delete UI: invoice `InvoiceActionsCell` menu + `InvoicePrintView` toolbar + global preview in
`App.tsx` open `InvoiceEditModal`; delete confirms then calls `deleteInvoice` and stays available on
CANCELLED invoices (the supported paid-bill flow is Cancel → Delete). Challan holdings rows in
`CustomerInventoryView` expose Edit/Delete glyphs (header-backed documents only; delete hidden when BILLED
or return credit consumed) wired to `ChallanEditModal` and `deleteChallan`. i18n keys live under
`invoices.*`, `printBar.edit/delete`, `customerInventory.*Challan*` in `en.ts`/`gu.ts`.
Dependencies: M18 + everything above.

### M20 audit-trail
Files: `src/store/accountingStore.ts` (logAudit — fixed owner identity), `electron/database/schema/audit.ts`,
`src/views/AuditActivityView.tsx`
Behavior: append-only; resetToSeedData never deletes logs; renderer writes via `audit_logs:upsert`,
main writes via Repositories inside transactions.
Dependencies: M13, M14, M18.

Existing test inventory (reuse, do not duplicate): `src/tests/testSuite.ts` (12 store invariants, folded into
M03/M04/M05/M06/M20 calc coverage); `electron/database/__tests__/db.test.ts` (init/CRUD/constraints/tx/auth →
M12/M13); `tests/edit-delete/documentLifecycle.test.ts` (invoice/challan edit+delete, number freeze, last-number
reuse vs older-number gap, stock restore, billed/paid refusals → M13/M14/M18/M19); `m1.test.ts` (parity/coverage/IPC/auth-iso/seed/migration/backup/VACUUM → M13/M14/M15/M16, 8 blocks);
`m2.test.ts` (0003 dedupe, UOM seed, settings validation, UOM lifecycle, IPC parity → M10/M11); `desktop.test.ts`
D-1…D-6 (caps/shell/files/legacy/offline → M15/M17; D-6 needs `dist/`). package.json has only `test:db`;
m1/m2/desktop run via bare `tsx` (gap: no scripts — fixed in Phase 2).

---

## Dependency order for testing
M01 → M13 → M02 → M14 → M11 → M12 → M10 → M09 → M06 → M03 → M04 → M05 → M15 → M16 → M07 → M08 →
M18 → M20 → M17 → M19.
(Rationale: leaf money + DB first; tax before invoices; masters before movements before billing before
ledger/payments; files/backup before reports/PDF assertions; store/audit/shell/UI last. M17 before M19
because E2E needs the test-userData isolation from M17.)

## Risk list (suspicious code — each becomes a test target, not a fix, until a test proves a bug)
- R1 (CRITICAL): `roundCurrency` = Math.round half toward +∞ + EPSILON nudge — asymmetric for negatives;
  negatives occur (credit balances, adjustments). Needs boundary tests (x.xx5 ±) vs decimal.js oracle.
- R2 (CRITICAL): per-line vs total rounding inconsistency — `calculateInvoiceTotals` re-aggregates caller fields
  with running rounding, while `calculateLineItemFinancials` rounds per line; `rawLine - discount` fallback path
  skips per-line rounding. Sum-of-rounded vs rounded-sum can differ by paise across many lines.
- R3 (CRITICAL): intra-state halves rounded separately (CGST≠SGST edge at odd sub-paisa splits) and
  totalTax=cgst+sgst can differ 1 paisa from rounding the full rate once (e.g. 33.33 @ 5%).
- R4 (CRITICAL): money as REAL float end-to-end; `convertQuantity` rounds stock to 2dp (precision loss on
  unit conversions like BOX↔PCS fractions); save→reload→recalculate round-trip must be proven.
- R5: `numberToWordsINR` floors paise — printed words can disagree with printed figures (₹100.50 → "One Hundred").
- R6: same metric computed in 3 places (store selectors vs DashboardView vs ReportsView) — drift risk;
  cross-layer consistency tests required. (Softened by the M07 trim: ReportsView now only sums GST
  components; party billed/paid/balance flows through the single `buildPartyPaymentRows` model.)
- R7: GST_SLABS duplicated in SettingsView + businessService (comment says "keep in sync" — no single source).
- R8: invoice numbering is renderer read-modify-write (`invoice_next_number` + persistDiff) — rapid double-create
  can duplicate numbers; no atomic increment/unique index on `invoice_number`.
- R9: `calculateInvoiceOutstanding` clamps to ≥0 — masks overpayment states if ever reachable.
- R10: `createInvoice` trusts caller `unitPrice` (no price-list enforcement) and `movementAllocations`
  (no over-allocation check beyond billable UI filtering) — server-side invariant gap.
- R11: `getCustomerLedger` tie-break (INVOICE before PAYMENT same-day) is a convention, needs a locked test.
- R12: test-6 comment says "18% GST" while app default is 5% — stale comment, expectation still valid (explicit
  fields) but shows drift between suite text and behavior.
- R13: `formatINR` NaN/null guard ordering; non-finite (Infinity) input untested → `toFixed` on Infinity throws
  RangeError in format path? (Verify: `Infinity.toFixed(2)` → "Infinity", no throw; but grouping code runs —
  needs a test, not a guess.)
- R14: quantity/cost `<input type=number>` strings flow into math unvalidated at store boundary (NaN/empty →
  NaN totals?). Store guards some (≤0) but not NaN; IPC validate.ts checks ids/shapes, not numeric ranges.
- R15: `deleteCustomer` hard-delete path leaves audit rows pointing at a vanished entity (dangling entity_id).
- R16: `baseRepository.ts` is a 2-line re-export shim — check nothing still imports it (else consolidate).
- R17: better-sqlite3 ABI split (Node tsx vs Electron) — no electron-rebuild config today; Phase 2 must resolve
  per test type or E2E-against-built-app becomes the only DB truth.
- R18: No scripts for m1/m2/desktop tests in package.json; desktop D-6 requires `dist/` build present.

## Gaps vs the brief (flagged for owner review, NOT assumed)
- G1: No double-entry/chart-of-accounts/trial-balance/P&L/balance-sheet/cash-flow/aging. Ledger is single-entry
  running-balance. Those brief scenarios cannot be tested — confirm out of scope.
- G2: No refunds, credit notes, advance/unallocated payments, multi-currency. Over-payment is rejected, not held.
- G3: No inventory cost valuation (FIFO/average); no stock value on any report.
- G4: No money-input parser (commas/symbols/locale strings) — inputs are `type=number`; untested strings reach
  math only via edge paths.
- G5: No import/restore feature (only CSV/PDF export + VACUUM backup). "Backup/restore" in brief = backup only.
