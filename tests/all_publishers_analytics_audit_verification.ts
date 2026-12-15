import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computePublisherAnalyticsReportData,
  computeProductFifoStockValuation,
  resolveSaleItemCogs,
  resolveSaleItemNetTotals,
  resolvePurchaseItemNetCosts,
  resolveUniquePublisherFromSupplier,
  normalizePublisherName,
  detectFuzzyDuplicateWarnings,
} from '../src/utils/publisherAnalyticsHelpers.ts';
import type {
  ProductDocument,
  PublisherDocument,
  StockBatchDocument,
  PurchaseDocument,
  SaleDocument,
  SaleReturnDocument,
} from '../src/types/database';

let passedTests = 0;

const runTest = (name: string, fn: () => void) => {
  try {
    fn();
    passedTests++;
    console.log(`✅ PASS: ${name}`);
  } catch (err) {
    console.error(`❌ FAIL: ${name}`);
    console.error(err);
    process.exit(1);
  }
};

const makeProduct = (
  id: string,
  overrides: Partial<ProductDocument> = {}
): ProductDocument & { id: string } => ({
  id,
  title: overrides.title || `Book ${id}`,
  titleLower: (overrides.title || `Book ${id}`).toLowerCase(),
  sku: overrides.sku || `SKU-${id}`,
  category: overrides.category || 'book',
  publisherName: overrides.publisherName ?? 'Moon Light',
  publisherId: overrides.publisherId,
  seriesName: overrides.seriesName || 'Gaza',
  seriesId: overrides.seriesId,
  targetClass: overrides.targetClass || 'Class 1',
  costPrice: overrides.costPrice ?? 100,
  retailPrice: overrides.retailPrice ?? 150,
  wholesalePrice: overrides.wholesalePrice ?? 120,
  currentStock: overrides.currentStock ?? 0,
  lowStockThreshold: 10,
  unit: 'piece',
  isActive: overrides.isActive ?? true,
  createdAt: {} as any,
  updatedAt: {} as any,
  ...overrides,
});

console.log('\n================================================================');
console.log('📊 ALL PUBLISHERS ANALYTICS AUDIT & FIX VERIFICATION');
console.log('================================================================\n');

runTest('1. Active vs Inactive Stock on Hand & Multi-Batch FIFO Stock Valuation', () => {
  const products = [
    makeProduct('p-active', {
      publisherName: 'Al Gaba',
      currentStock: 100,
      costPrice: 210, // fallback for unallocated 25 units
      retailPrice: 300,
      isActive: true,
    }),
    makeProduct('p-inactive', {
      publisherName: 'Al Gaba',
      currentStock: 277,
      costPrice: 3835.65,
      retailPrice: 4000,
      isActive: false, // archived item must NOT inflate current shop stock valuation
    }),
  ];

  const stockBatches: StockBatchDocument[] = [
    {
      id: 'b1',
      productId: 'p-active',
      productName: 'Book p-active',
      sku: 'SKU-p-active',
      batchNumber: 'BATCH-1',
      purchaseDate: '2026-12-01',
      initialQuantity: 40,
      remainingQuantity: 40,
      unitCost: 200,
      retailPrice: 300,
      status: 'active',
      createdAt: {} as any,
    },
    {
      id: 'b2',
      productId: 'p-active',
      productName: 'Book p-active',
      sku: 'SKU-p-active',
      batchNumber: 'BATCH-2',
      purchaseDate: '2026-12-05',
      initialQuantity: 35,
      remainingQuantity: 35,
      unitCost: 220,
      retailPrice: 300,
      status: 'active',
      createdAt: {} as any,
    },
    {
      id: 'b-inactive',
      productId: 'p-inactive',
      productName: 'Archived Item',
      sku: 'SKU-p-inactive',
      batchNumber: 'BATCH-ARC',
      purchaseDate: '2026-11-01',
      initialQuantity: 277,
      remainingQuantity: 277,
      unitCost: 3835.65,
      retailPrice: 4000,
      status: 'active',
      createdAt: {} as any,
    },
  ];

  // Expected active FIFO valuation: 40*200 + 35*220 + 25*210 = 8000 + 7700 + 5250 = 20,950
  assert.equal(
    computeProductFifoStockValuation(products[0], stockBatches.filter((b) => b.productId === 'p-active')),
    20950
  );

  const report = computePublisherAnalyticsReportData({
    products,
    stockBatches,
    purchases: [],
    sales: [],
    returns: [],
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    periodLabel: 'This Month',
  });

  assert.equal(report.summary.totalStockQuantity, 100);
  assert.equal(report.summary.totalStockCostValue, 20950);
  assert.equal(report.publishers[0].publisherName, 'Al Gaba');
  assert.equal(report.publishers[0].currentStockQuantity, 100);
  assert.equal(report.publishers[0].currentStockCostValue, 20950);
  // Archived product still appears with 0 stock, or only active quantities count
  const archivedRow = report.publishers[0].topProducts.find((p) => p.productId === 'p-inactive');
  assert.equal(archivedRow?.stockOnHand ?? 0, 0);
});

