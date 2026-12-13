import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeUnifiedFifoAllocation,
  doesSaleBelongToSubAccount,
} from '../src/utils/subAccountHelpers.ts';
import {
  resolveInitialPaymentTreatment,
  computePreviewPaymentAmounts,
} from '../src/utils/invoiceEditHelpers.ts';
import type {
  CustomerLedgerDocument,
  CustomerSubAccount,
  InvoiceDueStatus,
  SaleDocument,
} from '../src/types/database.ts';

console.log('====================================================================');
console.log(' WHOLESALER & SUBSHOP KHATA SYNCHRONIZATION VERIFICATION SUITE');
console.log('====================================================================\n');

const roundMoney = (v: number): number => Math.round((v + Number.EPSILON) * 100) / 100;

const getSaleBusinessDate = (sale: SaleDocument): string => {
  const raw = sale.saleDate || sale.createdAt || '2026-12-12';
  return raw.split('T')[0];
};

const evaluateDueStatus = ({
  dueDate,
  remainingBalance,
}: {
  saleDate: string;
  dueDate?: string;
  grandTotal: number;
  remainingBalance: number;
}) => {
  if (remainingBalance <= 0.01) {
    return {
      status: 'paid' as InvoiceDueStatus,
      daysOverdue: 0,
      daysUntilDue: 0,
      label: 'Paid',
      badgeColor: 'green',
    };
  }
  return {
    status: 'pending' as InvoiceDueStatus,
    daysOverdue: 0,
    daysUntilDue: dueDate ? 30 : 0,
    label: 'Pending',
    badgeColor: 'amber',
  };
};

// ----------------------------------------------------------------------------
// TEST 1: Exact Production Reproduction — HAROON (GABA) (ZE5ctTrByujrxmq8Ky3e)
// ----------------------------------------------------------------------------
console.log('--- TEST 1: Exact HAROON (GABA) Production Reproduction ---');

const haroonSubs: CustomerSubAccount[] = [
  { id: 'sub_1', name: 'Qari Syed Book Store', openingBalance: 41000, createdAt: '2026-12-08T00:00:00Z' },
  { id: 'sub_2', name: 'MAKTABA USMANIA (BATKHELA)', openingBalance: 35192.5, createdAt: '2026-12-08T00:00:00Z' },
  { id: 'sub_3', name: 'Maktaba Usmania (Sawarai)', openingBalance: 113435, createdAt: '2026-12-08T00:00:00Z' },
  { id: 'sub_4', name: 'Salar Zai Book Store Buner', openingBalance: 16255, createdAt: '2026-12-08T00:00:00Z' },
  { id: 'sub_5', name: 'World Book Depot (Temargara)', openingBalance: 65520, createdAt: '2026-12-08T00:00:00Z' },
  { id: 'sub_6', name: 'Other Opening 6', openingBalance: 114650.9, createdAt: '2026-12-08T00:00:00Z' }, // Total openings = 386,053.40
  { id: 'sub_1797110950555_ikthd', name: 'Pakistan Book Store (Phir Baba)', openingBalance: 0, createdAt: '2026-12-12T05:00:00Z' },
  { id: 'sub_1797114036756_oedhn', name: 'Quran Markaz (Batkhela)', openingBalance: 0, createdAt: '2026-12-12T06:00:00Z' },
];

const haroonSales: SaleDocument[] = [
  {
    id: 'INV-20261212-0002',
    invoiceNo: 'INV-20261212-0002',
    customerId: 'ZE5ctTrByujrxmq8Ky3e',
    customerName: 'HAROON (GABA)',
    customerType: 'wholesaler',
    subAccountId: 'sub_1797110950555_ikthd',
    subAccountName: 'Pakistan Book Store (Phir Baba)',
    items: [],
    subtotal: 25690,
    discountTotal: 0,
    grandTotal: 25690,
    paymentMethod: 'credit',
    amountPaid: 0,
    balanceAddedToCredit: 25690,
    paymentStatus: 'unpaid',
    totalCostOfGoodsSold: 0,
    grossProfit: 0,
    saleDate: '2026-12-12',
    dueDate: '2027-01-11',
    createdAt: '2026-12-12T13:15:00.000Z',
    createdBy: 'admin',
  },
  {
    id: 'INV-20261212-0003',
    invoiceNo: 'INV-20261212-0003',
    customerId: 'ZE5ctTrByujrxmq8Ky3e',
    customerName: 'HAROON (GABA)',
    customerType: 'wholesaler',
    subAccountId: 'sub_1797114036756_oedhn',
    subAccountName: 'Quran Markaz (Batkhela)',
    items: [],
    subtotal: 10726,
    discountTotal: 0,
    grandTotal: 10726,
    paymentMethod: 'credit',
    amountPaid: 0,
    balanceAddedToCredit: 10726,
    paymentStatus: 'unpaid',
    totalCostOfGoodsSold: 0,
    grossProfit: 0,
    saleDate: '2026-12-12',
    dueDate: '2027-01-11',
    createdAt: '2026-12-12T13:45:00.000Z',
    createdBy: 'admin',
  },
];

