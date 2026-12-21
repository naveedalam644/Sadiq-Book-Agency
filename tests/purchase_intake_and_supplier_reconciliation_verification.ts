import assert from 'node:assert/strict';
import {
  normalizePurchaseSearchText,
  matchesPurchaseSearchTerm,
  matchesPurchaseFilters,
  resolvePurchasePaidAndRemaining,
  reconcileSupplierAccountTotals,
  calculatePurchaseUnitCost,
  roundPurchaseLineTotal,
  calculatePurchaseInvoiceTotals,
} from '../src/utils/purchaseFormHelpers.ts';
import { computePublisherAnalyticsReportData } from '../src/utils/publisherAnalyticsHelpers.ts';
import type {
  PurchaseDocument,
  SupplierDocument,
  PaymentDocument,
  ProductDocument,
  PublisherDocument,
} from '../src/types/database.ts';

console.log('=== PURCHASE INTAKE & SUPPLIER RECONCILIATION VERIFICATION ===\n');

const makePurchase = (
  id: string,
  purchaseInvoiceNo: string,
  supplierId: string,
  supplierName: string,
  purchaseDate: string,
  createdAt: string,
  grandTotal: number,
  paymentMethod: 'cash' | 'bank_transfer' | 'credit',
  paidAmount: number,
  units: number,
  extraItemFields: Partial<PurchaseDocument['items'][0]> = {}
): PurchaseDocument =>
  ({
    id,
    purchaseInvoiceNo,
    supplierId,
    supplierName,
    purchaseDate,
    createdAt,
    subtotal: grandTotal,
    discountAmount: 0,
    grandTotal,
    paidAmount,
    remainingBalance: roundPurchaseLineTotal(Math.max(0, grandTotal - paidAmount)),
    paymentMethod,
    receivedByUserId: 'admin',
    items: [
      {
        productId: `prod_${id}`,
        productName: `Book ${purchaseInvoiceNo}`,
        quantity: units,
        unitCost: units > 0 ? grandTotal / units : 0,
        totalCost: grandTotal,
        ...extraItemFields,
      },
    ],
  }) as PurchaseDocument;

const MOONLIGHT_SUPPLIER: SupplierDocument = {
  id: 'mdqXgJkQCdiOo0b1bdpD',
  companyName: 'Moon Light Publisher',
  contactPerson: 'Moon Light',
  phone: '0300-0000001',
  currentBalance: 11646900,
  isActive: true,
  createdAt: '2026-11-24T00:00:00.000Z',
};

const ALGABA_SUPPLIER: SupplierDocument = {
  id: 'oyvgTp6vlbFwVu2GAMt9',
  companyName: 'Al-Gaba',
  contactPerson: 'Al-Gaba',
  phone: '0300-0000002',
  currentBalance: 10096343.55,
  isActive: true,
  createdAt: '2026-11-19T00:00:00.000Z',
};

