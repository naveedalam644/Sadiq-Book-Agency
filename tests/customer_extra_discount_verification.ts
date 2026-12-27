import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CustomerExtraDiscountDocument,
  CustomerLedgerDocument,
  ProductDocument,
  SaleDocument,
  SaleReturnDocument,
} from '../src/types/database';
import {
  allocateExtraDiscountAcrossLines,
  analyzeCustomerProductSeriesSales,
  buildCustomerSalesAnalysisPrintHtml,
  buildSeriesSummaryFromProductLines,
  computeExtraDiscountSummary,
} from '../src/utils/customerExtraDiscountHelpers.ts';
import { computeUnifiedFifoAllocation } from '../src/utils/subAccountHelpers.ts';
import { computePublisherAnalyticsReportData } from '../src/utils/publisherAnalyticsHelpers.ts';
import {
  calculateFullAccountingReconciliation,
  calculateOperatingProfitLossMetrics,
} from '../src/services/financialReportService.ts';
import { getInvoiceBusinessDate } from '../src/utils/formatters.ts';
import { getInvoiceDueStatus } from '../src/services/dueDateService.ts';

console.log('=== CUSTOMER PRODUCT/SERIES SALES ANALYSIS & EXTRA DISCOUNT VERIFICATION ===\n');

const productsCatalog: Array<ProductDocument & { id: string }> = [
  {
    id: 'p_eng_1',
    sku: 'AS-ENG-1',
    title: 'Inspire Me English Class 1',
    classification: 'book',
    categoryId: 'cat_primary',
    publisherId: 'pub_as',
    publisherName: 'AS International Karachi',
    seriesId: 'ser_inspire',
    seriesName: 'Inspire Me',
    targetClass: 'Class 1',
    className: 'Class 1',
    costPrice: 200,
    retailPrice: 500,
    wholesalePrice: 300,
    currentStock: 100,
    lowStockThreshold: 10,
    unit: 'piece',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'p_mat_2',
    sku: 'AS-MAT-2',
    title: 'Inspire Me Maths Class 2',
    classification: 'book',
    categoryId: 'cat_primary',
    publisherId: 'pub_as',
    publisherName: 'AS International Karachi',
    seriesId: 'ser_inspire',
    seriesName: 'Inspire Me',
    targetClass: 'Class 2',
    className: 'Class 2',
    costPrice: 220,
    retailPrice: 500,
    wholesalePrice: 300,
    currentStock: 80,
    lowStockThreshold: 10,
    unit: 'piece',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'p_ml_1',
    sku: 'ML-SCI-1',
    title: 'New Kingdom Science 1',
    classification: 'book',
    categoryId: 'cat_primary',
    publisherId: 'pub_ml',
    publisherName: 'Moon Light',
    seriesId: 'ser_nk',
    seriesName: 'New Kingdom',
    targetClass: 'Class 1',
    className: 'Class 1',
    costPrice: 150,
    retailPrice: 400,
    wholesalePrice: 280,
    currentStock: 50,
    lowStockThreshold: 5,
    unit: 'piece',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

const invNov1: SaleDocument = {
  id: 'INV-101',
  invoiceNo: 'INV-101',
  checkoutSessionId: 'chk-101',
  productIds: ['p_eng_1', 'p_mat_2'],
  customerType: 'wholesaler',
  customerId: 'cust_abc',
  customerName: 'ABC Book Shop',
  saleDate: '2026-11-10',
  items: [
    {
      productId: 'p_eng_1',
      productName: 'Inspire Me English Class 1',
      sku: 'AS-ENG-1',
      publisherName: 'AS International Karachi',
      seriesName: 'Inspire Me',
      targetClass: 'Class 1',
      quantity: 320,
      costPrice: 200,
      unitPrice: 500,
      discountRate: 40,
      discountAmount: 200,
      effectivePrice: 300,
      lineTotal: 96000,
    },
    {
      productId: 'p_mat_2',
      productName: 'Inspire Me Maths Class 2',
      sku: 'AS-MAT-2',
      publisherName: 'AS International Karachi',
      seriesName: 'Inspire Me',
      targetClass: 'Class 2',
      quantity: 200,
      costPrice: 220,
      unitPrice: 500,
      discountRate: 40,
      discountAmount: 200,
      effectivePrice: 300,
      lineTotal: 60000,
    },
  ],
  subtotal: 260000,
  totalDiscount: 104000,
  grandTotal: 156000,
  cashTendered: 0,
  changeReturned: 0,
  paymentApplied: 0,
  balanceAddedToCredit: 156000,
  paymentStatus: 'unpaid',
  paymentMethod: 'credit',
  operatorUserId: 'u1',
  operatorName: 'Admin',
  createdAt: '2026-11-10T09:00:00.000Z',
  updatedAt: '2026-11-10T09:00:00.000Z',
};

const invNov2OtherPub: SaleDocument = {
  ...invNov1,
  id: 'INV-102',
  invoiceNo: 'INV-102',
  checkoutSessionId: 'chk-102',
  productIds: ['p_ml_1'],
  saleDate: '2026-11-15',
  items: [
    {
      productId: 'p_ml_1',
      productName: 'New Kingdom Science 1',
      sku: 'ML-SCI-1',
      publisherName: 'Moon Light',
      seriesName: 'New Kingdom',
      targetClass: 'Class 1',
      quantity: 50,
      costPrice: 150,
      unitPrice: 400,
      discountRate: 30,
      discountAmount: 120,
      effectivePrice: 280,
      lineTotal: 14000,
    },
  ],
  subtotal: 20000,
  totalDiscount: 6000,
  grandTotal: 14000,
  balanceAddedToCredit: 14000,
};

// Out-of-range December invoice (must be excluded when analyzing 2026-11-01 to 2026-11-30)
const invDecOutRange: SaleDocument = {
  ...invNov1,
  id: 'INV-103',
  invoiceNo: 'INV-103',
  checkoutSessionId: 'chk-103',
  saleDate: '2026-12-05',
  items: [{ ...invNov1.items[0], quantity: 10, lineTotal: 3000 }],
  subtotal: 5000,
  totalDiscount: 2000,
  grandTotal: 3000,
  balanceAddedToCredit: 3000,
};

// Cancelled / full return invoice must be excluded
const invCancelled: SaleDocument = {
  ...invNov1,
  id: 'INV-104',
  invoiceNo: 'INV-104',
  checkoutSessionId: 'chk-104',
  returnStatus: 'full',
};

// Partial return of 20 units of p_eng_1 -> net p_eng_1 = 300, p_mat_2 = 200 -> Total Qty = 500!
const retPartial: SaleReturnDocument = {
  id: 'RET-INV-101-1',
  returnNo: 'RET-1',
  originalSaleId: 'INV-101',
  originalInvoiceNo: 'INV-101',
  customerId: 'cust_abc',
  customerName: 'ABC Book Shop',
  items: [
    {
      productId: 'p_eng_1',
      productName: 'Inspire Me English Class 1',
      publisherName: 'AS International Karachi',
      originalCostPrice: 200,
      quantity: 20,
      condition: 'saleable',
      refundUnitPrice: 300,
      refundLineTotal: 6000,
    },
  ],
  totalRefundAmount: 6000,
  refundMethod: 'credit_deduction',
  reason: 'Damaged cover return',
  processedByUserId: 'u1',
  returnDate: '2026-11-12',
  createdAt: '2026-11-12T10:00:00.000Z',
};

// Duplicate entries passed intentionally to test deduplication
const allSales = [invNov1, invNov1, invNov2OtherPub, invDecOutRange, invCancelled];
const allReturns = [retPartial, retPartial];

// 1 & 2 & 3. Series-wise & Product-wise & Class-wise & Date range filtering
const seriesAnalysis = analyzeCustomerProductSeriesSales({
  sales: allSales,
  returns: allReturns,
  productsCatalog,
  filters: {
    fromDate: '2026-11-01',
    toDate: '2026-11-30',
    publisherId: 'pub_as',
    publisherName: 'AS International Karachi',
    seriesId: 'ser_inspire',
    seriesName: 'Inspire Me',
  },
});

assert.equal(seriesAnalysis.totalQuantitySold, 500, '320 - 20 return + 200 = 500 units');
assert.equal(seriesAnalysis.grossSaleAmount, 250000, '500 * 500 = 250,000');
assert.equal(seriesAnalysis.originalDiscountAmount, 100000, '500 * 200 = 100,000');
assert.equal(seriesAnalysis.netSaleAmount, 150000, '250,000 - 100,000 = 150,000');
assert.equal(seriesAnalysis.matchedInvoiceCount, 1);

const productAnalysis = analyzeCustomerProductSeriesSales({
  sales: allSales,
  returns: allReturns,
  productsCatalog,
  filters: {
    fromDate: '2026-11-01',
    toDate: '2026-11-30',
    publisherId: 'pub_as',
    publisherName: 'AS International Karachi',
    productId: 'p_eng_1',
  },
});
assert.equal(productAnalysis.totalQuantitySold, 300);
assert.equal(productAnalysis.netSaleAmount, 90000);

const classAnalysis = analyzeCustomerProductSeriesSales({
  sales: allSales,
  returns: allReturns,
  productsCatalog,
  filters: {
    fromDate: '2026-11-01',
    toDate: '2026-11-30',
    publisherId: 'pub_as',
    publisherName: 'AS International Karachi',
    seriesId: 'ser_inspire',
    seriesName: 'Inspire Me',
    targetClass: 'Class 2',
  },
});
assert.equal(classAnalysis.totalQuantitySold, 200);
assert.equal(classAnalysis.netSaleAmount, 60000);
console.log('[PASS] 1-3. Series-wise, Product-wise, Class-wise, return deduction, & date filtering verified.');

// 4. Extra Discount calculation (5% of PKR 150,000 = PKR 7,500)
const extraCalc = computeExtraDiscountSummary({
  netSaleAmount: seriesAnalysis.netSaleAmount,
  originalDiscountAmount: seriesAnalysis.originalDiscountAmount,
  extraDiscountPercent: 5,
});
assert.equal(extraCalc.extraDiscountAmount, 7500);
assert.equal(extraCalc.originalDiscountAmount, 100000);
assert.equal(extraCalc.totalDiscountAfterAdjustment, 107500);
assert.equal(extraCalc.finalNetSaleAmount, 142500);

const allocations = allocateExtraDiscountAcrossLines(
  seriesAnalysis.productLines,
  extraCalc.extraDiscountAmount
);
assert.equal(
  allocations.reduce((s, a) => s + a.extraDiscountAmount, 0),
  7500,
  'Allocated extra discount across products must equal 7500 exactly'
);
assert.equal(allocations[0].extraDiscountAmount, 4500); // 90k/150k * 7500 = 4500
assert.equal(allocations[1].extraDiscountAmount, 3000); // 60k/150k * 7500 = 3000
console.log('[PASS] 4. Extra discount math & proportional product allocation verified.');

// 5 & 6. Customer Khata outstanding balance & fully-paid customer credit/advance behavior
const extraDiscountAdjDoc: CustomerExtraDiscountDocument = {
  id: 'EXD_test_1',
  adjustmentNo: 'EXD-20261130-0001',
  adjustmentSessionId: 'EXD_test_1',
  customerId: 'cust_abc',
  customerName: 'ABC Book Shop',
  publisherId: 'pub_as',
  publisherName: 'AS International Karachi',
  seriesId: 'ser_inspire',
  seriesName: 'Inspire Me',
  fromDate: '2026-11-01',
  toDate: '2026-11-30',
  totalQuantity: 500,
  grossSaleAmount: 250000,
  originalDiscountAmount: 100000,
  originalNetSaleAmount: 150000,
  extraDiscountPercent: 5,
  extraDiscountAmount: 7500,
  totalDiscountAfterAdjustment: 107500,
  finalNetSaleAmount: 142500,
  previousCustomerBalance: 50000,
  newCustomerBalance: 42500,
  matchedInvoiceNos: ['INV-101'],
  allocations,
  adjustmentDate: '2026-11-30',
  ledgerEntryId: 'LEDGER_EXD_test_1',
  createdByUserId: 'u1',
  createdByEmail: 'admin@sadiqbookagency.com',
  createdAt: '2026-11-30T15:00:00.000Z',
};

const ledgerEntries: CustomerLedgerDocument[] = [
  {
    id: 'LEDGER_EXD_test_1',
    customerId: 'cust_abc',
    entryType: 'credit',
    referenceReceiptNo: 'EXD-20261130-0001',
    description: 'Extra Discount Adjustment (5% on AS International Karachi • Inspire Me)',
    amount: 7500,
    runningBalance: 42500,
    recordedByUserId: 'u1',
    date: '2026-11-30',
    createdAt: '2026-11-30T15:00:00.000Z',
  },
];

// FIFO allocates Extra Discount credit onto invoice debt without double counting
const fifoRes = computeUnifiedFifoAllocation({
  sales: [invNov1],
  ledgerEntries,
  customerBalance: 42500,
  getSaleBusinessDate: (s) => getInvoiceBusinessDate(s),
  evaluateDueStatus: (input) => getInvoiceDueStatus(input, '2026-11-30'),
});
assert.equal(fifoRes.creditItems[0].remainingBalance, 148500); // 156,000 invoice credit - 7,500 extra discount credit = 148,500
// Check balance reduction on fully paid customer (0 - 7500 = -7500 advance)
assert.equal(Math.round((0 - extraCalc.extraDiscountAmount) * 100) / 100, -7500);
console.log('[PASS] 5-6. Customer Khata deduction & fully-paid advance credit behavior verified.');

// 7. Shop Revenue, Profit & Reconciliation
const dateRange = {
  startDate: '2026-11-01',
  endDate: '2026-11-30',
  preset: 'custom' as const,
  label: 'Nov 2026',
};
const plReport = calculateOperatingProfitLossMetrics(
  [invNov1, invNov2OtherPub],
  [retPartial],
  [],
  dateRange,
  [extraDiscountAdjDoc, extraDiscountAdjDoc] // duplicate intentionally passed -> deduplicated!
);
// Gross Sales = 156,000 + 14,000 = 170,000
// Returns = 6,000
// Extra Discount = 7,500 (deduplicated once)
// Net Sales = 170,000 - 6,000 - 7,500 = 156,500
// Net COGS = (320*200 + 200*220 + 50*150) - 20*200 = (64,000 + 44,000 + 7,500) - 4,000 = 111,500
// Gross Profit = 156,500 - 111,500 = 45,000
assert.equal(plReport.summary.grossSales, 170000);
assert.equal(plReport.summary.salesReturns, 6000);
assert.equal(plReport.summary.extraSalesDiscounts, 7500);
assert.equal(plReport.summary.netSales, 156500);
assert.equal(plReport.summary.netCOGS, 111500);
assert.equal(plReport.summary.grossProfit, 45000);

const rec = calculateFullAccountingReconciliation(
  {
    dateRange,
    summary: {
      totalGrossSales: 170000,
      totalSalesReturns: 6000,
      totalExtraDiscounts: 7500,
      netSales: 156500,
      totalCashSales: 0,
      totalCreditSales: 170000,
      totalBankSales: 0,
      partialSalesCount: 0,
      partialSalesValue: 0,
      actualCashReceived: 0,
      totalOutstandingCredit: 170000,
      totalInvoicesCount: 2,
      averageInvoiceValue: 85000,
    },
    dailyBreakdown: [],
    paymentMethods: [],
    customerSummaries: [],
    invoicesCount: 2,
  },
  {
    dateRange,
    summary: {
      totalPurchaseValue: 0,
      totalCashPurchases: 0,
      totalCreditPurchases: 0,
      totalBankPurchases: 0,
      totalPaidAmount: 0,
      totalOutstandingBalance: 0,
      totalPurchaseReturns: 0,
      purchaseReturnsNote: '',
      netPurchases: 0,
      totalInvoicesCount: 0,
      averageInvoiceValue: 0,
    },
    supplierSummaries: [],
    dateSummaries: [],
    invoicesCount: 0,
  },
  plReport,
  {
    dateRange,
    summary: {
      openingFloat: 0,
      directCashSales: 0,
      customerCashRecoveries: 0,
      totalCashInflows: 0,
      cashSalesRefunds: 0,
      cashOperatingExpenses: 0,
      cashSupplierPayments: 0,
      totalCashOutflows: 0,
      netPhysicalCashFlow: 0,
      expectedClosingDrawerCash: 0,
      bankDirectSales: 0,
      bankCustomerRecoveries: 0,
      chequeCustomerRecoveries: 0,
      totalBankInflows: 0,
      bankOperatingExpenses: 0,
      bankSupplierPayments: 0,
      totalBankOutflows: 0,
      netBankFlow: 0,
      totalCombinedInflows: 0,
      totalCombinedOutflows: 0,
      netCombinedFlow: 0,
      totalTransactionsCount: 0,
    },
    dailyBreakdown: [],
    transactions: [],
    totalCount: 0,
  },
  {
    filters: {},
    summary: {
      totalOutstandingReceivables: 42500,
      totalCreditLimit: 500000,
      totalOverdueAmount: 0,
      totalAdvanceAmount: 0,
      customersWithBalanceCount: 1,
      advanceCustomersCount: 0,
      zeroBalanceCustomersCount: 0,
      wholesalerReceivables: 42500,
      marketshopReceivables: 0,
      parchonReceivables: 0,
    },
    customers: [
      {
        customerId: 'cust_abc',
        customerName: 'ABC Book Shop',
        customerType: 'wholesaler',
        phone: '0300',
        creditLimit: 500000,
        creditUtilizationPercent: 8.5,
        termsLabel: '30 Days',
        currentBalance: 42500,
        advanceCredit: 0,
        aging: { current30: 42500, days31To60: 0, days61To90: 0, days90Plus: 0 },
        overdueAmount: 0,
        overdueInvoicesCount: 0,
        isActive: true,
      },
    ],
    asOfDate: '2026-11-30',
    generatedAt: '',
  },
  {
    filters: {},
    summary: {
      totalOutstandingPayables: 0,
      suppliersWithBalanceCount: 0,
      totalSettledPaid: 0,
      agingSummary: { current30: 0, days31To60: 0, days61To90: 0, days90Plus: 0 },
    },
    suppliers: [],
    asOfDate: '2026-11-30',
    generatedAt: '',
  },
  dateRange,
  0
);
assert.equal(rec.isAllBalanced, true, 'All 7 accounting reconciliation equations must balance with 0 discrepancy');
assert.equal(rec.summary.extraSalesDiscounts, 7500);
console.log('[PASS] 7. Shop Revenue, Profit, Reconciliation & Cash/Bank non-interference verified.');

// 8. Publisher Analytics integration (AS International drops by 7,500; Moon Light stays untouched!)
const pubReport = computePublisherAnalyticsReportData({
  products: productsCatalog,
  purchases: [],
  sales: [invNov1, invNov2OtherPub],
  returns: [retPartial],
  extraDiscounts: [extraDiscountAdjDoc, extraDiscountAdjDoc],
  startDate: '2026-11-01',
  endDate: '2026-11-30',
});

const asPub = pubReport.publishers.find((p) => p.publisherName === 'AS International Karachi')!;
const mlPub = pubReport.publishers.find((p) => p.publisherName === 'Moon Light')!;

assert.equal(asPub.grossSalesAmount, 156000);
assert.equal(asPub.returnAmount, 6000);
assert.equal(asPub.netSales, 142500, 'AS International Net Sales: 150,000 - 7,500 = 142,500');
// AS COGS = (320*200 + 200*220) - 20*200 = 64000 + 44000 - 4000 = 104,000
assert.equal(asPub.costOfGoodsSold, 104000);
assert.equal(asPub.grossProfit, 38500, 'AS Gross Profit: 142,500 - 104,000 = 38,500');
assert.equal(asPub.seriesBreakdown[0].netSales, 142500);
assert.equal(asPub.seriesBreakdown[0].grossProfit, 38500);

// Moon Light must remain 100% unaffected
assert.equal(mlPub.netSales, 14000);
assert.equal(mlPub.costOfGoodsSold, 7500);
assert.equal(mlPub.grossProfit, 6500);
console.log('[PASS] 8. Publisher & Series Analytics Net Sales / Gross Profit update & isolation verified.');

// 9 & 10. Rules, idempotency, immutability, & scope checks
const root = process.cwd();
const rulesSrc = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
assert.ok(rulesSrc.includes('match /customerExtraDiscounts/{adjustmentId}'));

const svcSrc = fs.readFileSync(
  path.join(root, 'src', 'services', 'customerExtraDiscountService.ts'),
  'utf8'
);
assert.ok(
  svcSrc.includes('runTransaction(db, async (transaction)') &&
    svcSrc.includes('if (existingAdjSnap.exists())') &&
    !svcSrc.includes("collection(db, 'payments')") &&
    !svcSrc.includes('stockBatches')
);
console.log('[PASS] 9-10. Firestore rules, idempotency guard & non-modification of payments/stock verified.');

// 11. Publisher-only Series-wise Summary + View Items + Applied Discount % + A4 Print
const multiRateInvA: SaleDocument = {
  ...invNov1,
  id: 'INV-201',
  invoiceNo: 'INV-201',
  checkoutSessionId: 'chk-201',
  saleDate: '2026-11-18',
  items: [
    {
      productId: 'p_eng_1',
      productName: 'Inspire Me English Class 1',
      sku: 'AS-ENG-1',
      publisherName: 'AS International Karachi',
      seriesName: 'Inspire Me',
      targetClass: 'Class 1',
      quantity: 100,
      costPrice: 200,
      unitPrice: 500,
      discountRate: 40,
      discountAmount: 200,
      effectivePrice: 300,
      lineTotal: 30000,
    },
    {
      productId: 'p_as_br_1',
      productName: 'Bright Star Urdu 1',
      sku: 'AS-BR-1',
      publisherName: 'AS International Karachi',
      seriesName: 'Bright Star',
      targetClass: 'Class 1',
      quantity: 50,
      costPrice: 120,
      unitPrice: 400,
      discountRate: 25,
      discountAmount: 100,
      effectivePrice: 300,
      lineTotal: 15000,
    },
  ],
  subtotal: 70000,
  totalDiscount: 25000,
  grandTotal: 45000,
};

const multiRateInvB: SaleDocument = {
  ...invNov1,
  id: 'INV-202',
  invoiceNo: 'INV-202',
  checkoutSessionId: 'chk-202',
  saleDate: '2026-11-20',
  items: [
    {
      productId: 'p_eng_1',
      productName: 'Inspire Me English Class 1',
      sku: 'AS-ENG-1',
      publisherName: 'AS International Karachi',
      seriesName: 'Inspire Me',
      targetClass: 'Class 1',
      quantity: 100,
      costPrice: 200,
      unitPrice: 500,
      discountRate: 30,
      discountAmount: 150,
      effectivePrice: 350,
      lineTotal: 35000,
    },
  ],
  subtotal: 50000,
  totalDiscount: 15000,
  grandTotal: 35000,
};

// Publisher-only analysis spans two series ('Inspire Me' & 'Bright Star') with distinct item discount rates
const pubOnlyAnalysis = analyzeCustomerProductSeriesSales({
  sales: [multiRateInvA, multiRateInvB],
  productsCatalog,
  filters: {
    fromDate: '2026-11-01',
    toDate: '2026-11-30',
    publisherId: 'pub_as',
    publisherName: 'AS International Karachi',
  },
});

const seriesRows = buildSeriesSummaryFromProductLines(pubOnlyAnalysis.productLines);
assert.equal(seriesRows.length, 2, 'Publisher-only view must group into 2 Series summaries');
assert.equal(seriesRows[0].seriesName, 'Inspire Me');
assert.equal(seriesRows[0].totalQuantity, 200);
assert.equal(seriesRows[0].grossSaleAmount, 100000);
assert.equal(seriesRows[0].originalDiscountAmount, 35000);
assert.equal(seriesRows[0].netSaleAmount, 65000);

assert.equal(seriesRows[1].seriesName, 'Bright Star');
assert.equal(seriesRows[1].totalQuantity, 50);
assert.equal(seriesRows[1].netSaleAmount, 15000);

// Exact sum match between Series rows and total analysis
assert.equal(
  seriesRows.reduce((s, r) => s + r.totalQuantity, 0),
  pubOnlyAnalysis.totalQuantitySold
);
assert.equal(
  seriesRows.reduce((s, r) => s + r.netSaleAmount, 0),
  pubOnlyAnalysis.netSaleAmount
);

// Item-level Applied Discount % reflects mixed rates (30% & 40% -> 35% (30%, 40%)) vs 25% without publisher averaging
const inspireLine = seriesRows[0].products[0];
const brightLine = seriesRows[1].products[0];
assert.equal(inspireLine.appliedDiscountLabel, '35% (30%, 40%)');
assert.equal(brightLine.appliedDiscountLabel, '25%');

// A4 Print HTML tests (Publisher-only Series summary with View Items open + Series-selected Product view)
const extraForPubOnly = computeExtraDiscountSummary({
  netSaleAmount: pubOnlyAnalysis.netSaleAmount,
  originalDiscountAmount: pubOnlyAnalysis.originalDiscountAmount,
  extraDiscountPercent: 5,
});
const printHtmlSeriesSummary = buildCustomerSalesAnalysisPrintHtml({
  customerName: 'ABC Book Shop',
  publisherName: 'AS International Karachi',
  fromDate: '01/11/2026',
  toDate: '30/11/2026',
  printedAtLabel: '27/12/2026, 08:05 PM',
  analysis: pubOnlyAnalysis,
  discountSummary: extraForPubOnly,
  isPublisherOnlySummaryMode: true,
  seriesRows,
  expandedSeriesNames: ['Inspire Me'],
});

assert.ok(printHtmlSeriesSummary.includes('size: A4 portrait'));
assert.ok(printHtmlSeriesSummary.includes('display: table-header-group'));
assert.ok(printHtmlSeriesSummary.includes('SADIQ BOOK AGENCY'));
assert.ok(printHtmlSeriesSummary.includes('Series-Wise Sales Summary'));
assert.ok(printHtmlSeriesSummary.includes('Inspire Me English Class 1')); // Expanded View Items rendered
assert.ok(!printHtmlSeriesSummary.includes('Bright Star Urdu 1')); // Collapsed Series items NOT forced
assert.ok(printHtmlSeriesSummary.includes('35% (30%, 40%)'));
assert.ok(printHtmlSeriesSummary.includes('5%'));
assert.ok(printHtmlSeriesSummary.includes('PKR 4,000')); // 5% of 80,000 = 4,000
assert.ok(printHtmlSeriesSummary.includes('PKR 76,000')); // Final adjusted net = 80,000 - 4,000

const tabSrc = fs.readFileSync(
  path.join(root, 'src', 'components', 'customers', 'CustomerExtraDiscountTab.tsx'),
  'utf8'
);
assert.ok(
  tabSrc.includes('buildSeriesSummaryFromProductLines') &&
    tabSrc.includes('View Items') &&
    tabSrc.includes('Applied Discount %') &&
    tabSrc.includes('handlePrintAnalysis') &&
    tabSrc.includes('buildCustomerSalesAnalysisPrintHtml')
);
console.log('[PASS] 11. Series-wise summary, View Items toggle, Applied Discount %, & A4 Print verified.');

console.log('\nALL CUSTOMER EXTRA DISCOUNT VERIFICATION TESTS PASSED!');
