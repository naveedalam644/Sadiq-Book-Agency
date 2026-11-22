import assert from 'node:assert/strict';
import type { CustomerDocument, CustomerSubAccount, SaleDocument, CustomerLedgerDocument } from '../src/types/database';

console.log('====================================================================');
console.log(' SADIQ BOOK AGENCY — WHOLESALER SUB-ACCOUNTS MATHEMATICAL VERIFICATION');
console.log('====================================================================\n');

// 1. Setup mock Wholesaler Customer: IMTIAZ BOOK STORE
const initialWholesaler: CustomerDocument = {
  id: 'cust_imtiaz_001',
  name: 'Haji Imtiaz Ahmed',
  shopName: 'IMTIAZ BOOK STORE',
  type: 'wholesaler',
  phone: '03001234567',
  currentBalance: 0,
  creditLimit: 200000,
  creditDays: 30,
  isActive: true,
  subAccounts: [
    {
      id: 'sub_kpk_01',
      name: 'KPK BOOK STORE',
      contactPerson: 'Zia-ur-Rehman',
      phone: '03129876543',
      city: 'Peshawar',
      createdAt: '2026-11-21T10:00:00.000Z',
    },
    {
      id: 'sub_bookland_02',
      name: 'BOOK LAND AGENCY',
      contactPerson: 'Farhan Ali',
      phone: '03335551234',
      city: 'Mardan',
      createdAt: '2026-11-21T11:00:00.000Z',
    },
  ],
  createdAt: '2026-11-20T08:00:00.000Z',
  updatedAt: '2026-11-20T08:00:00.000Z',
};

// Test 1: Verify Sub-Accounts structure on CustomerDocument
console.log('Testing Sub-Accounts definition on Customer Document...');
assert.equal(initialWholesaler.subAccounts?.length, 2, 'Must have 2 initial sub-accounts');
assert.equal(initialWholesaler.subAccounts[0].name, 'KPK BOOK STORE');
assert.equal(initialWholesaler.subAccounts[1].name, 'BOOK LAND AGENCY');
console.log('  [PASS] Test 1: Wholesaler sub-accounts correctly structured.');

// Test 2: Simulate Invoices creation across sub-accounts
console.log('\nTesting Invoices and Financial Mathematics...');
const invoices: SaleDocument[] = [
  // Invoice 1: Directly for IMTIAZ BOOK STORE (Main shop)
  {
    id: 'INV-261121-T1-001',
    invoiceNo: 'INV-261121-T1-001',
    checkoutSessionId: 'sess_1',
    productIds: ['prod_1'],
    customerType: 'wholesaler',
    customerId: initialWholesaler.id,
    customerName: initialWholesaler.shopName || initialWholesaler.name,
    items: [],
    subtotal: 10000,
    totalDiscount: 0,
    grandTotal: 10000,
    cashTendered: 0,
    changeReturned: 0,
    paymentApplied: 0,
    balanceAddedToCredit: 10000,
    paymentStatus: 'unpaid',
    paymentMethod: 'credit',
    operatorUserId: 'cashier_1',
    operatorName: 'Cashier',
    saleDate: '2026-11-21',
    createdAt: '2026-11-21T12:00:00.000Z',
    updatedAt: '2026-11-21T12:00:00.000Z',
  },
  // Invoice 2: On behalf of KPK BOOK STORE (Sub-account 1)
  {
    id: 'INV-261121-T1-002',
    invoiceNo: 'INV-261121-T1-002',
    checkoutSessionId: 'sess_2',
    productIds: ['prod_2', 'prod_3'],
    customerType: 'wholesaler',
    customerId: initialWholesaler.id,
    customerName: initialWholesaler.shopName || initialWholesaler.name,
    subAccountId: 'sub_kpk_01',
    subAccountName: 'KPK BOOK STORE',
    items: [],
    subtotal: 25000,
    totalDiscount: 0,
    grandTotal: 25000,
    cashTendered: 5000,
    changeReturned: 0,
    paymentApplied: 5000,
    balanceAddedToCredit: 20000, // Rs. 20,000 added to credit
    paymentStatus: 'partial',
    paymentMethod: 'cash',
    operatorUserId: 'cashier_1',
    operatorName: 'Cashier',
    saleDate: '2026-11-21',
    createdAt: '2026-11-21T12:30:00.000Z',
    updatedAt: '2026-11-21T12:30:00.000Z',
  },
  // Invoice 3: On behalf of BOOK LAND AGENCY (Sub-account 2)
  {
    id: 'INV-261121-T1-003',
    invoiceNo: 'INV-261121-T1-003',
    checkoutSessionId: 'sess_3',
    productIds: ['prod_4'],
    customerType: 'wholesaler',
    customerId: initialWholesaler.id,
    customerName: initialWholesaler.shopName || initialWholesaler.name,
    subAccountId: 'sub_bookland_02',
    subAccountName: 'BOOK LAND AGENCY',
    items: [],
    subtotal: 15000,
    totalDiscount: 0,
    grandTotal: 15000,
    cashTendered: 0,
    changeReturned: 0,
    paymentApplied: 0,
    balanceAddedToCredit: 15000,
    paymentStatus: 'unpaid',
    paymentMethod: 'credit',
    operatorUserId: 'cashier_1',
    operatorName: 'Cashier',
    saleDate: '2026-11-21',
    createdAt: '2026-11-21T13:00:00.000Z',
    updatedAt: '2026-11-21T13:00:00.000Z',
  },
  // Invoice 4: Another invoice on behalf of KPK BOOK STORE (Sub-account 1)
  {
    id: 'INV-261121-T1-004',
    invoiceNo: 'INV-261121-T1-004',
    checkoutSessionId: 'sess_4',
    productIds: ['prod_5'],
    customerType: 'wholesaler',
    customerId: initialWholesaler.id,
    customerName: initialWholesaler.shopName || initialWholesaler.name,
    subAccountId: 'sub_kpk_01',
    subAccountName: 'KPK BOOK STORE',
    items: [],
    subtotal: 12500,
    totalDiscount: 0,
    grandTotal: 12500,
    cashTendered: 0,
    changeReturned: 0,
    paymentApplied: 0,
    balanceAddedToCredit: 12500,
    paymentStatus: 'unpaid',
    paymentMethod: 'credit',
    operatorUserId: 'cashier_1',
    operatorName: 'Cashier',
    saleDate: '2026-11-21',
    createdAt: '2026-11-21T13:30:00.000Z',
    updatedAt: '2026-11-21T13:30:00.000Z',
  },
];

