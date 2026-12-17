import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isSaleUnpaidStatus,
  matchesSaleHistoryFilters,
  normalizeSaleCustomerType,
  type SaleHistoryLikeRecord,
} from '../src/utils/saleHistoryHelpers.ts';
import {
  EDIT_NO_CLASS_OPTION,
  buildEditableItemFromProduct,
  computeEditedInvoiceTotals,
  computePreviewPaymentAmounts,
  filterEditModalHierarchyProducts,
  formatEditableItemHierarchy,
  getEditModalClassOptions,
  hydrateEditableItemsHierarchy,
  mapSaleItemToEditable,
  mergeOrReplaceEditableItem,
  reconcileItemBatchDepletions,
  updateEditableInvoiceItem,
} from '../src/utils/invoiceEditHelpers.ts';
import type { ProductDocument, SaleItem } from '../src/types/database';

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

const makeProduct = (id: string, overrides: Partial<ProductDocument> = {}): ProductDocument =>
  ({
    id,
    title: overrides.title || `Book ${id}`,
    titleLower: (overrides.title || `Book ${id}`).toLowerCase(),
    sku: overrides.sku || `SKU-${id}`,
    category: 'book',
    classification: overrides.classification || 'book',
    publisherId: overrides.publisherId ?? 'pub-ml',
    publisherName: overrides.publisherName ?? 'Moon Light',
    seriesId: overrides.seriesId ?? 'ser-nk',
    seriesName: overrides.seriesName ?? 'New Kingdom',
    targetClass: overrides.targetClass ?? 'Class 1',
    costPrice: overrides.costPrice ?? 150,
    retailPrice: overrides.retailPrice ?? 250,
    wholesalePrice: overrides.wholesalePrice ?? 200,
    currentStock: overrides.currentStock ?? 20,
    lowStockThreshold: 5,
    unit: 'piece',
    isActive: true,
    createdAt: '',
    updatedAt: '',
    ...overrides,
  }) as ProductDocument;

console.log('\n================================================================');
console.log('📋 SALES HISTORY FILTERS & INVOICE EDIT HIERARCHY VERIFICATION');
console.log('================================================================\n');

test('1. Payment Status Filter Classifies All, Paid, Unpaid, Partial, and Legacy Credit', () => {
  const records: SaleHistoryLikeRecord[] = [
    { invoiceNo: 'INV-1', paymentStatus: 'paid', balanceAddedToCredit: 0, customerType: 'parchon' },
    { invoiceNo: 'INV-2', paymentStatus: 'unpaid', balanceAddedToCredit: 5000, customerType: 'wholesaler' },
    {
      invoiceNo: 'INV-3',
      paymentStatus: 'partial',
      grandTotal: 10000,
      paidAmount: 4000,
      balanceAddedToCredit: 6000,
      customerType: 'marketshop',
    },
    {
      invoiceNo: 'INV-4',
      paymentStatus: 'partial',
      grandTotal: 10000,
      paidAmount: 10000,
      balanceAddedToCredit: 0,
      customerType: 'marketshop',
    },
    {
      invoiceNo: 'INV-5',
      paymentStatus: '',
      paymentMethod: 'credit',
      grandTotal: 3000,
      paymentApplied: 0,
      customerType: 'wholesaler',
    },
  ];

  assert.equal(records.filter((r) => matchesSaleHistoryFilters(r, { paymentStatus: 'all' })).length, 5);
  assert.deepEqual(
    records.filter((r) => matchesSaleHistoryFilters(r, { paymentStatus: 'paid' })).map((r) => r.invoiceNo),
    ['INV-1', 'INV-4']
  );
  assert.deepEqual(
    records.filter((r) => matchesSaleHistoryFilters(r, { paymentStatus: 'unpaid' })).map((r) => r.invoiceNo),
    ['INV-2', 'INV-3', 'INV-5']
  );
  assert.equal(isSaleUnpaidStatus(records[4]), true);
});

