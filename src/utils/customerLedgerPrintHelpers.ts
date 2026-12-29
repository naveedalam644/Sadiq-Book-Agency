import type {
  CustomerDocument,
  CustomerLedgerDocument,
  CustomerSubAccount,
} from '../types/database';
import { formatCurrency, formatDate, formatDateTime12 } from './formatters.ts';
import type { SubAccountAccountingSummary } from './subAccountHelpers.ts';

const roundMoney2 = (val: number): number => {
  const num = Number(val) || 0;
  if (!isFinite(num) || isNaN(num)) return 0;
  const res = Math.round((num + Number.EPSILON * Math.max(1, Math.abs(num))) * 100) / 100;
  return res === 0 ? 0 : res;
};

const escapeLedgerHtml = (raw: string | number | undefined | null): string =>
  String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export interface CustomerLedgerPrintSummary {
  entryCount: number;
  totalDebit: number;
  totalCredit: number;
  finalOutstandingBalance: number;
  periodLabel: string;
}

/**
 * Summarizes visible customer ledger transactions using exact displayed rows and preserves
 * the authoritative outstanding balance from the existing Khata accounting state.
 */
export const computeCustomerLedgerPrintSummary = (params: {
  entries: readonly CustomerLedgerDocument[];
  finalOutstandingBalance: number;
}): CustomerLedgerPrintSummary => {
  const { entries, finalOutstandingBalance } = params;
  let debitSum = 0;
  let creditSum = 0;
  const dates: string[] = [];

  for (const entry of entries) {
    const amt = Math.max(0, Number(entry.amount) || 0);
    if (entry.entryType === 'debit') {
      debitSum += amt;
    } else if (entry.entryType === 'credit') {
      creditSum += amt;
    }
    if (entry.date && String(entry.date).trim()) {
      dates.push(String(entry.date).trim().split('T')[0]);
    }
  }

  let periodLabel = 'All Recorded Transactions';
  if (dates.length > 0) {
    const sortedDates = [...dates].sort((a, b) => a.localeCompare(b));
    const first = formatDate(sortedDates[0]);
    const last = formatDate(sortedDates[sortedDates.length - 1]);
    periodLabel = first === last ? first : `${first} to ${last}`;
  }

  return {
    entryCount: entries.length,
    totalDebit: roundMoney2(debitSum),
    totalCredit: roundMoney2(creditSum),
    finalOutstandingBalance: roundMoney2(finalOutstandingBalance),
    periodLabel,
  };
};

export interface BuildCustomerLedgerPrintHtmlParams {
  customer: CustomerDocument;
  entries: readonly CustomerLedgerDocument[];
  finalOutstandingBalance: number;
  activeSubAccount?: CustomerSubAccount;
  activeSubSummary?: SubAccountAccountingSummary;
  printedAtLabel: string;
}

/**
 * Generates clean, self-contained A4 portrait HTML for Customer Khata Ledger printing.
 * Multi-page tables automatically repeat column headers (`thead { display: table-header-group; }`)
 * and render the final summary strictly once after all transactions.
 */
