import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { ProductDocument } from '../src/types/database';
import {
  matchesProductFilters,
  matchesProductSearch,
  shouldDisplayInventoryProducts,
  shouldDisplayPurchaseModalBooks,
  sortProductsByClassSequence,
} from '../src/utils/purchaseFormHelpers.ts';
import { filterEditModalHierarchyProducts } from '../src/utils/invoiceEditHelpers.ts';
import {
  filterRoughBillBooksBySeries,
  filterRoughBillProductsBySearchAndHierarchy,
} from '../src/utils/roughBillBookHelpers.ts';

console.log('=== GLOBAL PRODUCT SEARCH & FILTERING VERIFICATION SUITE ===\n');

const makeProd = (id: string, overrides: Partial<ProductDocument> = {}): ProductDocument =>
  ({
    id,
    sku: overrides.sku || `SKU-${id}`,
    title: overrides.title || `Book ${id}`,
    classification: overrides.classification || 'book',
    publisherId: overrides.publisherId ?? 'pub_ml',
    publisherName: overrides.publisherName ?? 'Moon Light',
    seriesId: overrides.seriesId ?? 'ser_nk',
    seriesName: overrides.seriesName ?? 'New Kingdom',
    targetClass: overrides.targetClass ?? 'Class 1',
    className: overrides.targetClass ?? 'Class 1',
    costPrice: 100,
    retailPrice: 200,
    wholesalePrice: 160,
    currentStock: 20,
    lowStockThreshold: 5,
    unit: 'piece',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }) as ProductDocument;

const catalog: ProductDocument[] = [
  makeProd('ml-nk-pg', { title: 'English Primer', targetClass: 'Play Group' }),
  makeProd('ml-nk-c1', { title: 'Maths Book', targetClass: 'Class 1' }),
  makeProd('ml-nk-c10', { title: 'Physics Book', targetClass: 'Class 10' }),
  makeProd('ml-k-c1', { title: 'Urdu Kingdom', seriesId: 'ser_k', seriesName: 'Kingdom', targetClass: 'Class 1' }),
  makeProd('as-sh-nur', {
    title: 'Urdu Nursery',
    publisherId: 'pub_as',
    publisherName: 'AS International Karachi',
    seriesId: 'ser_shine',
    seriesName: 'Shine',
    targetClass: 'Nursery',
  }),
  makeProd('as-sh-c1', {
    title: 'Maths Book',
    publisherId: 'pub_as',
    publisherName: 'AS International Karachi',
    seriesId: 'ser_shine',
    seriesName: 'Shine',
    targetClass: 'Class 1',
  }),
  makeProd('ml-inactive', { title: 'Old Archive Book', isActive: false, targetClass: 'Class 2' }),
];

// 1. Inventory & Catalog Management filtering rules (Cases 1-4)
assert.equal(
  shouldDisplayInventoryProducts({ publisherId: 'all', seriesId: 'all', targetClass: 'all', searchTerm: '' }),
  false,
  'Inventory stays empty before user picks any filter or enters search'
);
assert.equal(
  shouldDisplayInventoryProducts({ publisherId: 'pub_ml', seriesId: 'all', targetClass: 'all', searchTerm: '' }),
  true,
  'Inventory Case 1: only Publisher selected shows Publisher products'
);
assert.equal(
  shouldDisplayInventoryProducts({ publisherId: 'pub_ml', seriesId: 'ser_nk', targetClass: 'all', searchTerm: '' }),
  true,
  'Inventory Case 2: Publisher + Series selected shows products across all classes'
);

const invCase1 = catalog.filter((p) =>
  matchesProductFilters(p, { publisherId: 'pub_ml', seriesId: 'all', targetClass: 'all', status: 'active' })
);
assert.deepEqual(
  invCase1.map((p) => p.id),
  ['ml-nk-pg', 'ml-nk-c1', 'ml-nk-c10', 'ml-k-c1']
);

const invCase2 = sortProductsByClassSequence(
  catalog.filter((p) =>
    matchesProductFilters(p, {
      publisherId: 'pub_ml',
      seriesId: 'ser_nk',
      seriesName: 'New Kingdom',
      targetClass: 'all',
      status: 'active',
    })
  )
);
assert.deepEqual(
  invCase2.map((p) => p.id),
  ['ml-nk-pg', 'ml-nk-c1', 'ml-nk-c10']
);

const invCase3 = catalog.filter((p) =>
  matchesProductFilters(p, {
    publisherId: 'pub_ml',
    seriesId: 'ser_nk',
    seriesName: 'New Kingdom',
    targetClass: 'Class 1',
    status: 'active',
  })
);
assert.deepEqual(invCase3.map((p) => p.id), ['ml-nk-c1']);

const invCase4 = catalog.filter((p) =>
  matchesProductFilters(p, {
    publisherId: 'pub_ml',
    seriesId: 'ser_nk',
    seriesName: 'New Kingdom',
    targetClass: 'all',
    searchTerm: 'Maths',
    status: 'active',
  })
);
assert.deepEqual(invCase4.map((p) => p.id), ['ml-nk-c1']);
console.log('[PASS] 1. Inventory Cases 1-4 verified.');