test('2. Customer Type Filter & Combined Payment Status + Customer Type (AND Logic)', () => {
  const records: SaleHistoryLikeRecord[] = [
    { invoiceNo: 'INV-W1', customerType: 'wholesaler', paymentStatus: 'unpaid', balanceAddedToCredit: 1000 },
    { invoiceNo: 'INV-W2', customerType: 'wholesale' as any, paymentStatus: 'paid', balanceAddedToCredit: 0 },
    { invoiceNo: 'INV-M1', customerType: 'marketshop', paymentStatus: 'partial', balanceAddedToCredit: 500 },
    { invoiceNo: 'INV-P1', customerType: 'parchon', paymentStatus: 'paid', balanceAddedToCredit: 0 },
    { invoiceNo: 'INV-P2', customerType: '', customerId: '', paymentStatus: 'paid', balanceAddedToCredit: 0 },
  ];

  assert.equal(normalizeSaleCustomerType('wholesale'), 'wholesaler');
  assert.equal(normalizeSaleCustomerType('', ''), 'parchon');

  assert.deepEqual(
    records.filter((r) => matchesSaleHistoryFilters(r, { customerType: 'wholesaler' })).map((r) => r.invoiceNo),
    ['INV-W1', 'INV-W2']
  );
  assert.deepEqual(
    records.filter((r) => matchesSaleHistoryFilters(r, { customerType: 'marketshop' })).map((r) => r.invoiceNo),
    ['INV-M1']
  );
  assert.deepEqual(
    records.filter((r) => matchesSaleHistoryFilters(r, { customerType: 'parchon' })).map((r) => r.invoiceNo),
    ['INV-P1', 'INV-P2']
  );

  // Combined AND filtering: wholesaler + unpaid
  assert.deepEqual(
    records
      .filter((r) => matchesSaleHistoryFilters(r, { customerType: 'wholesaler', paymentStatus: 'unpaid' }))
      .map((r) => r.invoiceNo),
    ['INV-W1']
  );

  // Resetting filters back to all restores all 5 invoices
  assert.equal(
    records.filter((r) => matchesSaleHistoryFilters(r, { customerType: 'all', paymentStatus: 'all' })).length,
    5
  );
});

test('3. Sale History Service Has Composite-Index Fallback So Filters Never Fail Silently', () => {
  const svcSrc = fs.readFileSync(
    path.join(process.cwd(), 'src', 'services', 'saleHistoryService.ts'),
    'utf8'
  );
  assert.ok(svcSrc.includes('usedIndexFallback'));
  assert.ok(svcSrc.includes("queryErr?.code === 'failed-precondition'"));
  assert.ok(svcSrc.includes("activeConstraints = [orderBy('createdAt', 'desc')]"));
  assert.ok(svcSrc.includes('lastKeptDocSnap'));
});

test('4. Edit Invoice Hydrates & Displays Publisher -> Series -> Class Without Altering Amounts', () => {
  const legacySaleItem: SaleItem = {
    productId: 'p1',
    productName: 'English',
    sku: 'BK-ENG-4',
    quantity: 3,
    costPrice: 120,
    unitPrice: 200,
    discountRate: 10,
    discountAmount: 20,
    effectivePrice: 180,
    lineTotal: 540,
    // Legacy item lacking seriesName & targetClass
    publisherName: 'Unknown',
  };

  const editable = mapSaleItemToEditable(legacySaleItem);
  const catalogMap = new Map<string, ProductDocument>([
    [
      'p1',
      makeProduct('p1', {
        title: 'English',
        publisherName: 'Moon Light',
        seriesName: 'New Kingdom',
        targetClass: 'Class 4',
      }),
    ],
  ]);

  const hydrated = hydrateEditableItemsHierarchy([editable], catalogMap);
  assert.equal(hydrated[0].publisherName, 'Moon Light');
  assert.equal(hydrated[0].seriesName, 'New Kingdom');
  assert.equal(hydrated[0].targetClass, 'Class 4');
  assert.equal(hydrated[0].quantity, 3);
  assert.equal(hydrated[0].totalPrice, 540);
  assert.equal(formatEditableItemHierarchy(hydrated[0]), 'Moon Light • New Kingdom • Class 4');
});

test('5. Add Missing Product Guided Publisher -> Series -> Class Filtering Prevents Substring Bleed', () => {
  const catalog: ProductDocument[] = [
    makeProduct('p-nk-pg', { title: 'English PG', seriesId: 'ser-nk', seriesName: 'New Kingdom', targetClass: 'Play Group' }),
    makeProduct('p-nk-c1', { title: 'Maths 1', seriesId: 'ser-nk', seriesName: 'New Kingdom', targetClass: 'Class 1' }),
    makeProduct('p-nk-c10', { title: 'Physics 10', seriesId: 'ser-nk', seriesName: 'New Kingdom', targetClass: 'Class 10' }),
    makeProduct('p-k-c1', { title: 'Maths Kingdom 1', seriesId: 'ser-k', seriesName: 'Kingdom', targetClass: 'Class 1' }),
    makeProduct('p-nb-other', {
      title: 'Darsi Register',
      publisherId: 'pub-other',
      publisherName: 'Darsi',
      seriesId: '',
      seriesName: '',
      targetClass: '',
      classification: 'notebook',
    }),
  ];

  // Step 1+2: Publisher Moon Light + Series New Kingdom (must exclude Kingdom & Darsi)
  const nkSeriesOnly = filterEditModalHierarchyProducts({
    products: catalog,
    publisherId: 'pub-ml',
    publisherName: 'Moon Light',
    seriesId: 'ser-nk',
    seriesName: 'New Kingdom',
    requireSeriesSelection: true,
  });
  assert.deepEqual(nkSeriesOnly.map((p) => p.id), ['p-nk-pg', 'p-nk-c1', 'p-nk-c10']);

  // Step 3: Available classes sorted Play Group -> Class 1 -> Class 10
  const classOpts = getEditModalClassOptions(nkSeriesOnly);
  assert.deepEqual(classOpts.map((c) => c.label), ['Play Group', 'Class 1', 'Class 10']);
  assert.ok(!classOpts.some((c) => c.value === EDIT_NO_CLASS_OPTION));

  // Exact Class 1 does NOT include Class 10 or Kingdom Class 1
  const exactClass1 = filterEditModalHierarchyProducts({
    products: catalog,
    publisherId: 'pub-ml',
    publisherName: 'Moon Light',
    seriesId: 'ser-nk',
    seriesName: 'New Kingdom',
    requireSeriesSelection: true,
    selectedClass: 'Class 1',
  });
  assert.deepEqual(exactClass1.map((p) => p.id), ['p-nk-c1']);
});

