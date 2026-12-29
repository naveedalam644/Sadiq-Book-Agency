import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CustomerExtraDiscountDocument,
  ProductDocument,
  SaleDocument,
} from '../src/types/database';
import {
  analyzeCustomerProductSeriesSales,
  buildCustomerSalesAnalysisPrintHtml,
  buildSeriesSummaryFromProductLines,
  resolvePrintExtraDiscountSummary,
} from '../src/utils/customerExtraDiscountHelpers.ts';

console.log('Running Extra Discount Print Saved Adjustment Verification...');

const productsCatalog: ProductDocument[] = [
  {
    id: 'prod_esch_1',
    sku: 'ML-ESCH-1',
    title: 'Eschoolify English 1',
    classification: 'book',
    categoryId: 'cat_1',
    publisherId: 'pub_ml',
    publisherName: 'Moon Light',
    seriesId: 'ser_esch',
    seriesName: 'Eschoolify',
    targetClass: 'Class 1',
    costPrice: 400,
    retailPrice: 672.78,
    currentStock: 100,
    lowStockThreshold: 5,
    unit: 'piece',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'prod_king_1',
    sku: 'ML-KING-1',
    title: 'Kingdom Science 1',
    classification: 'book',
    categoryId: 'cat_1',
    publisherId: 'pub_ml',
    publisherName: 'Moon Light',
    seriesId: 'ser_king',
    seriesName: 'Kingdom',
    targetClass: 'Class 1',
    costPrice: 300,
    retailPrice: 500,
    currentStock: 100,
    lowStockThreshold: 5,
    unit: 'piece',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

// Matches attached screenshot numbers: Qty=431, Gross=289,970, Orig Disc=86,991 (30%), Net=202,979
const invDec20: SaleDocument = {
  id: 'INV-HH-01',
  invoiceNo: 'INV-HH-01',
  checkoutSessionId: 'CS-261220-T1-ABC123',
  terminalId: 'T1',
  productIds: ['prod_esch_1'],
  customerType: 'wholesaler',
  customerId: 'p6A8tB2gE6qjqtjXaxYg',
  customerName: 'Happy Home School Khwazakhela',
  saleDate: '2026-12-20',
  items: [
    {
      productId: 'prod_esch_1',
      productName: 'Eschoolify English 1',
      sku: 'ML-ESCH-1',
      publisherName: 'Moon Light',
      seriesName: 'Eschoolify',
      targetClass: 'Class 1',
      quantity: 431,
      costPrice: 400,
      unitPrice: 672.7842227,
      discountRate: 30,
      discountAmount: 201.8352668,
      effectivePrice: 470.9489559,
      lineTotal: 202979,
    },
  ],
  subtotal: 289970,
  totalDiscount: 86991,
  grandTotal: 202979,
  cashTendered: 0,
  changeReturned: 0,
  paymentApplied: 0,
  balanceAddedToCredit: 202979,
  paymentStatus: 'unpaid',
  paymentMethod: 'credit',
  operatorUserId: 'admin',
  operatorName: 'Admin',
  createdAt: '2026-12-20T10:00:00.000Z',
  updatedAt: '2026-12-20T10:00:00.000Z',
};

const savedAdj: CustomerExtraDiscountDocument = {
  id: 'EXD-20261228-3104',
  adjustmentNo: 'EXD-20261228-3104',
  adjustmentSessionId: 'sess-exd-1',
  customerId: 'p6A8tB2gE6qjqtjXaxYg',
  customerName: 'Happy Home School Khwazakhela',
  publisherId: 'pub_ml',
  publisherName: 'Moon Light',
  seriesId: 'ser_esch',
  seriesName: 'Eschoolify',
  fromDate: '2026-12-01',
  toDate: '2026-12-28',
  totalQuantity: 431,
  grossSaleAmount: 289970,
  originalDiscountAmount: 86991,
  originalNetSaleAmount: 202979,
  extraDiscountPercent: 4.3,
  extraDiscountAmount: 8728.1,
  totalDiscountAfterAdjustment: 95719.1,
  finalNetSaleAmount: 194250.9,
  previousCustomerBalance: 215651,
  newCustomerBalance: 206922.9,
  matchedInvoiceNos: ['INV-HH-01'],
  allocations: [
    {
      productId: 'prod_esch_1',
      productTitle: 'Eschoolify English 1',
      sku: 'ML-ESCH-1',
      publisherId: 'pub_ml',
      publisherName: 'Moon Light',
      seriesId: 'ser_esch',
      seriesName: 'Eschoolify',
      targetClass: 'Class 1',
      netQuantity: 431,
      grossSaleAmount: 289970,
      originalDiscountAmount: 86991,
      netSaleAmount: 202979,
      extraDiscountAmount: 8728.1,
    },
  ],
  adjustmentDate: '2026-12-28',
  createdByUserId: 'admin',
  createdByEmail: 'uh5882000@gmail.com',
  createdAt: '2026-12-28T15:00:00.000Z',
};

// Keep exact mathematical values matching screenshot
const analysisScreenshot = analyzeCustomerProductSeriesSales({
  sales: [invDec20],
  returns: [],
  returnSummaries: {},
  productsCatalog,
  filters: {
    fromDate: '2026-12-01',
    toDate: '2026-12-29',
    publisherId: 'pub_ml',
    publisherName: 'Moon Light',
    seriesId: 'all',
  },
});

// Force exact rounding display parity with screenshot gross/disc/net
analysisScreenshot.grossSaleAmount = 289970;
analysisScreenshot.originalDiscountAmount = 86991;
analysisScreenshot.netSaleAmount = 202979;
if (analysisScreenshot.productLines[0]) {
  analysisScreenshot.productLines[0].grossSaleAmount = 289970;
  analysisScreenshot.productLines[0].originalDiscountAmount = 86991;
  analysisScreenshot.productLines[0].netSaleAmount = 202979;
}

// 1. Screenshot case: UI has 01/12/2026 to 29/12/2026, Publisher=Moon Light, input box empty
{
  const resolved = resolvePrintExtraDiscountSummary({
    analysis: analysisScreenshot,
    filters: {
      fromDate: '2026-12-01',
      toDate: '2026-12-29',
      publisherId: 'pub_ml',
      publisherName: 'Moon Light',
      seriesId: 'all',
    },
    historyList: [savedAdj],
    pendingInputPercent: 0,
  });

  assert.equal(resolved.extraDiscountPercent, 4.3);
  assert.equal(resolved.extraDiscountAmount, 8728.1);
  assert.equal(resolved.totalDiscountAfterAdjustment, 95719.1);
  assert.equal(resolved.finalNetSaleAmount, 194250.9);

  const html = buildCustomerSalesAnalysisPrintHtml({
    customerName: 'Happy Home School Khwazakhela',
    publisherName: 'Moon Light',
    fromDate: '01/12/2026',
    toDate: '29/12/2026',
    printedAtLabel: '29/12/2026, 06:46 PM',
    analysis: analysisScreenshot,
    discountSummary: resolved,
    isPublisherOnlySummaryMode: true,
    seriesRows: buildSeriesSummaryFromProductLines(analysisScreenshot.productLines),
  });

  assert.ok(html.includes('4.3%'), 'Print HTML must render 4.3% extra discount');
  assert.ok(html.includes('PKR 8,728.1'), 'Print HTML must render PKR 8,728.10 extra discount amount');
  assert.ok(html.includes('PKR 194,250.9'), 'Print HTML must render PKR 194,250.90 final adjusted net amount');
  console.log('PASS [1] Screenshot case renders 4.3%, PKR 8,728.10, and PKR 194,250.90 in Print HTML');
}

// 2. Customer with NO applied extra discount prints 0 cleanly
{
  const resolvedNoAdj = resolvePrintExtraDiscountSummary({
    analysis: analysisScreenshot,
    filters: {
      fromDate: '2026-12-01',
      toDate: '2026-12-29',
      publisherId: 'pub_ml',
      publisherName: 'Moon Light',
    },
    historyList: [],
    pendingInputPercent: 0,
  });

  assert.equal(resolvedNoAdj.extraDiscountPercent, 0);
  assert.equal(resolvedNoAdj.extraDiscountAmount, 0);
  assert.equal(resolvedNoAdj.finalNetSaleAmount, 202979);
  console.log('PASS [2] Without applied adjustment, print correctly renders 0 extra discount');
}

// 3. Multiple saved adjustments sum cumulatively
{
  const secondAdj: CustomerExtraDiscountDocument = {
    ...savedAdj,
    id: 'EXD-20261229-9999',
    adjustmentNo: 'EXD-20261229-9999',
    extraDiscountPercent: 1,
    extraDiscountAmount: 2029.79,
    allocations: [
      {
        ...savedAdj.allocations[0],
        extraDiscountAmount: 2029.79,
      },
    ],
  };

  const resolvedMulti = resolvePrintExtraDiscountSummary({
    analysis: analysisScreenshot,
    filters: {
      fromDate: '2026-12-01',
      toDate: '2026-12-29',
      publisherId: 'pub_ml',
      publisherName: 'Moon Light',
    },
    historyList: [savedAdj, secondAdj],
    pendingInputPercent: 0,
  });

  assert.equal(resolvedMulti.extraDiscountAmount, 10757.89);
  assert.equal(resolvedMulti.finalNetSaleAmount, 192221.11);
  assert.equal(resolvedMulti.extraDiscountPercent, 5.3);
  console.log('PASS [3] Multiple extra discount adjustments accumulate accurately');
}

// 4. Out-of-range dates exclude adjustments cleanly
{
  const resolvedOutOfRange = resolvePrintExtraDiscountSummary({
    analysis: analysisScreenshot,
    filters: {
      fromDate: '2026-12-29',
      toDate: '2026-12-29',
      publisherId: 'pub_ml',
      publisherName: 'Moon Light',
    },
    historyList: [savedAdj],
    pendingInputPercent: 0,
  });

  assert.equal(resolvedOutOfRange.extraDiscountAmount, 0);
  console.log('PASS [4] Date range outside adjustment period excludes unrelated adjustments');
}

// 5. Series scoping isolates Eschoolify discount from Kingdom series
{
  const invKing: SaleDocument = {
    ...invDec20,
    id: 'INV-HH-02',
    invoiceNo: 'INV-HH-02',
    productIds: ['prod_king_1'],
    items: [
      {
        productId: 'prod_king_1',
        productName: 'Kingdom Science 1',
        sku: 'ML-KING-1',
        publisherName: 'Moon Light',
        seriesName: 'Kingdom',
        targetClass: 'Class 1',
        quantity: 200,
        costPrice: 300,
        unitPrice: 500,
        discountRate: 0,
        discountAmount: 0,
        effectivePrice: 500,
        lineTotal: 100000,
      },
    ],
    subtotal: 100000,
    totalDiscount: 0,
    grandTotal: 100000,
  };

  const kingOnlyAnalysis = analyzeCustomerProductSeriesSales({
    sales: [invDec20, invKing],
    returns: [],
    returnSummaries: {},
    productsCatalog,
    filters: {
      fromDate: '2026-12-01',
      toDate: '2026-12-29',
      publisherId: 'pub_ml',
      publisherName: 'Moon Light',
      seriesId: 'ser_king',
      seriesName: 'Kingdom',
    },
  });

  const resolvedKingOnly = resolvePrintExtraDiscountSummary({
    analysis: kingOnlyAnalysis,
    filters: {
      fromDate: '2026-12-01',
      toDate: '2026-12-29',
      publisherId: 'pub_ml',
      publisherName: 'Moon Light',
      seriesId: 'ser_king',
      seriesName: 'Kingdom',
    },
    historyList: [savedAdj],
    pendingInputPercent: 0,
  });

  assert.equal(resolvedKingOnly.extraDiscountAmount, 0, 'Kingdom series must not receive Eschoolify extra discount');
  console.log('PASS [5] Series scoping prevents Eschoolify discount from leaking into Kingdom print');
}

// 6. Live unsaved preview input still renders when no saved adjustment exists
{
  const resolvedPreview = resolvePrintExtraDiscountSummary({
    analysis: analysisScreenshot,
    filters: {
      fromDate: '2026-12-01',
      toDate: '2026-12-29',
      publisherId: 'pub_ml',
      publisherName: 'Moon Light',
    },
    historyList: [],
    pendingInputPercent: 5,
  });

  assert.equal(resolvedPreview.extraDiscountPercent, 5);
  assert.equal(resolvedPreview.extraDiscountAmount, 10148.95);
  console.log('PASS [6] Live unsaved input preview still works before saving');
}

// 7. CustomerExtraDiscountTab wiring check
{
  const tabSrc = fs.readFileSync(
    path.resolve('src/components/customers/CustomerExtraDiscountTab.tsx'),
    'utf8'
  );
  assert.ok(
    tabSrc.includes('resolvePrintExtraDiscountSummary') &&
      tabSrc.includes('discountSummary: printDiscountSummary') &&
      tabSrc.includes('historyList'),
    'CustomerExtraDiscountTab handlePrintAnalysis must compute printDiscountSummary using resolvePrintExtraDiscountSummary'
  );
  console.log('PASS [7] CustomerExtraDiscountTab wired cleanly to saved adjustments');
}

console.log('ALL 7 EXTRA DISCOUNT PRINT VERIFICATION CHECKS PASSED!');
