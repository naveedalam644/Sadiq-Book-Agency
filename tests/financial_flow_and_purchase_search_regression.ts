import assert from 'node:assert/strict';
import {
  addOrIncrementPurchaseItem,
  updatePurchaseItemField,
  calculatePurchaseUnitCost,
  calculatePurchaseInvoiceTotals,
  roundPurchaseLineTotal,
  resolvePurchasePaidAndRemaining,
  reconcileSupplierAccountTotals,
  filterAndSortPurchases,
  matchesPurchaseSearchTerm,
  type PurchaseItemRow,
} from '../src/utils/purchaseFormHelpers.ts';
import { computePublisherAnalyticsReportData } from '../src/utils/publisherAnalyticsHelpers.ts';
import { reconcileCashDrawerRecords } from '../src/services/dailyCashClosingService.ts';
import {
  calculateOperatingProfitLossMetrics,
  calculateCashFlowMetrics,
  calculateSupplierPayablesMetrics,
  calculateCustomerReceivablesMetrics,
  calculateFullAccountingReconciliation,
} from '../src/services/financialReportService.ts';
import { roundUnitCost } from '../src/services/stockBatchService.ts';
import type {
  PurchaseDocument,
  SupplierDocument,
  PaymentDocument,
  ExpenseDocument,
  ProductDocument,
  PublisherDocument,
  SaleDocument,
  StockBatchDocument,
} from '../src/types/database.ts';
import type {
  SalesReportData,
  PurchaseReportData,
} from '../src/types/reports.ts';

console.log('=== FINANCIAL ACCOUNTING CONSISTENCY & PURCHASE SEARCH REGRESSION SUITE ===\n');

// ---------------------------------------------------------------------------
// 1. Purchase Creation, Update & Decimal Precision
// ---------------------------------------------------------------------------
const prodA: ProductDocument = {
  id: 'prod_a',
  title: 'Panj Sura Small',
  sku: 'AG-035',
  classification: 'book',
  publisherId: 'pub_ag',
  publisherName: 'Al Gaba',
  retailPrice: 35,
  costPrice: 20.13, // 2-decimal catalog value must not cause premature rounding
  publisherDiscountPercent: 42.5,
  currentStock: 0,
  lowStockThreshold: 10,
  isActive: true,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};
const prodB: ProductDocument = {
  ...prodA,
  id: 'prod_b',
  title: 'Panj Sura Big',
  sku: 'AG-135',
  retailPrice: 135,
  costPrice: 77.63,
};

let rows: PurchaseItemRow[] = [];
rows = addOrIncrementPurchaseItem(rows, prodA, 100).updatedItems;
rows = addOrIncrementPurchaseItem(rows, prodB, 200).updatedItems;
assert.equal(rows[0].unitCost, 20.125);
assert.equal(rows[0].totalCost, 2012.5);
assert.equal(rows[1].unitCost, 77.625);
assert.equal(rows[1].totalCost, 15525);

// Update quantity & bill discount
rows[0] = updatePurchaseItemField(rows[0], 'quantity', 300);
assert.equal(rows[0].totalCost, 6037.5);
const invTotals = calculatePurchaseInvoiceTotals(rows, 100, 0);
assert.equal(invTotals.subtotal, 21562.5);
assert.equal(invTotals.grandTotal, 21462.5);
assert.equal(invTotals.remainingBalance, 21462.5);
console.log('[PASS] 1 & 8: Purchase intake math and 6-decimal unit-cost precision verified.');

// ---------------------------------------------------------------------------
// 2 & 3. Cash vs Credit Purchase + Supplier Settlement Reconciliation
// ---------------------------------------------------------------------------
const cashCheck = resolvePurchasePaidAndRemaining(50000, 0, 'cash');
assert.equal(cashCheck.paidAmount, 50000);
assert.equal(cashCheck.remainingBalance, 0, 'Cash purchase must not create supplier debt');

const creditCheck = resolvePurchasePaidAndRemaining(50000, 12000, 'credit');
assert.equal(creditCheck.paidAmount, 12000);
assert.equal(creditCheck.remainingBalance, 38000);

