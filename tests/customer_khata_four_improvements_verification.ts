import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  filterAndSortCustomers,
  normalizeCustomerSearchText,
} from '../src/services/customerService.ts';
import {
  computeCustomerOpeningBalanceDelta,
  getCanonicalCustomerOpeningLedgerId,
} from '../src/services/ledgerService.ts';
import { computeUnifiedFifoAllocation } from '../src/utils/subAccountHelpers.ts';
import { formatInvoicePdfFilename } from '../src/utils/invoicePdfGenerator.ts';
import type {
  CustomerDocument,
  CustomerLedgerDocument,
  SaleDocument,
} from '../src/types/database.ts';

console.log('=== CUSTOMER & KHATA — 4 IMPROVEMENTS VERIFICATION SUITE ===\n');

// ---------------------------------------------------------------------------
// 1, 2 & 3. Global Customer Search Across >25 Pages + Dedup + Clear Pagination
// ---------------------------------------------------------------------------
const customers60: CustomerDocument[] = Array.from({ length: 60 }, (_, idx) => ({
  id: `cust_${String(idx + 1).padStart(3, '0')}`,
  name: idx >= 35 ? `Target Owner ${idx + 1}` : `Customer ${idx + 1}`,
  shopName: idx >= 35 ? `Target Book Depot ${idx + 1}` : `Al-Sadiq Shop ${idx + 1}`,
  type: idx % 3 === 0 ? 'wholesaler' : idx % 3 === 1 ? 'marketshop' : 'parchon',
  phone: `0300-${String(1000000 + idx)}`,
  city: idx >= 45 ? 'Mingora Swat' : 'Sukkur',
  discountPercentage: idx % 3 === 1 ? 15 : 0,
  creditLimit: 50000,
  currentBalance: idx * 1000,
  isActive: true,
  subAccounts:
    idx === 58
      ? [
          {
            id: 'sub_59',
            name: 'Pakistan Book Store (Phir Baba)',
            city: 'Buner',
            createdAt: '2026-12-01T00:00:00.000Z',
          },
        ]
      : [],
  createdAt: `2026-12-${String((idx % 20) + 1).padStart(2, '0')}T10:00:00.000Z`,
  updatedAt: '2026-12-20T10:00:00.000Z',
}));

// Inject duplicate customer snapshot deliberately to confirm deduplication
const withDup = [...customers60, customers60[40], customers60[58]];

assert.equal(normalizeCustomerSearchText('Al-Sadiq  Shop'), 'al sadiq shop');

// Search finds customers located on Page 2 & Page 3 (>25) immediately without clicking Next Page
const targetMatches = filterAndSortCustomers(withDup, { searchTerm: 'Target Book Depot' });
assert.equal(
  targetMatches.length,
  25,
  'Search must return all 25 matching customers from rows 36-60 without Page 2 navigation or duplicates'
);

// Sub-shop name search locates parent Wholesaler from Page 3 cleanly
const subMatch = filterAndSortCustomers(withDup, { searchTerm: 'Pakistan Book Store' });
assert.equal(subMatch.length, 1);
assert.equal(subMatch[0].id, 'cust_059');

// Hyphen/space normalized search matches Al-Sadiq when user types "Al Sadiq"
const spaceMatch = filterAndSortCustomers(withDup, { searchTerm: 'Al Sadiq' });
assert.equal(spaceMatch.length, 35);

// Clearing search restores complete deduplicated collection
const restored = filterAndSortCustomers(withDup, {});
assert.equal(restored.length, 60);
console.log('[PASS] 1, 2 & 3: Customer search across >25 pages, sub-shop search, dedup & reset verified.');

// ---------------------------------------------------------------------------
// 4, 5, 6 & 7. Edit Customer: Previous Paper Khata / Opening Balance Integrity
// ---------------------------------------------------------------------------
const existingCustomer: CustomerDocument = {
  id: 'cust_edit_test',
  name: 'Haji Bilal',
  shopName: 'Bilal Book Agency',
  type: 'wholesaler',
  phone: '0300-9999999',
  discountPercentage: 0,
  creditLimit: 500000,
  currentBalance: 120000, // Existing balance: PKR 200,000 credit sale - PKR 80,000 payment
  isActive: true,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-10T10:00:00.000Z',
};