// Reconstruct all 9 Moon Light bills + 22 Al-Gaba bills + 12 other bills = 43 total docs
// ordering mirrors real production where 6 Moon Light & 12 Al-Gaba sit beyond page 1 (25 rows)
const moonLightBills: PurchaseDocument[] = [
  makePurchase('ml_1', '14267', MOONLIGHT_SUPPLIER.id, MOONLIGHT_SUPPLIER.companyName, '2026-12-17', '2026-12-21T08:39:16.387Z', 846800, 'credit', 0, 2325, { publisherId: 'pub_ml', publisherName: 'Moon Light' }),
  makePurchase('ml_2', '14243(2)', MOONLIGHT_SUPPLIER.id, MOONLIGHT_SUPPLIER.companyName, '2026-12-16', '2026-12-20T01:27:54.416Z', 196200, 'credit', 0, 400, { publisherId: 'pub_ml', publisherName: 'Moon Light' }),
  makePurchase('ml_3', '14243', MOONLIGHT_SUPPLIER.id, MOONLIGHT_SUPPLIER.companyName, '2026-12-16', '2026-12-19T23:19:18.658Z', 486500, 'credit', 0, 1250, { publisherId: 'pub_ml', publisherName: 'Moon Light' }),
  // 6 bills falling beyond Page 1 (>25 newest docs):
  makePurchase('ml_4', 'PUR-2026-6589', MOONLIGHT_SUPPLIER.id, MOONLIGHT_SUPPLIER.companyName, '2026-11-24', '2026-11-24T21:10:52.334Z', 5260800, 'cash', 0, 11900, { publisherId: 'pub_ml', publisherName: 'Moon Light' }),
  makePurchase('ml_5', 'PUR-2026-6104', MOONLIGHT_SUPPLIER.id, MOONLIGHT_SUPPLIER.companyName, '2026-11-24', '2026-11-24T19:35:34.144Z', 1530900, 'cash', 0, 4000, { publisherId: 'pub_ml', publisherName: 'Moon Light' }),
  makePurchase('ml_6', 'PUR-2026-2198', MOONLIGHT_SUPPLIER.id, MOONLIGHT_SUPPLIER.companyName, '2026-11-24', '2026-11-24T20:53:42.985Z', 1441500, 'cash', 0, 4000, { publisherId: 'pub_ml', publisherName: 'Moon Light' }),
  makePurchase('ml_7', 'PUR-2026-6792', MOONLIGHT_SUPPLIER.id, MOONLIGHT_SUPPLIER.companyName, '2026-11-24', '2026-11-24T21:47:52.130Z', 1416200, 'credit', 0, 4400, { publisherId: 'pub_ml', publisherName: 'Moon Light' }),
  makePurchase('ml_8', 'PUR-2026-9066', MOONLIGHT_SUPPLIER.id, MOONLIGHT_SUPPLIER.companyName, '2026-11-24', '2026-11-24T22:00:25.001Z', 438400, 'credit', 0, 2450, { publisherId: 'pub_ml', publisherName: 'Moon Light' }),
  makePurchase('ml_9', 'PUR-2026-3451', MOONLIGHT_SUPPLIER.id, MOONLIGHT_SUPPLIER.companyName, '2026-11-24', '2026-11-24T22:02:51.205Z', 29600, 'credit', 0, 200, { publisherId: 'pub_ml', publisherName: 'Moon Light' }),
];

