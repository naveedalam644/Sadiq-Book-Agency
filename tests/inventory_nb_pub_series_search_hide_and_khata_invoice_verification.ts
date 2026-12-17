import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { computeWholesalerKhataInvoiceSummary } from '../src/utils/khataInvoiceHelpers.ts';
import { matchesProductFilters } from '../src/utils/purchaseFormHelpers.ts';
import { computeUnifiedFifoAllocation } from '../src/utils/subAccountHelpers.ts';
import { generateInvoicePdfRaw } from '../src/utils/invoicePdfGenerator.ts';
import type { CustomerDocument, CustomerLedgerDocument, ProductDocument, SaleDocument } from '../src/types/database';

let passed = 0;
const test = (name: string, fn: () => void) => {
  try {
    fn();
    passed++;
    console.log(`✅ PASS: ${name}`);
  } catch (err) {
    console.error(`❌ FAIL: ${name}`);
    console.error(err);
    process.exit(1);
  }
};

console.log('\n================================================================');
console.log('📋 INVENTORY NB/REG PUB+SERIES, SEARCH-GATED LIST & KHATA INVOICE TEST');
console.log('================================================================\n');

test('1. Notebook & Register Add Publisher & Series and Work With Search & Filters', () => {
  const formSrc = fs
    .readFileSync(path.join(process.cwd(), 'src', 'components', 'inventory', 'ProductFormModal.tsx'), 'utf8')
    .replace(/\r\n/g, '\n');

  // Dropdowns present inside Notebook/Register block and handlePublisherChange resets Series
  const nbSection = formSrc.slice(
    formSrc.indexOf('Notebook & Register Specifications'),
    formSrc.indexOf('Publisher, Series & Class Hierarchy')
  );
  assert.ok(nbSection.includes('onChange={(e) => handlePublisherChange(e.target.value)}'));
  assert.ok(nbSection.includes('onChange={(e) => handleSeriesChange(e.target.value)}'));
  assert.ok(nbSection.includes('publishersList.map'));
  assert.ok(nbSection.includes('seriesList.map'));

  // Payload no longer clears publisher/series for Notebook/Register
  assert.ok(!formSrc.includes('publisherId: isNotebookOrRegister ? undefined'));
  assert.ok(!formSrc.includes('seriesId: isNotebookOrRegister ? undefined'));

  // Synthetic Notebook & Register products match Publisher + Series + Search filters
  const nb = {
    id: 'nb-1',
    sku: 'NB-100',
    title: 'Darsi 100 Sh Copy',
    classification: 'notebook',
    categoryId: 'cat_nb',
    publisherId: 'pub-darsi',
    publisherName: 'Darsi',
    seriesId: 'ser-darsi-gold',
    seriesName: 'Gold Line',
    notebookSheets: '100',
    costPrice: 80,
    retailPrice: 120,
    currentStock: 50,
    lowStockThreshold: 5,
    unit: 'piece',
    isActive: true,
    createdAt: '',
    updatedAt: '',
  } as ProductDocument;

  const reg = {
    ...nb,
    id: 'reg-1',
    sku: 'REG-200',
    title: 'Darsi 200 Sh Register',
    classification: 'register',
    notebookSheets: '200',
  } as ProductDocument;

  assert.equal(matchesProductFilters(nb, { publisherId: 'pub-darsi', seriesId: 'ser-darsi-gold', searchTerm: 'Gold Line' }), true);
  assert.equal(matchesProductFilters(reg, { publisherId: 'pub-darsi', seriesId: 'ser-darsi-gold', searchTerm: 'Register' }), true);
  assert.equal(matchesProductFilters(nb, { publisherId: 'pub-other' }), false);
});

test('2. Inventory Hides Product List Initially & Clears Back to Empty When Search Cleared', () => {
  const invSrc = fs
    .readFileSync(path.join(process.cwd(), 'src', 'pages', 'Inventory.tsx'), 'utf8')
    .replace(/\r\n/g, '\n');

  assert.ok(invSrc.includes('if (isSearching) {'));
  assert.ok(invSrc.includes('setProducts([]);'));
  assert.ok(invSrc.includes('Enter a product name, SKU, or barcode in the search box above to view products.'));
});