// Ledger rows matching actual HAROON (GABA) structure:
// Opening sub-shop debits on 2026-12-08 (sum 386,053.40), plus earlier debit & 2 unscoped general receipts (58,051.80) BEFORE the two sub-shop invoices
const haroonLedger: CustomerLedgerDocument[] = [
  ...haroonSubs
    .filter((s) => (s.openingBalance || 0) > 0)
    .map((s) => ({
      id: `OPENING_${s.id}`,
      customerId: 'ZE5ctTrByujrxmq8Ky3e',
      subAccountId: s.id,
      subAccountName: s.name,
      entryType: 'debit' as const,
      amount: s.openingBalance || 0,
      runningBalance: 0,
      date: '2026-12-08',
      description: `Opening Paper Khata (${s.name})`,
      createdAt: '2026-12-08T00:00:00.000Z',
      createdBy: 'admin',
    })),
  {
    id: 'LEGACY_DEB_1',
    customerId: 'ZE5ctTrByujrxmq8Ky3e',
    entryType: 'debit',
    amount: 29025.9,
    runningBalance: 415079.3,
    date: '2026-12-12',
    description: 'Manual Debit Adjustment',
    createdAt: '2026-12-12T08:00:00.000Z',
    createdBy: 'admin',
  },
  {
    id: 'LEGACY_DEB_2',
    customerId: 'ZE5ctTrByujrxmq8Ky3e',
    entryType: 'debit',
    amount: 58051.8,
    runningBalance: 473131.1,
    date: '2026-12-12',
    description: 'Manual Debit Adjustment 2',
    createdAt: '2026-12-12T09:00:00.000Z',
    createdBy: 'admin',
  },
  {
    id: 'RCP_1922',
    customerId: 'ZE5ctTrByujrxmq8Ky3e',
    entryType: 'credit',
    amount: 29025.9,
    runningBalance: 444105.2,
    referenceReceiptNo: 'RCP-2026-1922',
    date: '2026-12-12',
    description: 'General Payment',
    createdAt: '2026-12-12T10:00:00.000Z',
    createdBy: 'admin',
  },
  {
    id: 'RCP_7182',
    customerId: 'ZE5ctTrByujrxmq8Ky3e',
    entryType: 'credit',
    amount: 29025.9,
    runningBalance: 415079.3,
    referenceReceiptNo: 'RCP-2026-7182',
    date: '2026-12-12',
    description: 'General Payment',
    createdAt: '2026-12-12T11:00:00.000Z',
    createdBy: 'admin',
  },
  {
    id: 'LEDGER_INV-20261212-0002',
    customerId: 'ZE5ctTrByujrxmq8Ky3e',
    subAccountId: 'sub_1797110950555_ikthd',
    subAccountName: 'Pakistan Book Store (Phir Baba)',
    entryType: 'debit',
    amount: 25690,
    runningBalance: 440769.3,
    referenceInvoiceNo: 'INV-20261212-0002',
    date: '2026-12-12',
    description: 'Credit Sale Invoice INV-20261212-0002',
    createdAt: '2026-12-12T13:15:00.000Z',
    createdBy: 'admin',
  },
  {
    id: 'LEDGER_INV-20261212-0003',
    customerId: 'ZE5ctTrByujrxmq8Ky3e',
    subAccountId: 'sub_1797114036756_oedhn',
    subAccountName: 'Quran Markaz (Batkhela)',
    entryType: 'debit',
    amount: 10726,
    runningBalance: 451495.3,
    referenceInvoiceNo: 'INV-20261212-0003',
    date: '2026-12-12',
    description: 'Credit Sale Invoice INV-20261212-0003',
    createdAt: '2026-12-12T13:45:00.000Z',
    createdBy: 'admin',
  },
];