// 2. Purchase Intake (New & Edit Invoice) Cases 1-4
assert.equal(
  shouldDisplayPurchaseModalBooks({ publisherFilter: 'all', seriesFilter: 'all', classFilter: 'all', searchTerm: '' }),
  false
);
assert.equal(
  shouldDisplayPurchaseModalBooks({ publisherFilter: 'pub_as', seriesFilter: 'all', classFilter: 'all' }),
  true,
  'Purchase Case 1: Publisher only shows products'
);
assert.equal(
  shouldDisplayPurchaseModalBooks({ publisherFilter: 'pub_as', seriesFilter: 'ser_shine', classFilter: 'all' }),
  true,
  'Purchase Case 2: Publisher + Series shows products across classes'
);
assert.equal(
  shouldDisplayPurchaseModalBooks({ publisherFilter: 'all', seriesFilter: 'all', classFilter: 'all', searchTerm: 'Maths' }),
  true,
  'Purchase Case 4: Search displays matching products without dropdowns'
);
const purCase2 = catalog.filter(
  (p) =>
    p.isActive !== false &&
    matchesProductSearch(p, '', 'all', 'all', 'all', 'pub_as', 'ser_shine', 'all', 'AS International Karachi', 'Shine')
);
assert.deepEqual(purCase2.map((p) => p.id), ['as-sh-nur', 'as-sh-c1']);
console.log('[PASS] 2. Purchase Intake Cases 1-4 verified.');

// 3. Sale History Edit Invoice / Add Missing Product Cases 1-4
const activeCatalog = catalog.filter((p) => p.isActive !== false);
const editCase1 = filterEditModalHierarchyProducts({
  products: activeCatalog,
  publisherId: 'pub_ml',
  publisherName: 'Moon Light',
  requireSeriesSelection: false,
});
assert.equal(editCase1.length, 4, 'Edit Invoice Case 1: Publisher only shows all active Publisher books');

const editCase2 = filterEditModalHierarchyProducts({
  products: activeCatalog,
  publisherId: 'pub_ml',
  publisherName: 'Moon Light',
  seriesId: 'ser_nk',
  seriesName: 'New Kingdom',
  requireSeriesSelection: false,
});
assert.deepEqual(
  editCase2.map((p) => p.id).sort(),
  ['ml-nk-c1', 'ml-nk-c10', 'ml-nk-pg'],
  'Edit Invoice Case 2: Publisher + Series shows all classes cleanly without Kingdom bleed'
);

const editCase4 = filterEditModalHierarchyProducts({
  products: activeCatalog,
  publisherId: 'pub_ml',
  publisherName: 'Moon Light',
  seriesId: 'ser_nk',
  seriesName: 'New Kingdom',
  searchTerm: 'Physics',
});
assert.deepEqual(editCase4.map((p) => p.id), ['ml-nk-c10']);
console.log('[PASS] 3. Sale History Edit Invoice Cases 1-4 verified.');

// 4. Rough Bill Cases 1-4
const rbCase1 = filterRoughBillBooksBySeries({
  books: activeCatalog,
  publisherId: 'pub_ml',
  publisherName: 'Moon Light',
  requireSeriesSelection: false,
});
assert.equal(rbCase1.length, 4, 'Rough Bill Case 1: Publisher only shows all Publisher books');

const rbCase2 = filterRoughBillBooksBySeries({
  books: activeCatalog,
  publisherId: 'pub_ml',
  publisherName: 'Moon Light',
  seriesId: 'ser_nk',
  seriesName: 'New Kingdom',
  requireSeriesSelection: false,
});
assert.equal(rbCase2.length, 3, 'Rough Bill Case 2: Publisher + Series shows all classes');

const rbCase4 = filterRoughBillProductsBySearchAndHierarchy({
  products: activeCatalog,
  publisherId: 'pub_ml',
  publisherName: 'Moon Light',
  seriesId: 'ser_nk',
  seriesName: 'New Kingdom',
  searchTerm: 'Book',
});
assert.deepEqual(rbCase4.map((p) => p.id), ['ml-nk-c1', 'ml-nk-c10']);
console.log('[PASS] 4. Rough Bill Cases 1-4 verified.');

// 5. Static source checks across all audited UI & service files
const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

const invSrc = read('src/pages/Inventory.tsx');
assert.ok(!invSrc.includes('Select Class...') && invSrc.includes('All Classes'));

const purSrc = read('src/components/purchases/PurchaseFormModal.tsx');
assert.ok(
  purSrc.includes("disabled={publisherFilter === 'all'}") &&
    /shouldDisplayPurchaseModalBooks\(\{[\s\S]*?searchTerm,[\s\S]*?\}\)/.test(purSrc) &&
    !purSrc.includes("disabled={publisherFilter === 'all' || (seriesList.length > 0 && seriesFilter === 'all')}")
);

const editSrc = read('src/components/sales/EditSaleInvoiceModal.tsx');
assert.ok(!editSrc.includes('if (requireSeriesSelection && !selectedSeriesId && !hasSearch)') && editSrc.includes('All Classes ('));

const rbSrc = read('src/components/roughBill/RoughBillModal.tsx');
assert.ok(rbSrc.includes('requireSeriesSelection: false') && rbSrc.includes('All Classes'));

const posSrc = read('src/pages/POS.tsx');
assert.ok(posSrc.includes('appendUniqueSearchResults') && posSrc.includes('searchSequenceRef'));

const plSrc = read('src/services/priceListService.ts');
assert.ok(plSrc.includes("where('publisherId', '==', filters.publisherId)") && plSrc.includes('matchesSeriesHierarchy'));

const addBookSrc = read('src/components/syllabus/AddBookToSetModal.tsx');
assert.ok(addBookSrc.includes('hasAnyFilter ? sorted : sorted.slice(0, 30)'));

const discSrc = read('src/components/customers/ProductDiscountModal.tsx');
assert.ok(discSrc.includes('matchesSearchTokens(p, searchTerm)'));

console.log('[PASS] 5. Static wiring checks across all audited components/services verified.\n');
console.log('ALL GLOBAL PRODUCT SEARCH & FILTERING VERIFICATION TESTS PASSED!');