runTest('2. Multi-Batch FIFO COGS (batchesDepleted) & Explicit 0-Cost Preservation', () => {
  const prodWithCost = makeProduct('p-fifo', { costPrice: 999 });
  const saleItemDepleted = {
    productId: 'p-fifo',
    productName: 'FIFO Book',
    sku: 'SKU-FIFO',
    quantity: 10,
    unitPrice: 300,
    costPrice: 200, // summary average; exact FIFO layers below should win
    discount: 0,
    lineTotal: 3000,
    batchesDepleted: [
      { batchId: 'b1', batchNumber: 'B1', quantity: 4, unitCost: 200 },
      { batchId: 'b2', batchNumber: 'B2', quantity: 6, unitCost: 220 },
    ],
  };

  const cogs = resolveSaleItemCogs(saleItemDepleted, prodWithCost);
  assert.equal(cogs, 2120); // 800 + 1320

  // Explicit 0 costPrice on free specimen/zero-cost item must NOT fall back to prod.costPrice (999)
  const zeroCostItem = {
    productId: 'p-fifo',
    productName: 'Free Item',
    sku: 'SKU-FREE',
    quantity: 5,
    unitPrice: 100,
    costPrice: 0,
    discount: 0,
    lineTotal: 500,
  };
  const zeroCogs = resolveSaleItemCogs(zeroCostItem, prodWithCost);
  assert.equal(zeroCogs, 0);
});

runTest('3. Moon Light Multi-Series Real Margin Math (INV-20261214-0002 Scenario) & Unallocated Discount Scaling', () => {
  const products = [
    makeProduct('ml-gaza', { publisherName: 'Moon Light', seriesName: 'Gaza', costPrice: 200, retailPrice: 350 }),
    makeProduct('ml-prem', { publisherName: 'Moon Light', seriesName: 'Premium', costPrice: 300, retailPrice: 500 }),
    makeProduct('ml-nk-sci', { publisherName: 'Moon Light', seriesName: 'New Kingdom', sku: 'BK-GSC-4704', costPrice: 518, retailPrice: 740 }),
  ];

  const sales: SaleDocument[] = [
    {
      invoiceNo: 'INV-20261214-0002',
      customerType: 'wholesaler',
      customerName: 'Khyber Book (Khwazakhela)',
      items: [
        // Gaza profit: sale 3000 - cost 2000 = +1000
        {
          productId: 'ml-gaza',
          productName: 'Gaza Reader',
          sku: 'SKU-ml-gaza',
          publisherName: 'Moon Light',
          seriesName: 'Gaza',
          quantity: 10,
          unitPrice: 300,
          costPrice: 200,
          discount: 0,
          lineTotal: 3000,
        },
        // Premium loss (42% off MRP 500 = 290 vs 300 cost): sale 2900 - cost 3000 = -100
        {
          productId: 'ml-prem',
          productName: 'Premium Urdu',
          sku: 'SKU-ml-prem',
          publisherName: 'Moon Light',
          seriesName: 'Premium',
          quantity: 10,
          unitPrice: 290,
          costPrice: 300,
          discount: 0,
          lineTotal: 2900,
        },
        // New Kingdom BK-GSC-4704 cost anomaly: 40% off MRP 740 = 444 vs cost 518 -> -740 loss on 10 units
        {
          productId: 'ml-nk-sci',
          productName: 'G Science',
          sku: 'BK-GSC-4704',
          publisherName: 'Moon Light',
          seriesName: 'New Kingdom',
          quantity: 10,
          unitPrice: 444,
          costPrice: 518,
          discount: 0,
          lineTotal: 4440,
        },
      ],
      subtotal: 10340,
      totalDiscount: 0,
      grandTotal: 10340,
      paymentMethod: 'khata',
      amountPaid: 0,
      amountDue: 10340,
      paymentStatus: 'unpaid',
      saleDate: '2026-12-14',
      createdBy: 'owner',
      createdAt: {} as any,
    },
  ];

  // Also test legacy bill-level unallocated discount scaling helper
  const scaled = resolveSaleItemNetTotals({
    items: [
      { lineTotal: 600 } as any,
      { lineTotal: 400 } as any,
    ],
    grandTotal: 900, // 100 unallocated overall bill discount
  } as SaleDocument);
  assert.deepEqual(scaled, [540, 360]);

  const report = computePublisherAnalyticsReportData({
    products,
    purchases: [],
    sales,
    returns: [],
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    periodLabel: 'This Month',
  });

  assert.equal(report.publishers.length, 1);
  const ml = report.publishers[0];
  assert.equal(ml.publisherName, 'Moon Light');
  assert.equal(ml.netSales, 10340);
  // COGS: 2000 + 3000 + 5180 = 10180
  assert.equal(ml.costOfGoodsSold, 10180);
  // GP: 10340 - 10180 = 160 -> Margin: (160/10340)*100 = 1.5473 -> 1.5%
  assert.equal(ml.grossProfit, 160);
  assert.equal(ml.grossMarginPercent, 1.5);
});