const alGabaPage1: PurchaseDocument[] = [
  makePurchase('ag_1', 'PUR-2026-3410', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-12-20', '2026-12-20T20:46:00.810Z', 21600, 'credit', 0, 240, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  // Bill 5153 purchased from Al-Gaba supplier but containing NCE books:
  makePurchase('ag_2', '5153', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-12-15', '2026-12-18T02:43:55.551Z', 3094255, 'credit', 0, 8115, { publisherId: 'pub_nce', publisherName: 'NCE' }),
  makePurchase('ag_3', '148075', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-11-30', '2026-12-16T01:25:59.924Z', 18720, 'credit', 0, 208, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_4', 'PUR-2026-6316', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-12-12', '2026-12-13T03:17:07.772Z', 40387.5, 'credit', 0, 250, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_5', 'PUR-2026-1788', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-12-08', '2026-12-08T20:15:35.773Z', 46800, 'credit', 0, 320, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_6', 'PUR-2026-2242', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-12-07', '2026-12-07T22:33:03.894Z', 21564, 'credit', 0, 400, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_7', 'PUR-2026-6346', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-12-07', '2026-12-07T22:25:07.246Z', 2662303, 'credit', 0, 202000, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_8', 'PUR-2026-5183', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-12-07', '2026-12-07T22:02:51.556Z', 526826, 'credit', 0, 15700, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_9', 'PUR-2026-2284', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-12-07', '2026-12-07T21:45:55.335Z', 244962, 'credit', 0, 7100, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_10', 'PUR-2026-6109', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-12-07', '2026-12-07T21:18:04.757Z', 1195548, 'credit', 0, 13890, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
];

const alGabaPage2: PurchaseDocument[] = [
  makePurchase('ag_11', 'PUR-2026-9413', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-11-23', '2026-11-23T12:00:00.000Z', 477786.50, 'credit', 0, 1200, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_12', 'PUR-2026-7221', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-11-23', '2026-11-23T11:30:00.000Z', 1559725.00, 'credit', 0, 4200, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_13', 'PUR-2026-2530', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-11-22', '2026-11-22T12:00:00.000Z', 2127.40, 'credit', 0, 50, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_14', 'PUR-2026-9980', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-11-22', '2026-11-22T11:00:00.000Z', 3191.10, 'credit', 0, 75, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_15', 'PUR-2026-8612', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-11-21', '2026-11-21T12:00:00.000Z', 18212.40, 'credit', 0, 300, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_16', 'PUR-2026-2926', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-11-21', '2026-11-21T11:00:00.000Z', 10512.50, 'credit', 0, 200, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_17', 'PUR-2026-9815', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-11-20', '2026-11-20T12:00:00.000Z', 13865.00, 'credit', 0, 250, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_18', 'PUR-2026-2549', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-11-20', '2026-11-20T11:00:00.000Z', 93179.00, 'credit', 0, 1500, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_19', 'PUR-2026-8176', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-11-19', '2026-11-19T12:00:00.000Z', 22196.40, 'cash', 0, 400, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_20', 'PUR-2026-3515', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-11-19', '2026-11-19T11:30:00.000Z', 10507.75, 'cash', 0, 210, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_21', 'PUR-2026-1266', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-11-19', '2026-11-19T11:00:00.000Z', 4025.00, 'cash', 0, 100, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
  makePurchase('ag_22', 'PUR-2026-2039', ALGABA_SUPPLIER.id, ALGABA_SUPPLIER.companyName, '2026-11-19', '2026-11-19T10:30:00.000Z', 8050.00, 'credit', 0, 200, { publisherId: 'pub_ag', publisherName: 'Al Gaba' }),
];

const otherPage1: PurchaseDocument[] = Array.from({ length: 12 }, (_, idx) =>
  makePurchase(
    `oth_${idx + 1}`,
    `OX-${idx + 1}`,
    'sup_oxford',
    'Oxford Publishers',
    '2026-12-17',
    `2026-12-17T0${idx % 10}:00:00.000Z`,
    10000,
    'credit',
    0,
    25,
    { publisherId: 'pub_ox', publisherName: 'Oxford' }
  )
);

const allPurchases = [...otherPage1, ...alGabaPage1, ...moonLightBills.slice(0, 3), ...moonLightBills.slice(3), ...alGabaPage2].sort(
  (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
);
assert.equal(allPurchases.length, 43);

// 1. Search normalization tests
assert.equal(normalizePurchaseSearchText('Al-Gaba'), 'al gaba');
assert.equal(normalizePurchaseSearchText('  Al   Gaba  '), 'al gaba');

// Page-1-only bug simulation check: Page 1 (25 newest) contains only 3 Moon Light and 10 Al-Gaba bills,
// whereas full filtered scan finds ALL 9 Moon Light and ALL 22 Al-Gaba bills!
const mlMatched = allPurchases.filter((p) => matchesPurchaseSearchTerm(p, 'Moon Light'));
assert.equal(mlMatched.length, 9, 'Searching "Moon Light" must match all 9 Moon Light bills including Page 2 bills');
assert.ok(mlMatched.some((p) => p.purchaseInvoiceNo === 'PUR-2026-3451'));
assert.ok(mlMatched.some((p) => p.purchaseInvoiceNo === 'PUR-2026-9066'));
assert.ok(mlMatched.some((p) => p.purchaseInvoiceNo === 'PUR-2026-6792'));

const agMatchedWithSpace = allPurchases.filter((p) => matchesPurchaseSearchTerm(p, 'Al Gaba'));
assert.equal(agMatchedWithSpace.length, 22, 'Searching "Al Gaba" (without hyphen) must match all 22 "Al-Gaba" bills');

const agMatchedNoSpaces = allPurchases.filter((p) => matchesPurchaseSearchTerm(p, 'algaba'));
assert.equal(agMatchedNoSpaces.length, 22, 'Compact query "algaba" must match all 22 Al-Gaba bills');

const pur3451 = allPurchases.filter((p) => matchesPurchaseSearchTerm(p, 'PUR-2026-3451'));
assert.equal(pur3451.length, 1);
assert.equal(pur3451[0].grandTotal, 29600);

const nceItemMatch = allPurchases.filter((p) => matchesPurchaseSearchTerm(p, 'NCE'));
assert.equal(nceItemMatch.length, 1);
assert.equal(nceItemMatch[0].purchaseInvoiceNo, '5153');
console.log('[PASS] 1: Normalized search finds all 9 Moon Light bills, all 22 Al-Gaba bills ("Al Gaba"), PUR-2026-3451, and item publisher NCE across all pages.');

// 2. Combined filters (supplierId + paymentMethod + startDate + endDate)
const mlNov24Credit = allPurchases.filter((p) =>
  matchesPurchaseFilters(p, {
    supplierId: MOONLIGHT_SUPPLIER.id,
    paymentMethod: 'credit',
    startDate: '2026-11-24',
    endDate: '2026-11-24',
  })
);
assert.equal(mlNov24Credit.length, 3, 'Moon Light 2026-11-24 credit filter must return exact 3 bills (3451, 9066, 6792)');
assert.equal(
  mlNov24Credit.reduce((s, p) => s + p.grandTotal, 0),
  1884200,
  'Combined total of PUR-2026-3451 + 9066 + 6792 = PKR 1,884,200'
);
console.log('[PASS] 2: Supplier + Payment Mode + Date Range AND filtering matches exact 3 Moon Light Nov-24 credit bills = PKR 1,884,200.');

// 3. Purchase math precision check (PUR-2026-2242 live rounding comparison)
const cost70 = calculatePurchaseUnitCost(70, 42.5);
const cost35 = calculatePurchaseUnitCost(35, 42.5);
const cost135 = calculatePurchaseUnitCost(135, 42.5);
const exactTotals = calculatePurchaseInvoiceTotals(
  [
    { totalCost: roundPurchaseLineTotal(100 * cost70) },
    { totalCost: roundPurchaseLineTotal(100 * cost35) },
    { totalCost: roundPurchaseLineTotal(200 * cost135) },
  ],
  0,
  0
);
assert.equal(exactTotals.grandTotal, 21562.50, 'Full-precision calculation must equal 21,562.50 (explaining PKR 1.50 historical rounding diff vs 21,564.00)');
console.log('[PASS] 3: Purchase math precision equals PKR 21,562.50.');

// 4. Cash payment safety guard
const cashGuard = resolvePurchasePaidAndRemaining(50000, 0, 'cash');
assert.equal(cashGuard.paidAmount, 50000, 'Cash method must lock paidAmount to full grandTotal');
assert.equal(cashGuard.remainingBalance, 0, 'Cash method must never leave positive remainingBalance');

const creditCheck = resolvePurchasePaidAndRemaining(50000, 10000, 'credit');
assert.equal(creditCheck.paidAmount, 10000);
assert.equal(creditCheck.remainingBalance, 40000);
console.log('[PASS] 4: Cash tender settlement guard prevents false supplier debt.');

// 5. Supplier ledger reconciliation (real Moon Light & Al-Gaba numbers + payment settlement without double counting)
const mlRecon = reconcileSupplierAccountTotals(MOONLIGHT_SUPPLIER, allPurchases, []);
assert.equal(mlRecon.billCount, 9);
assert.equal(mlRecon.totalUnits, 30925);
assert.equal(mlRecon.totalPurchased, 11646900);
assert.equal(mlRecon.cashBillCount, 3);
assert.equal(mlRecon.cashTotal, 8233200);
assert.equal(mlRecon.creditBillCount, 6);
assert.equal(mlRecon.creditTotal, 3413700);
assert.equal(mlRecon.anomalousCashBills.length, 3, 'Should flag the 3 historical cash bills with remainingBalance > 0');
assert.equal(mlRecon.isReconciled, true);

const agRecon = reconcileSupplierAccountTotals(ALGABA_SUPPLIER, allPurchases, []);
assert.equal(agRecon.billCount, 22);
assert.equal(agRecon.totalPurchased, 10096343.55);
assert.equal(agRecon.cashBillCount, 3);
assert.equal(agRecon.cashTotal, 36729.15);
assert.equal(agRecon.creditBillCount, 19);
assert.equal(agRecon.creditTotal, 10059614.40);
assert.equal(agRecon.anomalousCashBills.length, 3);
assert.equal(agRecon.isReconciled, true);

// Test supplier settlement payment reconciliation
const agAfterPaymentSupplier: SupplierDocument = {
  ...ALGABA_SUPPLIER,
  currentBalance: roundPurchaseLineTotal(ALGABA_SUPPLIER.currentBalance - 500000),
};
const paymentDoc: PaymentDocument = {
  id: 'pay_ag_1',
  receiptNo: 'SUP-2026-0001',
  targetType: 'supplier_payable',
  referenceId: ALGABA_SUPPLIER.id,
  partyName: ALGABA_SUPPLIER.companyName,
  amount: 500000,
  paymentMode: 'bank_transfer',
  paymentDate: '2026-12-20',
  receivedByUserId: 'admin',
  createdAt: '2026-12-20T12:00:00.000Z',
};
const agPaidRecon = reconcileSupplierAccountTotals(agAfterPaymentSupplier, allPurchases, [paymentDoc]);
assert.equal(agPaidRecon.settlementPaymentsTotal, 500000);
assert.equal(agPaidRecon.expectedPayableBalance, roundPurchaseLineTotal(10096343.55 - 500000));
assert.equal(agPaidRecon.isReconciled, true, 'Settlement payment must reconcile cleanly with zero double-counting');
console.log('[PASS] 5: Supplier reconciliation verified for Moon Light (11,646,900), Al-Gaba (10,096,343.55), cash anomalies, and settlement payments.');

// 6. Cross-module attribution consistency: Al-Gaba Supplier vs Publisher Analytics (bill 5153 = NCE)
const mockProducts: Array<ProductDocument & { id: string }> = [
  { id: 'p_ml', title: 'ML Book', sku: 'ML-1', classification: 'book', publisherId: 'pub_ml', publisherName: 'Moon Light', costPrice: 100, retailPrice: 200, currentStock: 0, lowStockThreshold: 5, isActive: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
  { id: 'p_ag', title: 'AG Book', sku: 'AG-1', classification: 'book', publisherId: 'pub_ag', publisherName: 'Al Gaba', costPrice: 100, retailPrice: 200, currentStock: 0, lowStockThreshold: 5, isActive: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
  { id: 'p_nce', title: 'NCE Book', sku: 'NCE-1', classification: 'book', publisherId: 'pub_nce', publisherName: 'NCE', costPrice: 100, retailPrice: 200, currentStock: 0, lowStockThreshold: 5, isActive: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
];
const mockPublishers: PublisherDocument[] = [
  { id: 'pub_ml', name: 'Moon Light', defaultDiscountPercent: 40, isActive: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
  { id: 'pub_ag', name: 'Al Gaba', defaultDiscountPercent: 42.5, isActive: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
  { id: 'pub_nce', name: 'NCE', defaultDiscountPercent: 40, isActive: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
];
const analytics = computePublisherAnalyticsReportData({
  products: mockProducts,
  publishers: mockPublishers,
  purchases: allPurchases.filter((p) => p.supplierId === MOONLIGHT_SUPPLIER.id || p.supplierId === ALGABA_SUPPLIER.id),
  sales: [],
  returns: [],
  startDate: '2026-11-01',
  endDate: '2026-12-31',
});
const mlAnalytics = analytics.publishers.find((p) => p.publisherName === 'Moon Light');
const agAnalytics = analytics.publishers.find((p) => p.publisherName === 'Al Gaba');
const nceAnalytics = analytics.publishers.find((p) => p.publisherName === 'NCE');

assert.equal(mlAnalytics?.totalPurchasedAmount, 11646900);
assert.equal(agAnalytics?.totalPurchasedAmount, roundPurchaseLineTotal(10096343.55 - 3094255));
assert.equal(nceAnalytics?.totalPurchasedAmount, 3094255);
console.log('[PASS] 6: Publisher Analytics matches Supplier totals minus cross-publisher bill 5153 (NCE = PKR 3,094,255; Al Gaba = PKR 7,002,088.55; Moon Light = PKR 11,646,900).');

console.log('\nALL PURCHASE INTAKE & SUPPLIER RECONCILIATION VERIFICATION TESTS PASSED.');