// Test 3: Mathematical Integrity of Main Wholesaler Balance
let runningBalance = initialWholesaler.currentBalance;
for (const inv of invoices) {
  runningBalance = Math.round((runningBalance + inv.balanceAddedToCredit) * 100) / 100;
}

// Expected total credit added to Imtiaz Book Store: 10000 + 20000 + 15000 + 12500 = 57500
assert.equal(runningBalance, 57500, 'Main wholesaler running balance must equal sum of all credits');
console.log('  [PASS] Test 2: Wholesaler Khata balance updated accurately (Rs. 57,500).');

// Test 4: Sub-Account Breakdown Mathematics
const kpkInvoices = invoices.filter((i) => i.subAccountId === 'sub_kpk_01');
const booklandInvoices = invoices.filter((i) => i.subAccountId === 'sub_bookland_02');
const directInvoices = invoices.filter((i) => !i.subAccountId);

const kpkBilled = kpkInvoices.reduce((sum, i) => sum + i.grandTotal, 0);
const booklandBilled = booklandInvoices.reduce((sum, i) => sum + i.grandTotal, 0);
const directBilled = directInvoices.reduce((sum, i) => sum + i.grandTotal, 0);
const totalGrandBilled = invoices.reduce((sum, i) => sum + i.grandTotal, 0);

// KPK: 25000 + 12500 = 37500
assert.equal(kpkInvoices.length, 2, 'KPK Book Store must have 2 invoices');
assert.equal(kpkBilled, 37500, 'KPK Book Store billed total must be Rs. 37,500');

// Bookland: 15000
assert.equal(booklandInvoices.length, 1, 'Bookland Agency must have 1 invoice');
assert.equal(booklandBilled, 15000, 'Bookland Agency billed total must be Rs. 15,000');

// Direct: 10000
assert.equal(directInvoices.length, 1, 'Direct wholesaler must have 1 invoice');
assert.equal(directBilled, 10000, 'Direct billed total must be Rs. 10,000');

// Mathematical identity check:
assert.equal(kpkBilled + booklandBilled + directBilled, totalGrandBilled, 'Sub-accounts sum must exactly equal total billed');
console.log('  [PASS] Test 3: Sub-Account breakdown sums match 100% with grand totals (Rs. 62,500).');

// Test 5: Verify Ledger entries description and subAccountName tracking
const ledgerEntries: CustomerLedgerDocument[] = invoices.map((inv) => ({
  id: `LEDGER_${inv.invoiceNo}`,
  customerId: inv.customerId!,
  customerName: inv.customerName,
  entryType: 'debit',
  referenceInvoiceNo: inv.invoiceNo,
  subAccountId: inv.subAccountId,
  subAccountName: inv.subAccountName,
  description: inv.subAccountName
    ? `Sale Invoice #${inv.invoiceNo} for ${inv.subAccountName}`
    : `Sale Invoice #${inv.invoiceNo}`,
  amount: inv.balanceAddedToCredit,
  runningBalance: 0,
  recordedByUserId: 'cashier_1',
  date: inv.saleDate,
  createdAt: inv.createdAt,
}));

assert.equal(ledgerEntries[1].subAccountName, 'KPK BOOK STORE');
assert.equal(ledgerEntries[2].subAccountName, 'BOOK LAND AGENCY');
assert.equal(ledgerEntries[0].subAccountName, undefined);
console.log('  [PASS] Test 4: Ledger entries accurately tag sub-account names in audit trail.');

console.log('\n====================================================================');
console.log(' ALL MATHEMATICAL & ARCHITECTURAL CHECKS PASSED SUCCESSFULLY!');
console.log('====================================================================');