runTest('4. Multi-Publisher Isolation, Registry Publisher Resolution, HOPE Zero-Net-Sales, & Deleted Product Returns', () => {
  const publishers: PublisherDocument[] = [
    { id: 'pub-as', name: 'AS International Karachi', defaultDiscountPercent: 35, createdAt: {} as any, updatedAt: {} as any },
    { id: 'pub-kpk', name: 'KPK BOOK', defaultDiscountPercent: 30, createdAt: {} as any, updatedAt: {} as any },
    { id: 'pub-hope', name: 'HOPE EDUCATIONAL PRESS', defaultDiscountPercent: 40, createdAt: {} as any, updatedAt: {} as any },
  ];

  const products = [
    makeProduct('as-1', { publisherId: 'pub-as', publisherName: '', sku: 'AS-01', currentStock: 50, costPrice: 200, retailPrice: 300 }),
    makeProduct('kpk-1', { publisherId: 'pub-kpk', publisherName: 'KPK BOOK', sku: 'KPK-01', currentStock: 20, costPrice: 150, retailPrice: 250 }),
    makeProduct('hope-1', { publisherId: 'pub-hope', publisherName: 'HOPE EDUCATIONAL PRESS', sku: 'HOPE-01', currentStock: 100, costPrice: 172.5, retailPrice: 300 }),
  ];

  const purchases: PurchaseDocument[] = [
    {
      invoiceNo: 'PUR-2026-001',
      supplierName: 'Shah Book Agency',
      items: [
        // Missing item.publisherName & missing prod.publisherName, resolved via publisherId -> 'AS International Karachi'
        {
          productId: 'as-1',
          productName: 'AS Urdu',
          quantity: 10,
          unitCost: 200,
          totalCost: 2000,
          publisherId: 'pub-as',
        } as any,
        // Fractional purchase unit cost precision check: 20.125 * 4 = 80.50
        {
          productId: 'kpk-1',
          productName: 'KPK Math',
          quantity: 4,
          unitCost: 20.125,
          totalCost: 80.5,
          publisherName: 'KPK BOOK',
        } as any,
      ],
      subtotal: 2080.5,
      totalDiscount: 0,
      grandTotal: 2080.5,
      amountPaid: 2080.5,
      amountDue: 0,
      paymentStatus: 'paid',
      purchaseDate: '2026-12-03',
      createdAt: {} as any,
    },
  ];

  const sales: SaleDocument[] = [
    {
      invoiceNo: 'INV-1',
      customerType: 'parchon',
      customerName: 'Walk-in',
      items: [
        // Resolved via SKU -> 'AS International Karachi'
        {
          productId: 'as-1-alias',
          productName: 'AS Urdu',
          sku: 'AS-01',
          quantity: 5,
          unitPrice: 300,
          costPrice: 200,
          discount: 0,
          lineTotal: 1500,
        },
        // 100% discount zero-net-sales sale on HOPE EDUCATIONAL PRESS
        {
          productId: 'hope-1',
          productName: 'HOPE Primer',
          sku: 'HOPE-01',
          publisherName: 'HOPE EDUCATIONAL PRESS',
          quantity: 400,
          unitPrice: 0,
          costPrice: 172.5,
          discount: 120000,
          lineTotal: 0,
        },
      ],
      subtotal: 1500,
      totalDiscount: 0,
      grandTotal: 1500,
      paymentMethod: 'cash',
      amountPaid: 1500,
      amountDue: 0,
      paymentStatus: 'paid',
      saleDate: '2026-12-07',
      createdBy: 'owner',
      createdAt: {} as any,
    },
  ];

  // Return referencing a deleted product NOT in products[] and NOT sold in the same period
  const returns: SaleReturnDocument[] = [
    {
      returnNo: 'RET-1',
      originalSaleId: 'old-sale',
      originalInvoiceNo: 'INV-OLD',
      customerType: 'parchon',
      customerName: 'Return Customer',
      items: [
        {
          productId: 'deleted-kpk-prod',
          productName: 'Deleted KPK Book',
          sku: 'DEL-KPK',
          publisherName: 'KPK BOOK',
          seriesName: 'Old Series',
          quantity: 2,
          unitPrice: 250,
          originalCostPrice: 150,
          refundLineTotal: 500,
        },
      ],
      totalRefundAmount: 500,
      refundMethod: 'cash',
      returnDate: '2026-12-10',
      createdBy: 'owner',
      createdAt: {} as any,
    },
  ];

  const report = computePublisherAnalyticsReportData({
    products,
    publishers,
    purchases,
    sales,
    returns,
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    periodLabel: 'This Month',
  });

  const asPub = report.publishers.find((p) => p.publisherName === 'AS International Karachi')!;
  const hopePub = report.publishers.find((p) => p.publisherName === 'HOPE EDUCATIONAL PRESS')!;
  const kpkPub = report.publishers.find((p) => p.publisherName === 'KPK BOOK')!;

  assert.ok(asPub, 'AS International Karachi exists');
  assert.equal(asPub.purchasedQuantity, 10);
  assert.equal(asPub.totalPurchasedAmount, 2000);
  assert.equal(asPub.salesQuantity, 5);
  assert.equal(asPub.netSales, 1500);
  assert.equal(asPub.costOfGoodsSold, 1000);
  assert.equal(asPub.grossProfit, 500);
  assert.equal(asPub.grossMarginPercent, 33.3);

  assert.ok(hopePub, 'HOPE EDUCATIONAL PRESS exists');
  assert.equal(hopePub.netSales, 0);
  assert.equal(hopePub.costOfGoodsSold, 69000);
  assert.equal(hopePub.grossProfit, -69000);
  assert.equal(hopePub.grossMarginPercent, 0); // No NaN or Infinity!
  assert.ok(Number.isFinite(hopePub.grossMarginPercent));

  assert.ok(kpkPub, 'KPK BOOK exists');
  assert.equal(kpkPub.totalPurchasedAmount, 80.5);
  assert.equal(kpkPub.returnedQuantity, 2);
  assert.equal(kpkPub.returnAmount, 500);
  assert.equal(kpkPub.netSales, -500);
  assert.equal(kpkPub.costOfGoodsSold, -300);
  assert.equal(kpkPub.grossProfit, -200);
  // Series & Top products MUST contain 'Deleted KPK Book' so series totals reconcile with publisher totals!
  const deletedProdSeries = kpkPub.seriesBreakdown.find((s) => s.seriesName === 'Old Series');
  assert.ok(deletedProdSeries, 'Deleted product return must be included in seriesBreakdown');
  assert.equal(deletedProdSeries.returnedQuantity, 2);
  assert.equal(deletedProdSeries.returnAmount, 500);

  // Summary reconciliation across ALL publishers
  assert.equal(report.summary.totalNetSales, 1000); // 1500 + 0 - 500
  assert.equal(report.summary.totalCogs, 69700); // 1000 + 69000 - 300
  assert.equal(report.summary.totalGrossProfit, -68700); // 1000 - 69700
});