test('3. Wholesaler Invoice Displays Previous Khata, Current Bill & Total Khata (Full Credit, Partial, Cash)', () => {
  const fullCredit = computeWholesalerKhataInvoiceSummary({
    customerType: 'wholesaler',
    previousKhataBalance: 300000,
    grandTotal: 50000,
    paymentApplied: 0,
    balanceAddedToCredit: 50000,
  });
  assert.ok(fullCredit);
  assert.equal(fullCredit.previousKhata, 300000);
  assert.equal(fullCredit.currentBill, 50000);
  assert.equal(fullCredit.totalKhata, 350000);

  const partialPaid = computeWholesalerKhataInvoiceSummary({
    customerType: 'wholesaler',
    previousKhataBalance: 300000,
    grandTotal: 50000,
    paymentApplied: 10000,
    balanceAddedToCredit: 40000,
  });
  assert.ok(partialPaid);
  assert.equal(partialPaid.previousKhata, 300000);
  assert.equal(partialPaid.currentBill, 50000);
  assert.equal(partialPaid.paidAmount, 10000);
  assert.equal(partialPaid.totalKhata, 340000);

  const fullPaid = computeWholesalerKhataInvoiceSummary({
    customerType: 'wholesaler',
    previousKhataBalance: 300000,
    grandTotal: 50000,
    paymentApplied: 50000,
    balanceAddedToCredit: 0,
  });
  assert.ok(fullPaid);
  assert.equal(fullPaid.totalKhata, 300000);

  // Parchon must NEVER show Previous/Total Khata block
  assert.equal(
    computeWholesalerKhataInvoiceSummary({
      customerType: 'parchon',
      previousKhataBalance: 0,
      grandTotal: 1500,
      paymentApplied: 1500,
      balanceAddedToCredit: 0,
    }),
    null
  );
});

test('4. Subshop Invoice Calculates Its Own Pre-Invoice Pending Khata Accurately', () => {
  const wholesalerCustomer: CustomerDocument = {
    id: 'cust-wh',
    name: 'HAROON GABA',
    shopName: 'HAROON GABA',
    type: 'wholesaler',
    phone: '03000000000',
    creditLimit: 500000,
    creditDays: 30,
    currentBalance: 80000, // Combined: Sub A (50k) + Sub B (30k)
    isActive: true,
    subAccounts: [
      { id: 'sub-a', name: 'Pakistan Book Store', openingBalance: 0, createdAt: '' },
      { id: 'sub-b', name: 'World Book Depot', openingBalance: 0, createdAt: '' },
    ],
    createdAt: '',
    updatedAt: '',
  };

  const priorSales = [
    {
      id: 'INV-1',
      invoiceNo: 'INV-1',
      customerId: 'cust-wh',
      customerType: 'wholesaler',
      customerName: 'HAROON GABA',
      subAccountId: 'sub-a',
      subAccountName: 'Pakistan Book Store',
      grandTotal: 50000,
      paymentApplied: 0,
      balanceAddedToCredit: 50000,
      paymentMethod: 'credit',
      paymentStatus: 'unpaid',
      saleDate: '2026-12-10',
      items: [],
    },
    {
      id: 'INV-2',
      invoiceNo: 'INV-2',
      customerId: 'cust-wh',
      customerType: 'wholesaler',
      customerName: 'HAROON GABA',
      subAccountId: 'sub-b',
      subAccountName: 'World Book Depot',
      grandTotal: 30000,
      paymentApplied: 0,
      balanceAddedToCredit: 30000,
      paymentMethod: 'credit',
      paymentStatus: 'unpaid',
      saleDate: '2026-12-10',
      items: [],
    },
  ] as unknown as SaleDocument[];

  const ledgerEntries = [] as CustomerLedgerDocument[];
  const { subAccountSummaries } = computeUnifiedFifoAllocation({
    sales: priorSales,
    ledgerEntries,
    subAccounts: wholesalerCustomer.subAccounts || [],
    customerBalance: wholesalerCustomer.currentBalance,
    getSaleBusinessDate: (s) => s.saleDate || '2026-12-10',
    evaluateDueStatus: () => ({
      status: 'pending',
      daysOverdue: 0,
      daysUntilDue: 15,
      label: 'Pending',
      badgeColor: '',
    }),
  });

  const prevSubA = subAccountSummaries.get('sub-a')?.remainingDebt ?? 0;
  assert.equal(prevSubA, 50000, 'Subshop A previous Khata must be PKR 50,000, NOT combined 80,000');

  const subASummary = computeWholesalerKhataInvoiceSummary({
    customerType: 'wholesaler',
    subAccountId: 'sub-a',
    subAccountName: 'Pakistan Book Store',
    previousKhataBalance: prevSubA,
    grandTotal: 20000,
    paymentApplied: 0,
    balanceAddedToCredit: 20000,
  });
  assert.ok(subASummary);
  assert.equal(subASummary.previousKhata, 50000);
  assert.equal(subASummary.currentBill, 20000);
  assert.equal(subASummary.totalKhata, 70000);
});