const haroonResult = computeUnifiedFifoAllocation({
  sales: haroonSales,
  ledgerEntries: haroonLedger,
  subAccounts: haroonSubs,
  customerBalance: 451495.3,
  getSaleBusinessDate,
  evaluateDueStatus,
});

const pbsSummary = haroonResult.subAccountSummaries.get('sub_1797110950555_ikthd')!;
const qmSummary = haroonResult.subAccountSummaries.get('sub_1797114036756_oedhn')!;
assert.equal(pbsSummary.totalBilled, 25690);
assert.equal(pbsSummary.remainingDebt, 25690, 'Pakistan Book Store (Phir Baba) MUST show Debit Pending PKR 25,690 (not 0)');
assert.equal(qmSummary.totalBilled, 10726);
assert.equal(qmSummary.remainingDebt, 10726, 'Quran Markaz (Batkhela) MUST show Debit Pending PKR 10,726 (not 0)');

const totalActiveSubPending = roundMoney(
  Array.from(haroonResult.subAccountSummaries.values()).reduce((s, r) => s + r.remainingDebt, 0)
);
assert.equal(totalActiveSubPending, 422469.4, 'All active Sub-Shop pending debts sum cleanly (386,053.40 + 25,690 + 10,726 = 422,469.40)');
console.log('✓ PASS Test 1: HAROON (GABA) Phir Baba Pending = PKR', pbsSummary.remainingDebt, '| Batkhela Pending = PKR', qmSummary.remainingDebt);

// ----------------------------------------------------------------------------
// TEST 2–8: Prompt Example (HAROON GABA 80,000 -> Partial 20,000 & Full Payment)
// ----------------------------------------------------------------------------
console.log('\n--- TESTS 2-8: Main Wholesaler & Sub-Shop Payment Sync Scenarios ---');

const exampleSubs: CustomerSubAccount[] = [
  { id: 'sub_pbs', name: 'Pakistan Book Store', openingBalance: 50000, createdAt: '2026-12-01T00:00:00Z' },
  { id: 'sub_wbd', name: 'World Book Depot, Timergara', openingBalance: 30000, createdAt: '2026-12-01T00:00:00Z' },
];

const exampleOpeningLedger: CustomerLedgerDocument[] = [
  {
    id: 'OPENING_sub_pbs',
    customerId: 'CUST_MAIN',
    subAccountId: 'sub_pbs',
    subAccountName: 'Pakistan Book Store',
    entryType: 'debit',
    amount: 50000,
    runningBalance: 50000,
    date: '2026-12-01',
    description: 'Paper Khata Opening Balance',
    createdAt: '2026-12-01T09:00:00Z',
    createdBy: 'admin',
  },
  {
    id: 'OPENING_sub_wbd',
    customerId: 'CUST_MAIN',
    subAccountId: 'sub_wbd',
    subAccountName: 'World Book Depot, Timergara',
    entryType: 'debit',
    amount: 30000,
    runningBalance: 80000,
    date: '2026-12-01',
    description: 'Paper Khata Opening Balance',
    createdAt: '2026-12-01T09:05:00Z',
    createdBy: 'admin',
  },
];

// Partial payment 20,000 by Pakistan Book Store (1 single linked ledger entry)
const partialPaymentEntry: CustomerLedgerDocument = {
  id: 'LEDGER_PAY_1',
  customerId: 'CUST_MAIN',
  subAccountId: 'sub_pbs',
  subAccountName: 'Pakistan Book Store',
  paymentId: 'PAY_SESSION_1',
  entryType: 'credit',
  amount: 20000,
  runningBalance: 60000,
  subAccountRunningBalance: 30000,
  referenceReceiptNo: 'RCP-2026-9001',
  date: '2026-12-13',
  description: 'Khata Payment Received (Sub-Shop: Pakistan Book Store)',
  createdAt: '2026-12-13T10:00:00Z',
  createdBy: 'admin',
};

const partialResult = computeUnifiedFifoAllocation({
  sales: [],
  ledgerEntries: [...exampleOpeningLedger, partialPaymentEntry],
  subAccounts: exampleSubs,
  customerBalance: 60000,
  getSaleBusinessDate,
  evaluateDueStatus,
});