const supAlGaba: SupplierDocument = {
  id: 'oyvgTp6vlbFwVu2GAMt9',
  companyName: 'Al-Gaba',
  contactPerson: 'Gaba Office',
  phone: '0300-1111111',
  currentBalance: 0,
  isActive: true,
  createdAt: '2026-11-10T00:00:00.000Z',
};

const pCredit: PurchaseDocument = {
  id: 'pur_cred_1',
  purchaseInvoiceNo: 'PUR-2026-8001',
  supplierId: supAlGaba.id,
  supplierName: supAlGaba.companyName,
  purchaseDate: '2026-12-21',
  createdAt: '2026-12-21T09:00:00.000Z',
  subtotal: 21562.5,
  discountAmount: 0,
  grandTotal: 21562.5,
  paidAmount: 0,
  remainingBalance: 21562.5,
  paymentMethod: 'credit',
  receivedByUserId: 'admin',
  items: [
    {
      productId: 'prod_a',
      productName: 'Panj Sura Small',
      sku: 'AG-035',
      publisherId: 'pub_ag',
      publisherName: 'Al Gaba',
      quantity: 100,
      mrp: 35,
      publisherDiscountPercent: 42.5,
      unitCost: 20.125,
      totalCost: 2012.5,
    },
    {
      productId: 'prod_nce_1',
      productName: 'NCE Phonics',
      sku: 'NCE-001',
      publisherId: 'pub_nce',
      publisherName: 'NCE',
      quantity: 100,
      mrp: 300,
      publisherDiscountPercent: 34.83,
      unitCost: 195.5,
      totalCost: 19550,
    },
  ],
};

const pCash: PurchaseDocument = {
  id: 'pur_cash_1',
  purchaseInvoiceNo: 'PUR-2026-8002',
  supplierId: supAlGaba.id,
  supplierName: supAlGaba.companyName,
  purchaseDate: '2026-12-21',
  createdAt: '2026-12-21T10:00:00.000Z',
  subtotal: 15525,
  discountAmount: 0,
  grandTotal: 15525,
  paidAmount: 15525,
  remainingBalance: 0,
  paymentMethod: 'cash',
  receivedByUserId: 'admin',
  items: [
    {
      productId: 'prod_b',
      productName: 'Panj Sura Big',
      sku: 'AG-135',
      publisherId: 'pub_ag',
      publisherName: 'Al Gaba',
      quantity: 200,
      mrp: 135,
      publisherDiscountPercent: 42.5,
      unitCost: 77.625,
      totalCost: 15525,
    },
  ],
};

const supSettlement: PaymentDocument = {
  id: 'pay_sup_1',
  receiptNo: 'SUP-PAY-2026-0001',
  targetType: 'supplier_payable',
  referenceId: supAlGaba.id,
  partyName: supAlGaba.companyName,
  amount: 10000,
  paymentMode: 'cash',
  paymentDate: '2026-12-21',
  receivedByUserId: 'admin',
  createdAt: '2026-12-21T11:00:00.000Z',
};

const supAfter: SupplierDocument = {
  ...supAlGaba,
  currentBalance: roundPurchaseLineTotal(pCredit.remainingBalance - supSettlement.amount), // 11562.50
};
const supRecon = reconcileSupplierAccountTotals(supAfter, [pCredit, pCash], [supSettlement]);
assert.equal(supRecon.totalPurchased, 37087.5);
assert.equal(supRecon.expectedPayableBalance, 11562.5);
assert.equal(supRecon.recordedCurrentBalance, 11562.5);
assert.equal(supRecon.isReconciled, true);

const payablesReport = calculateSupplierPayablesMetrics(
  [supAfter],
  [pCredit, pCash],
  '2026-12-21',
  { searchTerm: 'Al Gaba' }
);
assert.equal(payablesReport.suppliers.length, 1, 'Payables report normalized search matches Al-Gaba');
assert.equal(payablesReport.summary.totalOutstandingPayables, 11562.5);
assert.equal(payablesReport.suppliers[0].totalSettlementPaid, 10000);
console.log('[PASS] 2 & 3: Cash vs credit purchase and Supplier Payable outstanding + settlements reconcile cleanly.');