test('6. Adding/Replacing Products Recalculates Totals, Preserves Payments, Merges Duplicates, & Reconciles FIFO Cost', () => {
  const prodExisting = makeProduct('p1', { retailPrice: 500, wholesalePrice: 400, costPrice: 300 });
  const prodMissing = makeProduct('p2', { title: 'Urdu Class 1', retailPrice: 300, wholesalePrice: 240, costPrice: 180 });

  let editList = [buildEditableItemFromProduct(prodExisting, 'wholesaler', 0, [])];
  editList[0] = updateEditableInvoiceItem(editList[0], 'quantity', 2); // 2 x 400 = 800

  // Add missing product via mergeOrReplaceEditableItem
  const missingItem = buildEditableItemFromProduct(prodMissing, 'wholesaler', 0, []);
  editList = mergeOrReplaceEditableItem({
    items: editList,
    candidateItem: missingItem,
    replacingRowIndex: null,
  });
  assert.equal(editList.length, 2);

  // Totals: Subtotal (2*500 + 1*300 = 1300), Discount (2*100 + 1*60 = 260), GrandTotal = 1040
  const totals = computeEditedInvoiceTotals(editList);
  assert.equal(totals.subtotal, 1300);
  assert.equal(totals.totalDiscount, 260);
  assert.equal(totals.grandTotal, 1040);

  // Replacing row 1 (p2) with existing p1 merges quantities cleanly instead of duplicating p1
  const duplicateMerge = mergeOrReplaceEditableItem({
    items: editList,
    candidateItem: buildEditableItemFromProduct(prodExisting, 'wholesaler', 0, []),
    replacingRowIndex: 1,
  });
  assert.equal(duplicateMerge.length, 1);
  assert.equal(duplicateMerge[0].quantity, 3); // 2 + 1

  // Preserved partial payment: paid 400, new total 1040 -> remaining 640
  const paymentPreview = computePreviewPaymentAmounts('add_to_khata', 'add_to_khata', 1040, 400);
  assert.equal(paymentPreview.previewPaid, 400);
  assert.equal(paymentPreview.previewRemaining, 640);

  // FIFO weighted unit cost after adding 3 units @ 180 to existing 2 units @ 150
  const fifo = reconcileItemBatchDepletions({
    existingDepletions: [{ batchId: 'b1', quantity: 2, unitCost: 150 }],
    oldQty: 2,
    newQty: 5,
    addedDepletions: [{ batchId: 'b2', quantity: 3, unitCost: 180 }],
    fallbackUnitCost: 180,
  });
  assert.equal(fifo.weightedUnitCost, 168); // (300 + 540)/5 = 168
});

test('7. EditSaleInvoiceModal & updateSaleInvoiceTransaction Maintain Atomic Accounting & Analytics Invalidation', () => {
  const modalSrc = fs.readFileSync(
    path.join(process.cwd(), 'src', 'components', 'sales', 'EditSaleInvoiceModal.tsx'),
    'utf8'
  );
  const saleSvcSrc = fs.readFileSync(
    path.join(process.cwd(), 'src', 'services', 'saleService.ts'),
    'utf8'
  );

  assert.ok(modalSrc.includes('hydrateEditableItemsHierarchy'));
  assert.ok(modalSrc.includes('formatEditableItemHierarchy'));
  assert.ok(modalSrc.includes('1. Publisher *'));
  assert.ok(modalSrc.includes('2. Series *'));
  assert.ok(modalSrc.includes('3. Class *'));
  assert.ok(modalSrc.includes('filterEditModalHierarchyProducts'));
  assert.ok(modalSrc.includes('mergeOrReplaceEditableItem'));

  assert.ok(saleSvcSrc.includes('runTransaction(db, async (transaction)'));
  assert.ok(saleSvcSrc.includes('restoreBatchesInTransaction'));
  assert.ok(saleSvcSrc.includes('depleteFifoBatchesInTransaction'));
  assert.ok(saleSvcSrc.includes('updateInventorySummaryDeltas'));
  assert.ok(saleSvcSrc.includes('invalidateFinancialReportsCache'));
  assert.ok(saleSvcSrc.includes('invalidatePublisherAnalyticsCache'));
});

console.log(`\n🎉 ALL SALES HISTORY FILTER & INVOICE EDIT TESTS PASSED (${passed}/7)!\n`);