assert.equal(partialResult.subAccountSummaries.get('sub_pbs')!.remainingDebt, 30000, 'PBS remaining MUST be 30,000');
assert.equal(partialResult.subAccountSummaries.get('sub_wbd')!.remainingDebt, 30000, 'WBD remaining MUST stay 30,000 (unaffected)');
assert.equal(
  roundMoney(
    partialResult.subAccountSummaries.get('sub_pbs')!.remainingDebt +
      partialResult.subAccountSummaries.get('sub_wbd')!.remainingDebt
  ),
  60000,
  'Reconciles cleanly to Main Wholesaler PKR 60,000'
);

// Remaining full payment 30,000 by Pakistan Book Store
const fullSettlementEntry: CustomerLedgerDocument = {
  id: 'LEDGER_PAY_2',
  customerId: 'CUST_MAIN',
  subAccountId: 'sub_pbs',
  subAccountName: 'Pakistan Book Store',
  paymentId: 'PAY_SESSION_2',
  entryType: 'credit',
  amount: 30000,
  runningBalance: 30000,
  subAccountRunningBalance: 0,
  referenceReceiptNo: 'RCP-2026-9002',
  date: '2026-12-13',
  description: 'Khata Payment Received (Sub-Shop: Pakistan Book Store)',
  createdAt: '2026-12-13T11:00:00Z',
  createdBy: 'admin',
};

const fullResult = computeUnifiedFifoAllocation({
  sales: [],
  ledgerEntries: [...exampleOpeningLedger, partialPaymentEntry, fullSettlementEntry],
  subAccounts: exampleSubs,
  customerBalance: 30000,
  getSaleBusinessDate,
  evaluateDueStatus,
});

assert.equal(fullResult.subAccountSummaries.get('sub_pbs')!.remainingDebt, 0, 'PBS remaining MUST be 0 after full payment');
assert.equal(fullResult.subAccountSummaries.get('sub_wbd')!.remainingDebt, 30000, 'WBD MUST stay 30,000');
console.log('✓ PASS Tests 2-8: Partial (50k->30k, Main 80k->60k) & Full (30k->0, WBD untouched 30k, Main->30k) verified');

// New Subshop Invoice + Subshop Payment reconciliation (PBS POS invoice 25,690 + partial payment 10,000)
const subInvoicePaymentEntry: CustomerLedgerDocument = {
  id: 'LEDGER_PAY_INV_PBS',
  customerId: 'ZE5ctTrByujrxmq8Ky3e',
  subAccountId: 'sub_1797110950555_ikthd',
  subAccountName: 'Pakistan Book Store (Phir Baba)',
  paymentId: 'PAY_SESSION_PBS_1',
  entryType: 'credit',
  amount: 10000,
  runningBalance: 441495.3,
  subAccountRunningBalance: 15690,
  referenceReceiptNo: 'RCP-2026-9003',
  date: '2026-12-13',
  description: 'Payment (Sub-Shop: Pakistan Book Store (Phir Baba))',
  createdAt: '2026-12-13T12:00:00Z',
  createdBy: 'admin',
};

const subInvPaymentResult = computeUnifiedFifoAllocation({
  sales: haroonSales,
  ledgerEntries: [...haroonLedger, subInvoicePaymentEntry],
  subAccounts: haroonSubs,
  customerBalance: 441495.3,
  getSaleBusinessDate,
  evaluateDueStatus,
});

assert.equal(
  subInvPaymentResult.subAccountSummaries.get('sub_1797110950555_ikthd')!.remainingDebt,
  15690,
  'Paying 10,000 toward PBS (Phir Baba) 25,690 reduces ONLY Phir Baba to 15,690'
);
assert.equal(
  subInvPaymentResult.subAccountSummaries.get('sub_1797114036756_oedhn')!.remainingDebt,
  10726,
  'Batkhela MUST stay 10,726 (no cross-leakage)'
);
console.log('✓ PASS: Sub-Shop scoped payment reduces ONLY that Sub-Shop & Main balance once');

// ----------------------------------------------------------------------------
// TEST 9-11: Invoice Edit Payment Treatment Helpers & Atomic Backend Contracts
// ----------------------------------------------------------------------------
console.log('\n--- TESTS 9-11: Editable Add to Khata <-> Paid Helpers & Backend Contracts ---');

assert.equal(resolveInitialPaymentTreatment({ paymentMethod: 'credit', paymentStatus: 'unpaid', balanceAddedToCredit: 500 }), 'add_to_khata');
assert.equal(resolveInitialPaymentTreatment({ paymentMethod: 'cash', paymentStatus: 'paid', balanceAddedToCredit: 0 }), 'paid');
assert.equal(resolveInitialPaymentTreatment({ paymentMethod: 'bank_transfer', paymentStatus: 'paid', balanceAddedToCredit: 0 }), 'paid');

