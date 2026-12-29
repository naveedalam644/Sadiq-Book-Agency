import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CustomerDocument,
  CustomerLedgerDocument,
  CustomerSubAccount,
} from '../src/types/database';
import {
  buildCustomerLedgerPrintHtml,
  computeCustomerLedgerPrintSummary,
} from '../src/utils/customerLedgerPrintHelpers.ts';

console.log('Running Customer Ledger A4 Print Verification Suite...');

const sampleCustomer: CustomerDocument = {
  id: 'cust_happy_home',
  name: 'Haji Aslam',
  shopName: 'Happy Home School Khwazakhela',
  type: 'wholesaler',
  phone: '0345-1234567',
  address: 'Main Bazar Khwazakhela, Swat',
  creditLimit: 500000,
  currentBalance: 194250.9,
  isActive: true,
  createdAt: '2026-12-01T08:00:00.000Z',
  updatedAt: '2026-12-28T15:00:00.000Z',
};

const sampleEntries: CustomerLedgerDocument[] = [
  {
    id: 'led_3',
    customerId: sampleCustomer.id,
    customerName: sampleCustomer.shopName!,
    date: '2026-12-28',
    entryType: 'credit',
    amount: 8728.1,
    runningBalance: 194250.9,
    description: 'Extra Discount Adjustment EXD-20261228-3104 (Moon Light)',
    referenceReceiptNo: 'EXD-20261228-3104',
    recordedByUserId: 'admin',
    createdAt: '2026-12-28T15:00:00.000Z',
  },
  {
    id: 'led_2',
    customerId: sampleCustomer.id,
    customerName: sampleCustomer.shopName!,
    date: '2026-12-22',
    entryType: 'credit',
    amount: 50000,
    runningBalance: 202979,
    description: 'Cash Receipt at Counter',
    referenceReceiptNo: 'VOUCH-01',
    paymentId: 'PAY_001',
    recordedByUserId: 'admin',
    createdAt: '2026-12-22T11:30:00.000Z',
  },
  {
    id: 'led_1',
    customerId: sampleCustomer.id,
    customerName: sampleCustomer.shopName!,
    date: '2026-12-20',
    entryType: 'debit',
    amount: 252979,
    runningBalance: 252979,
    description: 'Credit Sale Invoice #INV-201',
    referenceInvoiceNo: 'INV-201',
    recordedByUserId: 'admin',
    createdAt: '2026-12-20T10:15:00.000Z',
  },
];

// 1. Summary computation matches Debit, Credit, Final Outstanding Balance, and Period
{
  const summary = computeCustomerLedgerPrintSummary({
    entries: sampleEntries,
    finalOutstandingBalance: sampleCustomer.currentBalance,
  });

  assert.equal(summary.entryCount, 3);
  assert.equal(summary.totalDebit, 252979);
  assert.equal(summary.totalCredit, 58728.1);
  assert.equal(summary.finalOutstandingBalance, 194250.9);
  assert.equal(summary.periodLabel, '20/12/2026 to 28/12/2026');
  console.log('PASS [1] Ledger print summary computes exact Debit, Credit, Period, and Final Balance');
}

// 2. HTML layout contains A4 rules, repeating thead, all transaction details, and bottom summary
{
  const html = buildCustomerLedgerPrintHtml({
    customer: sampleCustomer,
    entries: sampleEntries,
    finalOutstandingBalance: sampleCustomer.currentBalance,
    printedAtLabel: '29/12/2026, 07:10 PM',
  });

  assert.ok(html.includes('size: A4 portrait'), 'Must configure A4 portrait paper size');
  assert.ok(html.includes('display: table-header-group'), 'Must repeat table headers across pages');
  assert.ok(html.includes('counter(page)'), 'Must include page numbering');
  assert.ok(html.includes('Happy Home School Khwazakhela'), 'Must show shop/customer name');
  assert.ok(html.includes('0345-1234567'), 'Must show customer phone');
  assert.ok(html.includes('cust_happy_home'), 'Must show customer ID');
  assert.ok(html.includes('INV-201'), 'Must include invoice ref');
  assert.ok(html.includes('PayID: PAY_001'), 'Must preserve paymentId');
  assert.ok(html.includes('PKR 252,979'), 'Must render total debit');
  assert.ok(html.includes('PKR 58,728.1'), 'Must render total credit');
  assert.ok(html.includes('PKR 194,250.9'), 'Must render final outstanding balance');

  // Verify final summary appears strictly AFTER </table> (end of ledger, not repeated per page)
  const tableEndIdx = html.indexOf('</table>');
  const finalSummaryIdx = html.indexOf('Final Outstanding Balance');
  assert.ok(tableEndIdx > 0 && finalSummaryIdx > tableEndIdx, 'Final summary must follow all transactions after </table>');
  console.log('PASS [2] A4 HTML includes repeating headers, full details, and bottom-only final summary');
}