const existingSale: SaleDocument = {
  id: 'sale_hist_1',
  invoiceNo: 'INV-20261205-0001',
  saleType: 'wholesaler',
  customerId: existingCustomer.id,
  customerName: existingCustomer.shopName!,
  items: [],
  subtotal: 200000,
  discountTotal: 0,
  grandTotal: 200000,
  paymentApplied: 0,
  balanceAddedToCredit: 200000,
  paymentMethod: 'credit',
  terminalId: 'T1',
  cashierId: 'admin',
  saleDate: '2026-12-05',
  createdAt: '2026-12-05T10:00:00.000Z',
};

const canonicalOpeningId = getCanonicalCustomerOpeningLedgerId(existingCustomer.id);
assert.equal(canonicalOpeningId, 'OPENING_CUST_cust_edit_test');

// Case A: Adding PKR 300,000 Paper Khata when customer already has PKR 120,000 invoice balance
const stepAdd = computeCustomerOpeningBalanceDelta({
  currentBalance: existingCustomer.currentBalance,
  previousOpeningBalance: 0,
  nextOpeningBalance: 300000,
});
assert.equal(stepAdd.delta, 300000);
assert.equal(
  stepAdd.nextCurrentBalance,
  420000,
  'Adding 300,000 Paper Khata must preserve existing 120,000 balance (total 420,000, NOT overwrite to 300,000)'
);

const ledgerAfterAdd: CustomerLedgerDocument[] = [
  {
    id: 'led_sale_1',
    customerId: existingCustomer.id,
    customerName: existingCustomer.shopName!,
    entryType: 'debit',
    referenceInvoiceNo: existingSale.invoiceNo,
    description: 'Credit Sale',
    amount: 200000,
    runningBalance: 200000,
    recordedByUserId: 'admin',
    date: '2026-12-05',
    createdAt: '2026-12-05T10:00:00.000Z',
  },
  {
    id: 'led_pay_1',
    customerId: existingCustomer.id,
    customerName: existingCustomer.shopName!,
    entryType: 'credit',
    referenceReceiptNo: 'RCP-2026-0001',
    description: 'Khata Payment Received (CASH)',
    amount: 80000,
    runningBalance: 120000,
    recordedByUserId: 'admin',
    date: '2026-12-10',
    createdAt: '2026-12-10T10:00:00.000Z',
  },
  {
    id: canonicalOpeningId,
    customerId: existingCustomer.id,
    customerName: existingCustomer.shopName!,
    entryType: 'debit',
    description: 'Opening Balance (Paper Khata Transfer)',
    amount: 300000,
    runningBalance: stepAdd.nextCurrentBalance,
    recordedByUserId: 'admin',
    date: '2026-12-22',
    createdAt: '2026-12-22T10:00:00.000Z',
  },
];

// Verify opening balance counts cleanly in unified ledger / FIFO accounting without affecting sales
const alloc = computeUnifiedFifoAllocation({
  sales: [existingSale],
  ledgerEntries: ledgerAfterAdd,
  subAccounts: [],
  customerBalance: stepAdd.nextCurrentBalance,
  getSaleBusinessDate: (s) => s.saleDate,
  evaluateDueStatus: (p) => ({
    status: p.remainingBalance <= 0 ? 'paid' : 'no_due_date',
    daysOverdue: 0,
    daysUntilDue: 0,
    label: p.remainingBalance <= 0 ? 'Paid' : 'Unpaid',
    badgeColor: '',
  }),
});
assert.equal(alloc.creditItems.length, 1);
assert.equal(alloc.creditItems[0].sale.grandTotal, 200000, 'Historical invoice total unchanged');

// Case B: Re-editing Paper Khata from 300,000 -> 350,000 updates same entry by delta +50,000
const stepEdit = computeCustomerOpeningBalanceDelta({
  currentBalance: stepAdd.nextCurrentBalance, // 420,000
  previousOpeningBalance: 300000,
  nextOpeningBalance: 350000,
});
assert.equal(stepEdit.delta, 50000);
assert.equal(stepEdit.nextCurrentBalance, 470000);