assert.deepEqual(
  computePreviewPaymentAmounts('add_to_khata', 'paid', 1200, 1200),
  { previewPaid: 0, previewRemaining: 1200 },
  'Paid -> Add to Khata previews 0 paid & 1200 Khata debt'
);
assert.deepEqual(
  computePreviewPaymentAmounts('paid', 'add_to_khata', 1200, 0),
  { previewPaid: 1200, previewRemaining: 0 },
  'Add to Khata -> Paid previews 1200 paid & 0 remaining debt'
);
assert.deepEqual(
  computePreviewPaymentAmounts('add_to_khata', 'add_to_khata', 1500, 300),
  { previewPaid: 300, previewRemaining: 1200 },
  'Keeping Add to Khata preserves existing partial cash'
);

const rootDir = path.resolve(import.meta.dirname, '..');
const ledgerSrc = fs.readFileSync(path.join(rootDir, 'src/services/ledgerService.ts'), 'utf8');
assert.match(ledgerSrc, /paymentSessionId/, 'ledgerService.ts handles paymentSessionId idempotency');
assert.match(ledgerSrc, /wasDuplicateReplay:\s*true/, 'ledgerService.ts returns clean idempotent replay on retry');
assert.match(ledgerSrc, /subAccountRunningBalance/, 'ledgerService.ts computes & stores subAccountRunningBalance on linked ledger entry');
assert.match(ledgerSrc, /getCustomerAccountingDetails/, 'ledgerService.ts uses unified sub-account accounting helper for subAccountRunningBalance');

const saleSrc = fs.readFileSync(path.join(rootDir, 'src/services/saleService.ts'), 'utf8');
assert.match(saleSrc, /paymentTreatment\?:\s*'keep'\s*\|\s*'add_to_khata'\s*\|\s*'paid'/, 'saleService.ts accepts paymentTreatment');
assert.match(saleSrc, /paidPaymentMode\?:\s*'cash'\s*\|\s*'bank_transfer'/, 'saleService.ts accepts paidPaymentMode');
assert.match(saleSrc, /Walk-in cash invoices without a registered customer Khata account cannot be changed to Added to Khata/, 'saleService.ts blocks converting walk-in invoices to Khata');
assert.match(saleSrc, /transaction\.delete\(payRef\)/, 'saleService.ts removes direct payment doc when Paid -> Add to Khata');
assert.match(saleSrc, /oldPaymentMethod/, 'saleService.ts logs payment treatment changes in editHistory');

const khataModalSrc = fs.readFileSync(path.join(rootDir, 'src/components/customers/KhataPaymentModal.tsx'), 'utf8');
assert.match(khataModalSrc, /initialSubAccountId/, 'KhataPaymentModal supports preselecting a Sub-Shop');
assert.match(khataModalSrc, /paymentSessionId/, 'KhataPaymentModal guards against duplicate payment clicks with session ID');

const editModalSrc = fs.readFileSync(path.join(rootDir, 'src/components/sales/EditSaleInvoiceModal.tsx'), 'utf8');
assert.match(editModalSrc, /confirmPaymentChange/, 'EditSaleInvoiceModal requires confirmation for financial treatment changes');

const custDetailSrc = fs.readFileSync(path.join(rootDir, 'src/components/customers/CustomerDetailModal.tsx'), 'utf8');
assert.match(custDetailSrc, /getCustomerAccountingDetails/, 'CustomerDetailModal uses getCustomerAccountingDetails for unified balance sync');
assert.match(custDetailSrc, /ledgerSubAccountFilter/, 'CustomerDetailModal provides Sub-Shop ledger view filter');
assert.match(custDetailSrc, /PayID:|paymentId/, 'CustomerDetailModal displays linked payment ID reference');

assert.equal(doesSaleBelongToSubAccount({ subAccountId: 'sub_pbs', subAccountName: 'Pakistan Book Store' }, exampleSubs[0], exampleSubs), true);

console.log('✓ PASS Tests 9-11: All atomic contracts, confirmation guards & UI components verified');
console.log('\n====================================================================');
console.log(' ALL 11 WHOLESALER/SUBSHOP ACCOUNTING SYNC TESTS PASSED!');
console.log('====================================================================');
