import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { CustomerSubAccount, SaleDocument } from '../src/types/database.ts';
import {
  doesSaleBelongToSubAccount,
  isSaleAssignedToAnySubAccount,
  buildSettledNonCreditInvoiceItems,
} from '../src/utils/subAccountHelpers.ts';

console.log('--- Starting Sub-Shop Invoice Visibility Verification ---');

const subAccounts: CustomerSubAccount[] = [
  {
    id: 'sub_khyber_new',
    name: 'Khyber Book Seller (Khwazakhela)',
    openingBalance: 0,
    createdAt: '2026-12-09T10:00:00.000Z',
  },
  {
    id: 'sub_idara_01',
    name: 'IDARA TUL QURAN',
    openingBalance: 24045,
    createdAt: '2026-12-08T10:00:00.000Z',
  },
];

const buildSale = (overrides: Partial<SaleDocument>): SaleDocument => ({
  id: 'INV-20261209-0001',
  invoiceNo: 'INV-20261209-0001',
  checkoutSessionId: 'sess_1',
  productIds: ['prod_1'],
  customerType: 'wholesaler',
  customerId: 'cust_1',
  customerName: 'Waheed (AS International)',
  items: [],
  subtotal: 139165,
  totalDiscount: 0,
  grandTotal: 139165,
  cashTendered: 0,
  changeReturned: 0,
  paymentApplied: 0,
  balanceAddedToCredit: 139165,
  paymentStatus: 'unpaid',
  paymentMethod: 'credit',
  operatorUserId: 'admin',
  operatorName: 'Admin',
  saleDate: '2026-12-09',
  createdAt: '2026-12-09T10:05:00.000Z',
  updatedAt: '2026-12-09T10:05:00.000Z',
  ...overrides,
});

// 1. Exact ID match
console.log('Test 1: Exact subAccountId matching...');
const creditSubSale = buildSale({
  subAccountId: 'sub_khyber_new',
  subAccountName: 'Khyber Book Seller (Khwazakhela)',
});
assert.equal(doesSaleBelongToSubAccount(creditSubSale, subAccounts[0], subAccounts), true);
assert.equal(doesSaleBelongToSubAccount(creditSubSale, subAccounts[1], subAccounts), false);
assert.equal(isSaleAssignedToAnySubAccount(creditSubSale, subAccounts), true);
console.log('✓ Test 1 Passed.');

// 2. Fallback name match when sub-account ID changed on the SAME parent customer
console.log('Test 2: Re-added sub-account name fallback matching without cross-leakage...');
const legacySubSaleSameCustomer = buildSale({
  id: 'INV-20261207-0001',
  invoiceNo: 'INV-20261207-0001',
  subAccountId: 'sub_deleted_old_id',
  subAccountName: '  idara tul   quran ',
});
assert.equal(doesSaleBelongToSubAccount(legacySubSaleSameCustomer, subAccounts[1], subAccounts), true);
assert.equal(doesSaleBelongToSubAccount(legacySubSaleSameCustomer, subAccounts[0], subAccounts), false);

// Active ID claimed by subAccounts[0] must NOT cross-match subAccounts[1] even if name matches
const crossClaimSale = buildSale({
  subAccountId: 'sub_khyber_new',
  subAccountName: 'IDARA TUL QURAN',
});
assert.equal(doesSaleBelongToSubAccount(crossClaimSale, subAccounts[1], subAccounts), false);

// Direct main shop invoice stays excluded from sub-shops
const directSale = buildSale({
  id: 'INV-20261209-0002',
  invoiceNo: 'INV-20261209-0002',
});
assert.equal(isSaleAssignedToAnySubAccount(directSale, subAccounts), false);
console.log('✓ Test 2 Passed.');

// 3. Settled cash/bank sub-shop invoices included without inflating Khata debt
console.log('Test 3: Cash/Bank settled sub-shop invoices visibility...');
const cashSubSale = buildSale({
  id: 'INV-20261210-0005',
  invoiceNo: 'INV-20261210-0005',
  subAccountId: 'sub_khyber_new',
  subAccountName: 'Khyber Book Seller (Khwazakhela)',
  grandTotal: 12500,
  cashTendered: 12500,
  paymentApplied: 12500,
  balanceAddedToCredit: 0,
  paymentStatus: 'paid',
  paymentMethod: 'cash',
});
const creditKeys = new Set(['INV-20261209-0001']);
const settledItems = buildSettledNonCreditInvoiceItems([creditSubSale, cashSubSale], creditKeys);
assert.equal(settledItems.length, 1);
assert.equal(settledItems[0].sale.invoiceNo, 'INV-20261210-0005');
assert.equal(settledItems[0].remainingBalance, 0, 'Cash invoice must add 0 to Pending Debt');
assert.equal(settledItems[0].allocatedPayments, 12500);
assert.equal(settledItems[0].dueStatus, 'paid');
console.log('✓ Test 3 Passed.');

// 4. Source code invariants across dueDateService, CustomerDetailModal, SalesHistory, Portal, CustomerService
console.log('Test 4: Verifying codebase invariants...');
const dueDateSrc = fs.readFileSync(path.resolve('src/services/dueDateService.ts'), 'utf8');
const customerDetailSrc = fs.readFileSync(path.resolve('src/components/customers/CustomerDetailModal.tsx'), 'utf8');
const saleHistorySrc = fs.readFileSync(path.resolve('src/services/saleHistoryService.ts'), 'utf8');
const salesHistoryPageSrc = fs.readFileSync(path.resolve('src/pages/SalesHistory.tsx'), 'utf8');
const portalSrc = fs.readFileSync(path.resolve('src/services/customerPortalService.ts'), 'utf8');
const customerServiceSrc = fs.readFileSync(path.resolve('src/services/customerService.ts'), 'utf8');

assert.ok(
  dueDateSrc.includes('fetchAllDocsByCustomerId') &&
    dueDateSrc.includes('buildCustomerInvoiceHistoryItems') &&
    !dueDateSrc.includes("where('customerId', '==', customerId),\n    limit(200)"),
  'dueDateService must paginate >200 customer invoices and include settled non-credit bills'
);
assert.ok(
  customerDetailSrc.includes('doesSaleBelongToSubAccount') &&
    customerDetailSrc.includes('isSaleAssignedToAnySubAccount') &&
    customerDetailSrc.includes("setInvoiceFilter('paid')"),
  'CustomerDetailModal must use shared sub-account matching and smart paid filter switch'
);
assert.ok(
  saleHistorySrc.includes('s.subAccountName && s.subAccountName.toLowerCase().includes(term)') &&
    salesHistoryPageSrc.includes('sale.subAccountName'),
  'SalesHistory service & UI must search and display subAccountName'
);
assert.ok(
  portalSrc.includes('fetchCustomerDocsPaged') &&
    portalSrc.includes('subAccountId: sale.subAccountId'),
  'customerPortalService must paginate >250 invoices and sync sub-shop info'
);
assert.ok(
  customerServiceSrc.includes('Cannot delete') &&
    customerServiceSrc.includes('await deleteDoc(docRef)'),
  'customerService deleteCustomer must block orphaning existing invoices/ledger while preserving deleteDoc path'
);
console.log('✓ Test 4 Passed.');
console.log('\n=== ALL SUB-SHOP INVOICE VISIBILITY VERIFICATION TESTS PASSED! ===');