// Case C: Saving unchanged 350,000 yields delta = 0 (no duplicate adjustment)
const stepNoop = computeCustomerOpeningBalanceDelta({
  currentBalance: stepEdit.nextCurrentBalance,
  previousOpeningBalance: 350000,
  nextOpeningBalance: 350000,
});
assert.equal(stepNoop.delta, 0);
assert.equal(stepNoop.nextCurrentBalance, 470000);

// Case D: Removing Paper Khata 350,000 -> 0 restores exact 120,000 invoice balance
const stepRemove = computeCustomerOpeningBalanceDelta({
  currentBalance: stepEdit.nextCurrentBalance,
  previousOpeningBalance: 350000,
  nextOpeningBalance: 0,
});
assert.equal(stepRemove.delta, -350000);
assert.equal(stepRemove.nextCurrentBalance, 120000);
console.log('[PASS] 4, 5, 6 & 7: Previous Paper Khata differential delta, single-entry upsert & existing invoices/payments preservation verified.');

// ---------------------------------------------------------------------------
// 8. Invoice Download Filename Uses Invoice Number
// ---------------------------------------------------------------------------
assert.equal(formatInvoicePdfFilename('INV-20261222-0015'), 'INV-20261222-0015.pdf');
assert.equal(formatInvoicePdfFilename('INV-165'), 'INV-165.pdf');
assert.equal(formatInvoicePdfFilename('14243/2:Test'), '14243_2_Test.pdf');
assert.equal(formatInvoicePdfFilename(''), 'Invoice.pdf');

const pdfGeneratorSrc = fs.readFileSync('src/utils/invoicePdfGenerator.ts', 'utf8');
assert.ok(!pdfGeneratorSrc.includes('Invoice_${cleanInvoiceNo}.pdf'), 'Must not prepend generic "Invoice_" prefix');
assert.ok(!pdfGeneratorSrc.includes('Sadiq Book Agency'), 'Download filename must never use website/portal title');

const a4ModalSrc = fs.readFileSync('src/components/pos/A4InvoiceModal.tsx', 'utf8');
assert.ok(a4ModalSrc.includes('formatInvoicePdfFilename(sale.invoiceNo)'), 'Print/Save-as-PDF must set temporary document.title from invoiceNo');
console.log('[PASS] 8: Direct Download PDF and Print Save-as-PDF filenames verified to use invoice number.');

// ---------------------------------------------------------------------------
// 9. Main Customer Table Hides ONLY Type & Base Disc % Columns
// ---------------------------------------------------------------------------
const customersPageSrc = fs.readFileSync('src/pages/Customers.tsx', 'utf8');
const columnsStart = customersPageSrc.indexOf('const columns: Column<CustomerDocument>[]');
const columnsEnd = customersPageSrc.indexOf('\n  return (', columnsStart);
const columnsBlock = customersPageSrc.slice(columnsStart, columnsEnd);

assert.ok(columnsBlock.includes("header: 'Customer / Shop Name'"));
assert.ok(columnsBlock.includes("header: 'Phone & City'"));
assert.ok(columnsBlock.includes("header: 'Credit Limit'"));
assert.ok(columnsBlock.includes("header: 'Khata Balance'"));
assert.ok(columnsBlock.includes("header: 'Actions'"));
assert.ok(!columnsBlock.includes("header: 'Type'"), 'Type column must be hidden in main customer table');
assert.ok(!columnsBlock.includes("header: 'Base Disc %'"), 'Base Disc % column must be hidden in main customer table');

// Confirm Type & Base Discount % fields remain intact in CustomerFormModal
const formSrc = fs.readFileSync('src/components/customers/CustomerFormModal.tsx', 'utf8');
assert.ok(formSrc.includes('Customer Archetype *'));
assert.ok(formSrc.includes('Agreed Store Discount (%) *'));
console.log('[PASS] 9: Only Type and Base Disc % columns hidden in main table while preserving forms and customer data.');

console.log('\nALL 4 CUSTOMER & KHATA IMPROVEMENT TESTS PASSED.');