// 3. Multi-page large ledger renders all transactions without truncation
{
  const manyEntries: CustomerLedgerDocument[] = Array.from({ length: 65 }, (_, i) => ({
    id: `led_many_${i + 1}`,
    customerId: sampleCustomer.id,
    customerName: sampleCustomer.shopName!,
    date: '2026-12-15',
    entryType: i % 2 === 0 ? 'debit' : 'credit',
    amount: 1000,
    runningBalance: (i + 1) * 100,
    description: `Ledger Entry Row #${i + 1}`,
    referenceInvoiceNo: `REF-${i + 1}`,
    recordedByUserId: 'admin',
    createdAt: '2026-12-15T10:00:00.000Z',
  }));

  const html = buildCustomerLedgerPrintHtml({
    customer: sampleCustomer,
    entries: manyEntries,
    finalOutstandingBalance: 6500,
    printedAtLabel: '29/12/2026, 07:10 PM',
  });

  for (let i = 1; i <= 65; i++) {
    assert.ok(html.includes(`Ledger Entry Row #${i}`), `Missing transaction row #${i}`);
  }
  assert.ok(html.includes('65'), 'Must display entry count 65');
  console.log('PASS [3] Multi-page 65-entry ledger preserves every transaction');
}

// 4. Sub-Shop filtered ledger & empty ledger handling + XSS escaping
{
  const sub: CustomerSubAccount = {
    id: 'sub_1',
    name: 'Sub-Shop <Branch & Co>',
    createdAt: '2026-12-01',
  };
  const subEntries: CustomerLedgerDocument[] = [
    {
      ...sampleEntries[0],
      subAccountId: sub.id,
      subAccountName: sub.name,
      subAccountRunningBalance: 45000,
    },
  ];
  const htmlSub = buildCustomerLedgerPrintHtml({
    customer: sampleCustomer,
    entries: subEntries,
    finalOutstandingBalance: 45000,
    activeSubAccount: sub,
    activeSubSummary: {
      subAccountId: sub.id,
      subAccountName: sub.name,
      totalBilled: 53728.1,
      totalPaymentsReceived: 8728.1,
      remainingDebt: 45000,
      invoiceCount: 1,
    },
    printedAtLabel: '29/12/2026, 07:10 PM',
  });

  assert.ok(htmlSub.includes('Sub-Shop &lt;Branch &amp; Co&gt;'), 'Must safely escape HTML characters');
  assert.ok(htmlSub.includes('Sub: PKR 45,000'), 'Must render subAccountRunningBalance');
  assert.ok(htmlSub.includes('PKR 45,000'), 'Must render sub-shop remaining balance');

  const htmlEmpty = buildCustomerLedgerPrintHtml({
    customer: sampleCustomer,
    entries: [],
    finalOutstandingBalance: 0,
    printedAtLabel: '29/12/2026, 07:10 PM',
  });
  assert.ok(htmlEmpty.includes('No ledger transactions recorded for this view.'));
  assert.ok(htmlEmpty.includes('Account Settled'));
  console.log('PASS [4] Sub-shop scope, empty state, and HTML escaping verified');
}

// 5. CustomerDetailModal Print button wiring check
{
  const modalSrc = fs.readFileSync(
    path.resolve('src/components/customers/CustomerDetailModal.tsx'),
    'utf8'
  );
  assert.ok(
    modalSrc.includes('buildCustomerLedgerPrintHtml') &&
      modalSrc.includes('handlePrintCustomerLedger') &&
      modalSrc.includes('handlePrintCustomerLedger(visibleLedgerEntries, activeSub, activeSubSummary)'),
    'CustomerDetailModal Ledger tab must include Print button wired to buildCustomerLedgerPrintHtml'
  );
  console.log('PASS [5] CustomerDetailModal Print button wiring verified');
}

console.log('ALL 5 CUSTOMER LEDGER A4 PRINT CHECKS PASSED!');