export const buildCustomerLedgerPrintHtml = (
  params: BuildCustomerLedgerPrintHtmlParams
): string => {
  const {
    customer,
    entries,
    finalOutstandingBalance,
    activeSubAccount,
    activeSubSummary,
    printedAtLabel,
  } = params;

  const summary = computeCustomerLedgerPrintSummary({
    entries,
    finalOutstandingBalance,
  });

  const displayName = customer.shopName || customer.name;
  const contactName = customer.shopName && customer.name ? customer.name : '';
  const scopeLabel = activeSubAccount
    ? `Sub-Shop: ${activeSubAccount.name} (Main Wholesaler: ${displayName})`
    : customer.type === 'wholesaler'
      ? 'Main Wholesaler Khata (All Entries)'
      : `${customer.type.toUpperCase()} Account Ledger`;

  const balanceStatusLabel =
    summary.finalOutstandingBalance > 0
      ? 'Receivable (Udhaar)'
      : summary.finalOutstandingBalance < 0
        ? 'Customer Advance'
        : 'Account Settled';

  const rowsHtml =
    entries.length === 0
      ? `
        <tr>
          <td colspan="6" class="empty-cell">No ledger transactions recorded for this view.</td>
        </tr>
      `
      : entries
          .map((l) => {
            const voucherRef = l.referenceInvoiceNo || l.referenceReceiptNo || '—';
            const debitText = l.entryType === 'debit' ? formatCurrency(l.amount) : '—';
            const creditText = l.entryType === 'credit' ? formatCurrency(l.amount) : '—';
            const createdTimeStr = l.createdAt ? formatDateTime12(l.createdAt) : '';

            return `
              <tr>
                <td class="date-col">
                  <div class="bold">${escapeLedgerHtml(l.date)}</div>
                  ${createdTimeStr ? `<div class="sub-meta">${escapeLedgerHtml(createdTimeStr)}</div>` : ''}
                </td>
                <td class="mono ref-col">
                  <div class="bold">${escapeLedgerHtml(voucherRef)}</div>
                  ${l.paymentId ? `<div class="sub-meta">PayID: ${escapeLedgerHtml(l.paymentId)}</div>` : ''}
                </td>
                <td class="desc-col">
                  <div>${escapeLedgerHtml(l.description)}</div>
                  ${
                    l.subAccountName
                      ? `<div class="sub-tag">${escapeLedgerHtml(l.subAccountName)} • ${escapeLedgerHtml(displayName)}</div>`
                      : ''
                  }
                </td>
                <td class="num debit">${escapeLedgerHtml(debitText)}</td>
                <td class="num credit">${escapeLedgerHtml(creditText)}</td>
                <td class="num bal">
                  <div class="bold">${escapeLedgerHtml(formatCurrency(l.runningBalance))}</div>
                  ${
                    l.subAccountRunningBalance !== undefined
                      ? `<div class="sub-bal">Sub: ${escapeLedgerHtml(formatCurrency(l.subAccountRunningBalance))}</div>`
                      : ''
                  }
                </td>
              </tr>
            `;
          })
          .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Customer Khata Ledger - ${escapeLedgerHtml(displayName)}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 12mm;
      @bottom-right {
        content: "Page " counter(page) " of " counter(pages);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
        font-size: 9px;
        color: #64748b;
      }
    }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      color: #0f172a;
      margin: 0;
      padding: 0;
      font-size: 10.5px;
      line-height: 1.38;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .header {
      border-bottom: 2px solid #071F49;
      padding-bottom: 9px;
      margin-bottom: 10px;
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      gap: 12px;
    }
    .brand h1 {
      margin: 0;
      font-size: 18px;
      font-weight: 800;
      color: #071F49;
      letter-spacing: 0.4px;
    }
    .brand p {
      margin: 2px 0 0;
      font-size: 10.5px;
      color: #475569;
      font-weight: 600;
    }
    .meta-right {
      text-align: right;
      font-size: 9.5px;
      color: #475569;
    }
    .info-box {
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 8px 10px;
      margin-bottom: 10px;
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 6px 12px;
    }
    .info-item span.lbl {
      display: block;
      font-size: 8.5px;
      font-weight: 700;
      text-transform: uppercase;
      color: #64748b;
    }
    .info-item span.val {
      display: block;
      font-size: 10.5px;
      font-weight: 700;
      color: #0f172a;
      word-break: break-word;
    }
    table.ledger-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 12px;
    }
    table.ledger-table thead {
      display: table-header-group;
    }
    table.ledger-table tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    table.ledger-table th,
    table.ledger-table td {
      border: 1px solid #cbd5e1;
      padding: 5px 6px;
      text-align: left;
      vertical-align: top;
    }
    table.ledger-table th {
      background: #071F49;
      color: #ffffff;
      font-size: 9.5px;
      font-weight: 700;
      text-transform: uppercase;
    }
    table.ledger-table th.num,
    table.ledger-table td.num {
      text-align: right;
      white-space: nowrap;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-variant-numeric: tabular-nums;
    }
    td.date-col { width: 15%; white-space: nowrap; }
    td.ref-col { width: 17%; }
    td.desc-col { width: 32%; word-break: break-word; }
    td.debit { width: 12%; color: #b91c1c; font-weight: 700; }
    td.credit { width: 12%; color: #047857; font-weight: 700; }
    td.bal { width: 12%; color: #0f172a; }
    .bold { font-weight: 700; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .sub-meta {
      font-size: 8.5px;
      color: #64748b;
      font-weight: 400;
      margin-top: 1px;
    }
    .sub-tag {
      display: inline-block;
      margin-top: 2px;
      padding: 1px 5px;
      background: #eff6ff;
      border: 1px solid #bfdbfe;
      border-radius: 3px;
      font-size: 8.5px;
      font-weight: 600;
      color: #1e3a8a;
    }
    .sub-bal {
      font-size: 8.5px;
      font-weight: 600;
      color: #1e40af;
      margin-top: 1px;
    }
    .empty-cell {
      text-align: center !important;
      padding: 18px !important;
      color: #64748b;
    }
    .final-summary-wrap {
      break-inside: avoid;
      page-break-inside: avoid;
      margin-top: 8px;
      display: flex;
      justify-content: flex-end;
    }
    table.summary-table {
      width: 56%;
      min-width: 280px;
      border-collapse: collapse;
    }
    table.summary-table th,
    table.summary-table td {
      border: 1px solid #cbd5e1;
      padding: 6px 8px;
    }
    table.summary-table th {
      background: #f1f5f9;
      color: #071F49;
      font-size: 10px;
      text-align: left;
      font-weight: 700;
    }
    table.summary-table td {
      text-align: right;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-variant-numeric: tabular-nums;
      font-weight: 700;
      font-size: 11px;
    }
    table.summary-table td.debit-sum { color: #b91c1c; }
    table.summary-table td.credit-sum { color: #047857; }
    table.summary-table tr.final-row th,
    table.summary-table tr.final-row td {
      background: #eff6ff;
      color: #071F49;
      font-weight: 800;
      font-size: 12px;
      border-top: 2px solid #071F49;
    }
    .footer-note {
      margin-top: 14px;
      font-size: 9px;
      color: #64748b;
      border-top: 1px solid #e2e8f0;
      padding-top: 6px;
      display: flex;
      justify-content: space-between;
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="brand">
      <h1>SADIQ BOOK AGENCY</h1>
      <p>Customer Khata Statement &amp; Double-Entry Ledger</p>
    </div>
    <div class="meta-right">
      <div><strong>Printed:</strong> ${escapeLedgerHtml(printedAtLabel)}</div>
      <div><strong>Entries:</strong> ${summary.entryCount}</div>
    </div>
  </div>

  <div class="info-box">
    <div class="info-item">
      <span class="lbl">Customer Name</span>
      <span class="val">${escapeLedgerHtml(displayName)}${contactName ? ` (${escapeLedgerHtml(contactName)})` : ''}</span>
    </div>
    <div class="info-item">
      <span class="lbl">Customer ID / Contact</span>
      <span class="val">${escapeLedgerHtml(customer.id)}${customer.phone ? ` • ${escapeLedgerHtml(customer.phone)}` : ''}</span>
    </div>
    <div class="info-item">
      <span class="lbl">Ledger Period</span>
      <span class="val">${escapeLedgerHtml(summary.periodLabel)}</span>
    </div>
    <div class="info-item">
      <span class="lbl">Account Scope</span>
      <span class="val">${escapeLedgerHtml(scopeLabel)}</span>
    </div>
    <div class="info-item">
      <span class="lbl">Current Balance Status</span>
      <span class="val">${escapeLedgerHtml(balanceStatusLabel)}</span>
    </div>
    ${
      customer.address
        ? `<div class="info-item"><span class="lbl">Address</span><span class="val">${escapeLedgerHtml(customer.address)}</span></div>`
        : activeSubSummary
          ? `<div class="info-item"><span class="lbl">Sub-Shop Payments Credited</span><span class="val">${escapeLedgerHtml(formatCurrency(activeSubSummary.totalPaymentsReceived))}</span></div>`
          : `<div class="info-item"><span class="lbl">Credit Limit</span><span class="val">${escapeLedgerHtml(formatCurrency(customer.creditLimit || 0))}</span></div>`
    }
  </div>

  <table class="ledger-table">
    <thead>
      <tr>
        <th>Date &amp; Time</th>
        <th>Voucher / Ref #</th>
        <th>Description / Remarks</th>
        <th class="num">Debit (Invoice)</th>
        <th class="num">Credit (Payment)</th>
        <th class="num">Balance</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>

  <div class="final-summary-wrap">
    <table class="summary-table">
      <tbody>
        <tr>
          <th>Total Ledger Entries</th>
          <td>${summary.entryCount.toLocaleString()}</td>
        </tr>
        <tr>
          <th>Total Debit (Invoices / Charges)</th>
          <td class="debit-sum">${escapeLedgerHtml(formatCurrency(summary.totalDebit))}</td>
        </tr>
        <tr>
          <th>Total Credit (Payments / Adjustments)</th>
          <td class="credit-sum">${escapeLedgerHtml(formatCurrency(summary.totalCredit))}</td>
        </tr>
        <tr class="final-row">
          <th>Final Outstanding Balance</th>
          <td>${escapeLedgerHtml(formatCurrency(summary.finalOutstandingBalance))}</td>
        </tr>
      </tbody>
    </table>
  </div>

  <div class="footer-note">
    <span>Sadiq Book Agency • Udyana Market, Mingora Swat</span>
    <span>Customer Khata Ledger (A4 Format)</span>
  </div>
</body>
</html>`;
};