test('5. A4InvoiceModal, PDF Generator & saleService Integrate Wholesaler/Subshop Khata Summary Safely', () => {
  const wholesalerSale: SaleDocument = {
    id: 'INV-301',
    invoiceNo: 'INV-301',
    checkoutSessionId: 'CS-1',
    productIds: ['p1'],
    customerType: 'wholesaler',
    customerId: 'cust-1',
    customerName: 'Ajmal Book Kabal',
    items: [
      {
        productId: 'p1',
        productName: 'Urdu Book',
        quantity: 10,
        unitPrice: 5000,
        discountRate: 0,
        discountAmount: 0,
        effectivePrice: 5000,
        lineTotal: 50000,
      },
    ],
    subtotal: 50000,
    totalDiscount: 0,
    grandTotal: 50000,
    cashTendered: 0,
    changeReturned: 0,
    paymentApplied: 0,
    balanceAddedToCredit: 50000,
    previousKhataBalance: 300000,
    totalKhataBalance: 350000,
    paymentStatus: 'unpaid',
    paymentMethod: 'credit',
    operatorUserId: 'op',
    operatorName: 'Admin',
    saleDate: '2026-12-17',
    createdAt: '2026-12-17T12:00:00.000Z',
    updatedAt: '2026-12-17T12:00:00.000Z',
  };

  const pdfWholesaler = generateInvoicePdfRaw(wholesalerSale);
  assert.ok(pdfWholesaler.includes('Previous Khata:'));
  assert.ok(pdfWholesaler.includes('Current Bill:'));
  assert.ok(pdfWholesaler.includes('Total Khata:'));
  assert.ok(pdfWholesaler.includes('350,000'));

  const parchonSale: SaleDocument = {
    ...wholesalerSale,
    customerType: 'parchon',
    customerId: '',
    customerName: 'Walk-in Cash',
    previousKhataBalance: undefined,
    totalKhataBalance: undefined,
    paymentApplied: 50000,
    balanceAddedToCredit: 0,
    paymentMethod: 'cash',
    paymentStatus: 'paid',
  };
  const pdfParchon = generateInvoicePdfRaw(parchonSale);
  assert.ok(!pdfParchon.includes('Previous Khata:'));
  assert.ok(!pdfParchon.includes('Total Khata:'));

  const a4Src = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'pos', 'A4InvoiceModal.tsx'), 'utf8');
  assert.ok(a4Src.includes('Previous Khata:'));
  assert.ok(a4Src.includes('Current Bill:'));
  assert.ok(a4Src.includes('Total Khata:'));

  const saleSvcSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'services', 'saleService.ts'), 'utf8');
  assert.ok(saleSvcSrc.includes('previousKhataBalance'));
  assert.ok(saleSvcSrc.includes('totalKhataBalance'));
  assert.ok(saleSvcSrc.includes('computeUnifiedFifoAllocation'));
});

console.log(`\n🎉 ALL 3 IMPROVEMENTS VERIFICATION TESTS PASSED (${passed}/5)!\n`);