// ---------------------------------------------------------------------------
// 4 & 5. Publisher Attribution & COGS Consistency (Analytics vs P&L)
// ---------------------------------------------------------------------------
const prodNce: ProductDocument = {
  ...prodA,
  id: 'prod_nce_1',
  title: 'NCE Phonics',
  sku: 'NCE-001',
  publisherId: 'pub_nce',
  publisherName: 'NCE',
  costPrice: 195.5,
  retailPrice: 300,
};
const publishers: PublisherDocument[] = [
  { id: 'pub_ag', name: 'Al Gaba', defaultDiscountPercent: 42.5, isActive: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
  { id: 'pub_nce', name: 'NCE', defaultDiscountPercent: 25, isActive: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
];

// Even if historical sale had 2-decimal rounded `costPrice: 20.13`, `batchesDepleted` holds 6-decimal `20.125`:
const exactUnit = roundUnitCost(calculatePurchaseUnitCost(35, 42.5));
assert.equal(exactUnit, 20.125);

const saleDoc: SaleDocument = {
  id: 'sale_1',
  invoiceNo: 'INV-20261221-0001',
  saleType: 'parchon',
  customerName: 'Counter Cash Customer',
  items: [
    {
      productId: 'prod_a',
      productTitle: 'Panj Sura Small',
      sku: 'AG-035',
      publisherName: 'Al Gaba',
      quantity: 100,
      unitPrice: 35,
      lineTotal: 3500,
      costPrice: 20.13, // legacy 2-decimal snapshot
      batchesDepleted: [{ batchId: 'BATCH_1', quantity: 100, unitCost: exactUnit }],
    },
    {
      productId: 'prod_nce_1',
      productTitle: 'NCE Phonics',
      sku: 'NCE-001',
      publisherName: 'NCE',
      quantity: 10,
      unitPrice: 270,
      lineTotal: 2700,
      costPrice: 195.5,
      batchesDepleted: [{ batchId: 'BATCH_2', quantity: 10, unitCost: 195.5 }],
    },
  ],
  subtotal: 6200,
  discountTotal: 0,
  grandTotal: 6200,
  paymentApplied: 6200,
  balanceAddedToCredit: 0,
  paymentMethod: 'cash',
  terminalId: 'T1',
  cashierId: 'admin',
  saleDate: '2026-12-21',
  createdAt: '2026-12-21T10:30:00.000Z',
};

const batch1: StockBatchDocument = {
  id: 'BATCH_1',
  productId: 'prod_a',
  productTitle: 'Panj Sura Small',
  purchaseId: pCredit.id,
  purchaseInvoiceNo: pCredit.purchaseInvoiceNo,
  purchaseDate: pCredit.purchaseDate,
  quantityPurchased: 100,
  remainingQuantity: 0,
  mrp: 35,
  publisherDiscountPercent: 42.5,
  unitCost: 20.125,
  totalCost: 2012.5,
  batchType: 'purchase',
  createdAt: pCredit.createdAt,
  updatedAt: pCredit.createdAt,
};

const pubAnalytics = computePublisherAnalyticsReportData({
  products: [prodA, prodB, prodNce],
  publishers,
  stockBatches: [batch1],
  purchases: [pCredit, pCash],
  sales: [saleDoc],
  returns: [],
  startDate: '2026-12-01',
  endDate: '2026-12-31',
});

const agPub = pubAnalytics.publishers.find((p) => p.publisherName === 'Al Gaba')!;
const ncePub = pubAnalytics.publishers.find((p) => p.publisherName === 'NCE')!;
assert.equal(agPub.totalPurchasedAmount, roundPurchaseLineTotal(2012.5 + 15525), 'Al Gaba analytics excludes NCE item cost from pCredit');
assert.equal(ncePub.totalPurchasedAmount, 19550, 'NCE analytics receives exact NCE item cost from Al-Gaba bill');
assert.equal(agPub.costOfGoodsSold, 2012.5, 'Al Gaba COGS uses 20.125 batch depletion = 2012.50');
assert.equal(ncePub.costOfGoodsSold, 1955, 'NCE COGS = 1955.00');

const expenseCash: ExpenseDocument = {
  id: 'exp_1',
  expenseCategory: 'electricity',
  title: 'Electricity Bill',
  amount: 500,
  paymentMode: 'cash',
  expenseDate: '2026-12-21',
  createdAt: '2026-12-21T12:00:00.000Z',
};

const plMetrics = calculateOperatingProfitLossMetrics(
  [saleDoc],
  [],
  [expenseCash],
  { startDate: '2026-12-21', endDate: '2026-12-21', label: 'Today' }
);
const analyticsTotalCogs = roundPurchaseLineTotal(agPub.costOfGoodsSold + ncePub.costOfGoodsSold);
assert.equal(plMetrics.summary.netCOGS, analyticsTotalCogs, 'P&L netCOGS (3967.50) must match Publisher Analytics COGS (3967.50) identically');
assert.equal(plMetrics.summary.grossProfit, roundPurchaseLineTotal(6200 - 3967.5));
assert.equal(plMetrics.summary.totalOperatingExpenses, 500, 'Purchases & supplier settlements must NEVER mix into Operating Expenses');
assert.equal(plMetrics.summary.operatingProfit, roundPurchaseLineTotal(6200 - 3967.5 - 500));
console.log('[PASS] 4 & 5: Publisher attribution and P&L vs Publisher Analytics COGS (PKR 3,967.50) match identically.');

// ---------------------------------------------------------------------------
// 6 & 7. Expenses, Daily Cash Closing, Cash Flow & Full Accounting Reconciliation
// ---------------------------------------------------------------------------
const directSalePayment: PaymentDocument = {
  id: 'pay_sale_1',
  receiptNo: 'REC-001',
  targetType: 'direct_sale',
  referenceId: saleDoc.id,
  partyName: 'Counter Cash Customer',
  amount: 6200,
  paymentMode: 'cash',
  paymentDate: '2026-12-21',
  receivedByUserId: 'admin',
  createdAt: '2026-12-21T10:30:00.000Z',
};

const openingFloat = 50000;
const paymentsForDay = [directSalePayment, supSettlement];
const expensesForDay = [expenseCash];
const purchasesForDay = [pCredit, pCash];

// Snapshot inputs before calling accounting functions (guaranteeing zero mutation)
const snapshotPurchases = JSON.stringify(purchasesForDay);

const closingRec = reconcileCashDrawerRecords(
  paymentsForDay,
  expensesForDay,
  purchasesForDay,
  openingFloat
);
const cashFlowRep = calculateCashFlowMetrics(
  paymentsForDay,
  expensesForDay,
  purchasesForDay,
  { startDate: '2026-12-21', endDate: '2026-12-21', label: 'Today' },
  openingFloat
);

assert.equal(closingRec.cashExpensesAmount, 500);
assert.equal(closingRec.cashSupplierPurchasesAmount, 15525, 'Cash purchase (15525) reduces drawer; unpaid credit purchase (21562.50) does NOT');
assert.equal(closingRec.cashSupplierSettlementsAmount, 10000, 'Cash supplier settlement reduces drawer');
assert.equal(closingRec.totalCashOutflows, 26025, '500 + 15525 + 10000 = 26025');
assert.equal(cashFlowRep.summary.totalCashOutflows, closingRec.totalCashOutflows, 'Daily Closing outflows must match Cash Flow Report outflows');
assert.equal(closingRec.expectedClosingDrawerCash, roundPurchaseLineTotal(openingFloat + 6200 - 26025));
assert.equal(cashFlowRep.summary.expectedClosingDrawerCash, closingRec.expectedClosingDrawerCash, 'Daily Closing expected drawer cash must equal Cash Flow Report closing cash');

// Verify Module 6.8 Full Reconciliation across all reports
const mockSalesReport: SalesReportData = {
  dateRange: { startDate: '2026-12-21', endDate: '2026-12-21', label: 'Today' },
  summary: {
    totalGrossSales: 6200,
    totalSalesReturns: 0,
    netSales: 6200,
    totalCashSales: 6200,
    totalCreditSales: 0,
    totalBankSales: 0,
    totalDiscountGiven: 0,
    actualCashReceived: 6200,
    totalOutstandingCredit: 0,
    totalInvoicesCount: 1,
    totalReturnsCount: 0,
    averageSaleValue: 6200,
  },
  paymentBreakdown: [],
  dailySummaries: [],
  topCustomers: [],
};
const mockPurchaseReport: PurchaseReportData = {
  dateRange: { startDate: '2026-12-21', endDate: '2026-12-21', label: 'Today' },
  summary: {
    totalPurchaseValue: 37087.5,
    totalCashPurchases: 15525,
    totalCreditPurchases: 21562.5,
    totalBankPurchases: 0,
    totalPaidAmount: 15525,
    totalOutstandingBalance: 21562.5,
    totalPurchaseReturns: 0,
    purchaseReturnsNote: 'None',
    netPurchases: 37087.5,
    totalInvoicesCount: 2,
    averageInvoiceValue: 18543.75,
  },
  supplierSummaries: [],
  dateSummaries: [],
  invoicesCount: 2,
};
const recReceivables = calculateCustomerReceivablesMetrics([], [], '2026-12-21');
const fullRec = calculateFullAccountingReconciliation(
  mockSalesReport,
  mockPurchaseReport,
  plMetrics,
  cashFlowRep,
  recReceivables,
  payablesReport,
  { startDate: '2026-12-21', endDate: '2026-12-21', label: 'Today' },
  openingFloat
);
assert.equal(fullRec.isAllBalanced, true, `Full accounting reconciliation must balance (discrepancy: ${fullRec.totalDiscrepancy})`);
assert.equal(fullRec.totalDiscrepancy, 0);
assert.equal(JSON.stringify(purchasesForDay), snapshotPurchases, 'Input historical purchases must remain completely unmutated');
console.log('[PASS] 6, 7 & 12: Daily Closing, Cash Flow, P&L & Full Reconciliation balanced cleanly with zero record mutation.');

// ---------------------------------------------------------------------------
// 9, 10 & 11. Global Search Across >25 Pages + Combined Filters + Deduplication
// ---------------------------------------------------------------------------
// Create 60 bills (far exceeding 25 page size): 15 Moon Light + 35 Al-Gaba + 10 Oxford
const moonLight60: PurchaseDocument[] = Array.from({ length: 15 }, (_, idx) => ({
  id: idx === 14 ? 'dWdmSQblKh7j1NsPfbWN' : `ml_doc_${idx + 1}`,
  purchaseInvoiceNo: idx === 14 ? 'PUR-2026-3451' : `ML-${100 + idx}`,
  supplierId: 'mdqXgJkQCdiOo0b1bdpD',
  supplierName: 'Moon Light Publisher',
  purchaseDate: idx < 5 ? '2026-12-20' : '2026-11-24',
  createdAt: `2026-${idx < 5 ? '12-20' : '11-24'}T${String(23 - idx).padStart(2, '0')}:00:00.000Z`,
  subtotal: 10000,
  discountAmount: 0,
  grandTotal: 10000,
  paidAmount: 0,
  remainingBalance: 10000,
  paymentMethod: idx % 2 === 0 ? 'credit' : 'cash',
  receivedByUserId: 'admin',
  items: [
    {
      productId: `p_ml_${idx}`,
      productName: idx === 14 ? 'Islamiat Class 1' : `Moon Book ${idx + 1}`,
      sku: `ML-SKU-${idx + 1}`,
      publisherName: 'Moon Light',
      quantity: 10,
      unitCost: 1000,
      totalCost: 10000,
    },
  ],
}));

const alGaba60: PurchaseDocument[] = Array.from({ length: 35 }, (_, idx) => ({
  id: idx === 34 ? 'qZ8bhFCmT75yxC1xvr0R' : `ag_doc_${idx + 1}`,
  purchaseInvoiceNo: idx === 34 ? '5153' : `AG-${200 + idx}`,
  supplierId: 'oyvgTp6vlbFwVu2GAMt9',
  supplierName: 'Al-Gaba',
  purchaseDate: idx < 10 ? '2026-12-15' : '2026-11-20',
  createdAt: `2026-${idx < 10 ? '12-15' : '11-20'}T${String(idx % 24).padStart(2, '0')}:15:00.000Z`,
  subtotal: 5000,
  discountAmount: 0,
  grandTotal: 5000,
  paidAmount: 0,
  remainingBalance: 5000,
  paymentMethod: 'credit',
  receivedByUserId: 'admin',
  items: [
    {
      productId: `p_ag_${idx}`,
      productName: idx === 34 ? 'Phonics NCE' : `Panj Sura ${idx + 1}`,
      sku: `AG-SKU-${idx + 1}`,
      publisherName: idx === 34 ? 'NCE' : 'Al Gaba',
      quantity: 5,
      unitCost: 1000,
      totalCost: 5000,
    },
  ],
}));

const oxford10: PurchaseDocument[] = Array.from({ length: 10 }, (_, idx) => ({
  id: `ox_doc_${idx + 1}`,
  purchaseInvoiceNo: `OX-${idx + 1}`,
  supplierId: 'G1e0MzE5DzmtydLQsjV8',
  supplierName: 'Oxford University Press',
  purchaseDate: '2026-12-21',
  createdAt: `2026-12-21T0${idx}:00:00.000Z`,
  subtotal: 8000,
  discountAmount: 0,
  grandTotal: 8000,
  paidAmount: 0,
  remainingBalance: 8000,
  paymentMethod: 'credit',
  receivedByUserId: 'admin',
  items: [
    {
      productId: `p_ox_${idx}`,
      productName: `Oxford English ${idx + 1}`,
      sku: `OX-SKU-${idx + 1}`,
      publisherName: 'Oxford',
      quantity: 10,
      unitCost: 800,
      totalCost: 8000,
    },
  ],
}));

// Inject duplicate entry deliberately to verify deduplication invariant
const datasetWithDup = [...oxford10, ...alGaba60, ...moonLight60, alGaba60[0]];

// Searching "Moon Light" must return ALL 15 matching bills together (not truncated at page 1)
const mlAll = filterAndSortPurchases(datasetWithDup, { searchTerm: 'Moon Light' });
assert.equal(mlAll.length, 15);

// Searching "Al Gaba" (without hyphen) must return ALL 35 Al-Gaba bills together (>25 page limit!) with zero duplicates
const agAll = filterAndSortPurchases(datasetWithDup, { searchTerm: 'Al Gaba' });
assert.equal(agAll.length, 35, 'Search must return all 35 Al-Gaba bills together without Page 2 cutoff or duplicates');

// Searching by Purchase Document ID must match directly
assert.equal(matchesPurchaseSearchTerm(moonLight60[14], 'dWdmSQblKh7j1NsPfbWN'), true);
const byDocId = filterAndSortPurchases(datasetWithDup, { searchTerm: 'dWdmSQblKh7j1NsPfbWN' });
assert.equal(byDocId.length, 1);
assert.equal(byDocId[0].purchaseInvoiceNo, 'PUR-2026-3451');

// Searching by SKU must match across pages
const bySku = filterAndSortPurchases(datasetWithDup, { searchTerm: 'AG-SKU-35' });
assert.equal(bySku.length, 1);
assert.equal(bySku[0].purchaseInvoiceNo, '5153');

// Combined Search + Supplier + Payment + Date Filter
const combined = filterAndSortPurchases(datasetWithDup, {
  supplierId: 'mdqXgJkQCdiOo0b1bdpD',
  paymentMethod: 'credit',
  startDate: '2026-11-24',
  endDate: '2026-11-24',
  searchTerm: 'Moon Light',
});
assert.equal(combined.length, 5);
assert.ok(combined.every((p) => p.purchaseDate === '2026-11-24' && p.paymentMethod === 'credit'));

// Verify descending newest-first sort order across combined search results
for (let i = 1; i < agAll.length; i++) {
  const prevT = new Date(agAll[i - 1].createdAt).getTime();
  const currT = new Date(agAll[i].createdAt).getTime();
  assert.ok(prevT >= currT, 'Search results must preserve newest-first ordering');
}

// Clearing search restores complete deduplicated set
const cleared = filterAndSortPurchases(datasetWithDup, {});
assert.equal(cleared.length, 60);
console.log('[PASS] 9, 10 & 11: Global Purchase Search across >25 pages (all 35 Al-Gaba + 15 Moon Light + Purchase ID + SKU + combined filters + dedup) verified.');

console.log('\nALL FINANCIAL ACCOUNTING & PURCHASE SEARCH REGRESSION TESTS PASSED.');