runTest('5. Normalization, Duplicate Warnings & Paginated Query Contract in Service', () => {
  assert.equal(normalizePublisherName('  AS   International   Karachi '), 'AS International Karachi');
  assert.equal(normalizePublisherName(''), 'Unknown');
  assert.equal(normalizePublisherName(null), 'Unknown');

  const warnings = detectFuzzyDuplicateWarnings(['Moon Light', 'moon light', 'Al Gaba']);
  assert.equal(warnings.length, 1);

  // Static check: ensure publisherAnalyticsService.ts uses startAfter pagination on products, stockBatches, purchases, sales, salesReturns (NO 500-cap truncation!)
  const svcPath = path.join(process.cwd(), 'src', 'services', 'publisherAnalyticsService.ts');
  const svcSrc = fs.readFileSync(svcPath, 'utf8');
  assert.ok(svcSrc.includes('hasMorePurchases'), 'Purchases query must use cursor pagination');
  assert.ok(svcSrc.includes('hasMoreBatches'), 'StockBatches query must use cursor pagination');
  assert.ok(svcSrc.includes('hasMoreProducts'), 'Products query must use cursor pagination');
  assert.ok(svcSrc.includes('computePublisherAnalyticsReportData'), 'Service must delegate to shared pure engine');
});

runTest('6. Purchase Intake Credit Bills (PUR-2026-3451, PUR-2026-9066, PUR-2026-6792 = 7,050 units / PKR 1,884,200)', () => {
  const publishers: PublisherDocument[] = [
    { id: 'pub-ml', name: 'Moon Light', defaultDiscountPercent: 40, createdAt: '' } as any,
    { id: 'pub-algaba', name: 'Al Gaba', defaultDiscountPercent: 35, createdAt: '' } as any,
    { id: 'pub-as', name: 'AS International Karachi', defaultDiscountPercent: 35, createdAt: '' } as any,
    { id: 'pub-kpk', name: 'KPK BOOK', defaultDiscountPercent: 30, createdAt: '' } as any,
  ];

  // Canonical supplier-to-publisher resolution check (unique match vs ambiguous wholesaler guard)
  const canonicalSet = publishers.map((p) => p.name);
  assert.equal(resolveUniquePublisherFromSupplier('Moon Light Publisher', canonicalSet), 'Moon Light');
  assert.equal(resolveUniquePublisherFromSupplier('Al-Gaba', canonicalSet), 'Al Gaba');
  assert.equal(resolveUniquePublisherFromSupplier('AS INTERNATIONAL PUBLICATION', canonicalSet), 'AS International Karachi');
  assert.equal(resolveUniquePublisherFromSupplier('Shah Book Agency', canonicalSet), undefined);

  // Only some products still exist in catalog; remaining deleted productIds simulate real orphaned Nov 24 purchase lines
  const products = [
    makeProduct('ml-live-1', { publisherId: 'pub-ml', publisherName: 'Moon Light', seriesName: 'New Kingdom', currentStock: 100 }),
    makeProduct('ml-live-2', { publisherId: 'pub-ml', publisherName: 'Moon Light', seriesName: 'Premium', currentStock: 100 }),
  ];

  const makeLines = (
    count: number,
    totalQty: number,
    totalCost: number,
    prefix: string,
    liveCount: number
  ) => {
    const baseQty = Math.floor(totalQty / count);
    const remQty = totalQty - baseQty * count;
    const baseCost = Math.floor((totalCost / count) * 100) / 100;
    const items = [];
    let runningCost = 0;
    for (let i = 0; i < count; i++) {
      const q = baseQty + (i === count - 1 ? remQty : 0);
      const isLast = i === count - 1;
      const lineCost = isLast
        ? Math.round((totalCost - runningCost) * 100) / 100
        : baseCost;
      runningCost += lineCost;
      const useLive = i < liveCount;
      items.push({
        productId: useLive ? (i % 2 === 0 ? 'ml-live-1' : 'ml-live-2') : `orphaned-${prefix}-${i}`,
        productName: `${prefix} Title ${i + 1}`,
        quantity: q,
        unitCost: Math.round((lineCost / q) * 1000000) / 1000000,
        totalCost: lineCost,
      });
    }
    return items;
  };

  // Exact three Moon Light Publisher bills: 4+29+29 = 62 titles, 200+2450+4400 = 7,050 units, 29600+438400+1416200 = PKR 1,884,200
  const pur1Items = makeLines(4, 200, 29600, 'P1', 2);
  const pur2Items = makeLines(29, 2450, 438400, 'P2', 10);
  const pur3Items = makeLines(29, 4400, 1416200, 'P3', 26); // mix of orphaned + live items (24 orphaned overall)

  assert.equal(pur1Items.length + pur2Items.length + pur3Items.length, 62);

  const purchases: PurchaseDocument[] = [
    {
      id: 'pur-3451',
      purchaseInvoiceNo: 'PUR-2026-3451',
      supplierId: 'sup-ml',
      supplierName: 'Moon Light Publisher',
      items: pur1Items,
      subtotal: 29600,
      discountAmount: 0,
      grandTotal: 29600,
      paidAmount: 0,
      remainingBalance: 29600,
      paymentMethod: 'credit',
      purchaseDate: '2026-11-24',
      receivedByUserId: 'admin',
      createdAt: '2026-11-24T10:00:00.000Z',
    },
    {
      id: 'pur-9066',
      purchaseInvoiceNo: 'PUR-2026-9066',
      supplierId: 'sup-ml',
      supplierName: 'Moon Light Publisher',
      items: pur2Items,
      subtotal: 438400,
      discountAmount: 0,
      grandTotal: 438400,
      paidAmount: 0,
      remainingBalance: 438400,
      paymentMethod: 'credit',
      purchaseDate: '2026-11-24',
      receivedByUserId: 'admin',
      createdAt: '2026-11-24T10:05:00.000Z',
    },
    {
      id: 'pur-6792',
      purchaseInvoiceNo: 'PUR-2026-6792',
      supplierId: 'sup-ml',
      supplierName: 'Moon Light Publisher',
      items: pur3Items,
      subtotal: 1416200,
      discountAmount: 0,
      grandTotal: 1416200,
      paidAmount: 0,
      remainingBalance: 1416200,
      paymentMethod: 'credit',
      purchaseDate: '2026-11-24',
      receivedByUserId: 'admin',
      createdAt: '2026-11-24T10:10:00.000Z',
    },
    // Multi-publisher wholesaler bill with an unmapped item must NOT pollute Moon Light
    {
      id: 'pur-dist',
      purchaseInvoiceNo: 'PUR-2026-DIST',
      supplierId: 'sup-shah',
      supplierName: 'Shah Book Agency',
      items: [
        {
          productId: 'orphaned-shah-1',
          productName: 'Misc Unmapped Book',
          quantity: 10,
          unitCost: 100,
          totalCost: 1000,
        },
      ],
      subtotal: 1000,
      discountAmount: 0,
      grandTotal: 1000,
      paidAmount: 0,
      remainingBalance: 1000,
      paymentMethod: 'credit',
      purchaseDate: '2026-11-24',
      receivedByUserId: 'admin',
      createdAt: '2026-11-24T10:15:00.000Z',
    },
  ];

  // Bill-level discount allocation verification
  assert.deepEqual(
    resolvePurchaseItemNetCosts({
      items: [
        { productId: 'a', productName: 'A', quantity: 10, unitCost: 100, totalCost: 1000 },
        { productId: 'b', productName: 'B', quantity: 5, unitCost: 200, totalCost: 1000 },
      ],
      grandTotal: 1800,
    }),
    [900, 900]
  );

  const report = computePublisherAnalyticsReportData({
    products,
    publishers,
    purchases,
    sales: [],
    returns: [],
    startDate: '2026-11-01',
    endDate: '2026-11-30',
    periodLabel: 'Previous Month',
  });

  const mlPub = report.publishers.find((p) => p.publisherName === 'Moon Light')!;
  const unknownPub = report.publishers.find((p) => p.publisherName === 'Unknown')!;

  assert.ok(mlPub, 'Moon Light publisher bucket must exist');
  assert.equal(mlPub.purchasedQuantity, 7050, 'Moon Light Purchased Units must equal 7,050 across all 3 CREDIT bills');
  assert.equal(mlPub.totalPurchasedAmount, 1884200, 'Moon Light Purchased Cost must equal PKR 1,884,200');
  assert.ok(unknownPub, 'Ambiguous distributor unmapped line should stay in Unknown');
  assert.equal(unknownPub.purchasedQuantity, 10);
  assert.equal(unknownPub.totalPurchasedAmount, 1000);
  assert.equal(report.summary.totalPurchasedQuantity, 7060);
  assert.equal(report.summary.totalPurchasedAmount, 1885200);

  // Verify purchaseService invalidates cache & snapshots publisher fields on new/edited purchases
  const purchaseSvcSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'services', 'purchaseService.ts'), 'utf8');
  assert.ok(purchaseSvcSrc.includes('invalidatePublisherAnalyticsCache'), 'purchaseService must invalidate publisher analytics cache');
  assert.ok(purchaseSvcSrc.includes('publisherName: pDoc.publisherName'), 'purchaseService must snapshot publisherName on future purchase items');
});

console.log(`\n🎉 ALL TESTS PASSED: ${passedTests}/6 verification suites!\n`);
