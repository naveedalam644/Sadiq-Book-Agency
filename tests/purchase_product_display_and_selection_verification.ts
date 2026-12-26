import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  shouldDisplayPurchaseModalBooks,
  getRelevantClassesForInventoryScope,
  resolvePurchaseItemDisplayMeta,
  addOrIncrementPurchaseItem,
  calculatePurchaseInvoiceTotals,
} from '../src/utils/purchaseFormHelpers.ts';
import type { ProductDocument } from '../src/types/database.ts';

console.log('=== PURCHASE & INTAKE PRODUCT DISPLAY & SELECTION VERIFICATION ===\n');

const prodSample: ProductDocument = {
  id: 'prod_eng_pg',
  sku: 'BK-ENG-1150',
  barcode: '9780001150',
  title: 'English',
  classification: 'book',
  categoryId: 'cat_primary',
  categoryName: 'Primary',
  publisherId: 'pub_as',
  publisherName: 'AS International Karachi',
  authorOrPublisher: 'AS International Karachi',
  seriesId: 'ser_inspire',
  seriesName: 'Inspire Me',
  targetClass: 'Play Group',
  className: 'Play Group',
  costPrice: 354,
  retailPrice: 590,
  mrp: 590,
  publisherDiscountPercent: 40,
  currentStock: 50,
  lowStockThreshold: 5,
  unit: 'piece',
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

// 1 & 2. Initial empty product list before filters/search, then immediate display for Cases 1, 2, 3, and 4
assert.equal(
  shouldDisplayPurchaseModalBooks({
    publisherFilter: 'all',
    seriesFilter: 'all',
    classFilter: 'all',
    seriesCount: 3,
    searchTerm: '',
  }),
  false,
  'Product list must start empty before filters or search are entered'
);
assert.equal(
  shouldDisplayPurchaseModalBooks({
    publisherFilter: 'pub_as',
    seriesFilter: 'all',
    classFilter: 'all',
    seriesCount: 3,
  }),
  true,
  'Case 1: Selecting Publisher only must display Publisher products'
);
assert.equal(
  shouldDisplayPurchaseModalBooks({
    publisherFilter: 'pub_as',
    seriesFilter: 'ser_inspire',
    classFilter: 'all',
    seriesCount: 3,
  }),
  true,
  'Case 2: Selecting Publisher + Series must display products across all classes'
);
assert.equal(
  shouldDisplayPurchaseModalBooks({
    publisherFilter: 'pub_as',
    seriesFilter: 'ser_inspire',
    classFilter: 'Play Group',
    seriesCount: 3,
  }),
  true,
  'Case 3: Must display matching products when Publisher -> Series -> Class are all selected'
);
assert.equal(
  shouldDisplayPurchaseModalBooks({
    publisherFilter: 'all',
    seriesFilter: 'all',
    classFilter: 'all',
    seriesCount: 0,
    searchTerm: 'English',
  }),
  true,
  'Case 4: Search term must display matching products even without selecting all dropdowns'
);
assert.equal(
  shouldDisplayPurchaseModalBooks({
    publisherFilter: 'pub_noser',
    seriesFilter: 'all',
    classFilter: 'Class 1',
    seriesCount: 0,
  }),
  true,
  'Publisher without series completes with Publisher -> Class'
);

const relevantClasses = getRelevantClassesForInventoryScope({
  publisherProducts: [prodSample],
  seriesId: 'ser_inspire',
  seriesName: 'Inspire Me',
  standardClasses: ['Play Group', 'Nursery', 'KG', 'Class 1'],
});
assert.deepEqual(relevantClasses, ['Play Group']);
console.log('[PASS] 1 & 2: Purchase book list gated on Publisher -> Series -> Class verified.');

// 3 & 4. Item metadata display resolution (saved snapshot & historical fallback) + math preserved
const added = addOrIncrementPurchaseItem([], prodSample, 10);
assert.equal(added.updatedItems[0].publisherName, 'AS International Karachi');
assert.equal(added.updatedItems[0].seriesName, 'Inspire Me');
assert.equal(added.updatedItems[0].targetClass, 'Play Group');
assert.equal(added.updatedItems[0].sku, 'BK-ENG-1150'); // SKU still preserved internally
assert.equal(added.updatedItems[0].totalCost, 3540);
const invTotals = calculatePurchaseInvoiceTotals(added.updatedItems, 0, 0);
assert.equal(invTotals.grandTotal, 3540);

const metaFromSnapshot = resolvePurchaseItemDisplayMeta({
  productId: 'prod_eng_pg',
  publisherName: 'AS International Karachi',
  seriesName: 'Inspire Me',
  targetClass: 'Play Group',
});
assert.deepEqual(metaFromSnapshot.summaryParts, [
  'Pub: AS International Karachi',
  'Series: Inspire Me',
  'Class: Play Group',
]);

// Historical invoice item missing publisher/series/class snapshots falls back cleanly to catalog product
const metaFromCatalogFallback = resolvePurchaseItemDisplayMeta(
  {
    productId: 'prod_eng_pg',
    publisherName: null,
    seriesName: null,
    targetClass: null,
  },
  prodSample
);
assert.deepEqual(metaFromCatalogFallback.summaryParts, [
  'Pub: AS International Karachi',
  'Series: Inspire Me',
  'Class: Play Group',
]);
console.log('[PASS] 3 & 4: Edit Purchase Intake & View Itemized Invoice Pub/Series/Class resolution verified.');

// 5. Inspect PurchaseFormModal & PurchaseDetailModal UI source constraints
const formSrc = fs.readFileSync('src/components/purchases/PurchaseFormModal.tsx', 'utf8');
const selectorBlock = formSrc.slice(
  formSrc.indexOf('Matching Products ('),
  formSrc.indexOf('Direct Quantity Input Box')
);
assert.ok(selectorBlock.includes('Pub: {resolvedPublisher}'));
assert.ok(selectorBlock.includes('Class: {resolvedClass}'));
assert.ok(selectorBlock.includes('Series: {p.seriesName}'));
assert.ok(selectorBlock.includes('Current Stock: {p.currentStock}'));
assert.ok(selectorBlock.includes('MRP: {formatCurrency(resolvedMrp)}'));
assert.ok(selectorBlock.includes('Disc: {p.publisherDiscountPercent}%'));
assert.ok(!selectorBlock.includes('Publisher / Author:'), 'Must replace "Publisher / Author:" with "Pub:"');
assert.ok(!selectorBlock.includes('Grade:'), 'Grade label must be hidden from product card');
assert.ok(!selectorBlock.includes('Cost Rate:'), 'Cost Rate must be hidden from product card');
assert.ok(!selectorBlock.includes('{p.sku}'), 'Product SKU must be hidden from product card display');
assert.ok(!selectorBlock.includes('{p.classification}'), 'Classification badge must be hidden');
assert.ok(!selectorBlock.includes('{p.categoryName'), 'Category badge must be hidden');

const tableBlock = formSrc.slice(
  formSrc.indexOf('Purchased Items & Inventory Inflow'),
  formSrc.indexOf('Financial Settlement & Payment Breakdown')
);
assert.ok(tableBlock.includes('resolvePurchaseItemDisplayMeta('));
assert.ok(tableBlock.includes("summaryParts.join(' • ')"));

const detailSrc = fs.readFileSync('src/components/purchases/PurchaseDetailModal.tsx', 'utf8');
assert.ok(detailSrc.includes('resolvePurchaseItemDisplayMeta('));
assert.ok(detailSrc.includes("summaryParts.join(' • ')"));
assert.ok(detailSrc.includes('getProductsByIds('));
console.log('[PASS] 5: UI markup verified for New Purchase Invoice, Edit Purchase Intake & View Itemized Invoice.');

console.log('\nALL PURCHASE PRODUCT DISPLAY & SELECTION TESTS PASSED.');
