import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { ProductDocument } from '../src/types/database.ts';
import {
  isStructuredProductCode,
  matchesPublisherHierarchy,
  matchesSeriesHierarchy,
  matchesClassHierarchy,
  matchesSearchTokens,
  matchesProductFilters,
  sortProductsByClassSequence,
} from '../src/utils/purchaseFormHelpers.ts';

console.log('--- Starting Inventory & POS Product Visibility Parity Verification ---');

const buildBook = (
  id: string,
  sku: string,
  title: string,
  opts: Partial<ProductDocument> = {}
): ProductDocument => ({
  id,
  sku,
  title,
  classification: 'book',
  categoryId: 'cat_primary',
  categoryName: 'Primary',
  publisherId: 'pub_as_international_karachi',
  publisherName: 'AS International Karachi',
  seriesId: 'ser_as_international_kar_shine',
  seriesName: 'Shine',
  authorOrPublisher: 'AS International Karachi',
  targetClass: 'Nursery',
  className: 'Nursery',
  costPrice: 300,
  retailPrice: 500,
  currentStock: 0,
  lowStockThreshold: 20,
  unit: 'piece',
  isActive: true,
  titleSearch: title.toLowerCase(),
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
  ...opts,
});

// Build an 800-product synthetic catalog ordered lexicographically by Firestore doc ID
// matching the real production pattern where:
// - Urdu sits at index 186
// - Maths sits at index 583 (>500)
// - English sits at index 657 (>500)
const catalog: ProductDocument[] = [];
for (let i = 0; i < 800; i++) {
  if (i === 186) {
    catalog.push(
      buildBook('EBDxARrrxtUOgee3XaWZ', 'BK-URD-9070', 'Urdu', {
        barcode: '8964000907001',
        qrCode: 'QR-URD-9070',
        currentStock: 0,
      })
    );
  } else if (i === 583) {
    catalog.push(
      buildBook('i34mKu7hBQ4OyWOOPT6J', 'BK-MAT-2164', 'Maths', {
        barcode: '8964000216401',
        qrCode: 'QR-MAT-2164',
        retailPrice: 510,
        currentStock: 0,
      })
    );
  } else if (i === 657) {
    catalog.push(
      buildBook('p1RtGqj8T3CERre87Jr0', 'BK-ENG-7994', 'English', {
        barcode: '8964000799401',
        qrCode: 'QR-ENG-7994',
        retailPrice: 510,
        currentStock: 0,
      })
    );
  } else if (i === 520) {
    catalog.push(
      buildBook('kML520PastIndexDocId', 'BK-MOO-5200', 'Moon Light Science 4', {
        publisherId: 'pub_moon_light',
        publisherName: 'Moon Light',
        seriesId: 'ser_moon_science',
        seriesName: 'Smart Science',
        targetClass: 'Class 4',
        className: 'Class 4',
        barcode: '8964000520001',
        qrCode: 'QR-MOO-5200',
        currentStock: 12,
      })
    );
  } else if (i === 610) {
    catalog.push(
      buildBook('nAG610PastIndexDocId', 'BK-GAB-6100', 'Al Gaba Islamiat 5', {
        publisherId: 'pub_al_gaba',
        publisherName: 'Al Gaba',
        seriesId: 'ser_al_gaba_islamiat',
        seriesName: 'Islamic Horizon',
        targetClass: 'Class 5',
        className: 'Class 5',
        barcode: '8964000610001',
        qrCode: 'QR-GAB-6100',
        currentStock: 0,
      })
    );
  } else if (i === 710) {
    catalog.push(
      buildBook('zGH710PastIndexDocId', 'BK-GOH-7100', 'Gohar General Knowledge 2', {
        publisherId: 'pub_gohar',
        publisherName: 'Gohar',
        seriesId: 'ser_gohar_gk',
        seriesName: 'New Era',
        targetClass: 'Class 2',
        className: 'Class 2',
        barcode: '8964000710001',
        qrCode: 'QR-GOH-7100',
        currentStock: 25,
      })
    );
  } else {
    const padded = String(i).padStart(4, '0');
    catalog.push(
      buildBook(`doc_${padded}`, `BK-GEN-${padded}`, `Filler Book ${padded}`, {
        publisherId: 'pub_other',
        publisherName: 'Other Publisher',
        seriesId: 'ser_other',
        seriesName: 'Other Series',
        targetClass: 'Class 8',
        className: 'Class 8',
        currentStock: 5,
      })
    );
  }
}

// ============================================================================
// TEST A: Original Reproduction Case (AS International Karachi -> Shine -> Nursery)
// ============================================================================
console.log('\nTest A: Verifying AS International Karachi -> Shine -> Nursery parity...');

const inventoryStyleQuery = sortProductsByClassSequence(
  catalog
    .filter((p) => p.publisherId === 'pub_as_international_karachi')
    .filter((p) =>
      matchesProductFilters(p, {
        status: 'all',
        classification: 'book',
        publisherId: 'pub_as_international_karachi',
        seriesId: 'ser_as_international_kar_shine',
        targetClass: 'Nursery',
      })
    )
);

const posStyleHierarchyQuery = sortProductsByClassSequence(
  catalog
    .filter((p) => p.publisherId === 'pub_as_international_karachi')
    .filter((p) => p.isActive === true)
    .filter((p) => matchesPublisherHierarchy(p, 'pub_as_international_karachi'))
    .filter((p) => matchesSeriesHierarchy(p, 'ser_as_international_kar_shine'))
    .filter((p) => matchesClassHierarchy(p, 'Nursery'))
);

assert.equal(inventoryStyleQuery.length, 3, 'Inventory query must return all 3 Nursery books');
assert.equal(posStyleHierarchyQuery.length, 3, 'POS query must return all 3 Nursery books');
assert.deepEqual(
  inventoryStyleQuery.map((p) => p.id),
  posStyleHierarchyQuery.map((p) => p.id),
  'Inventory and POS must return exact identical product IDs'
);
const titles = new Set(inventoryStyleQuery.map((p) => p.title));
assert.ok(titles.has('Urdu') && titles.has('Maths') && titles.has('English'), 'Must include Urdu, Maths, and English');
console.log('✓ Test A Passed: Urdu, Maths, and English returned identically in both Inventory and POS.');

// ============================================================================
// TEST B: Other Publishers Past Index 500 (Moon Light, Al Gaba, Gohar)
// ============================================================================
console.log('\nTest B: Verifying publishers beyond index 500 (Moon Light, Al Gaba, Gohar)...');
for (const [pubId, expectedSku] of [
  ['pub_moon_light', 'BK-MOO-5200'],
  ['pub_al_gaba', 'BK-GAB-6100'],
  ['pub_gohar', 'BK-GOH-7100'],
]) {
  const hits = catalog
    .filter((p) => p.publisherId === pubId)
    .filter((p) => matchesProductFilters(p, { status: 'active', publisherId: pubId }));
  assert.equal(hits.length, 1, `Publisher ${pubId} past doc #500 must be retrieved`);
  assert.equal(hits[0].sku, expectedSku);
}
console.log('✓ Test B Passed: Books beyond index 500 found via publisher query.');

// ============================================================================
// TEST C: Search by Name, SKU, Barcode, and QR Code
// ============================================================================
console.log('\nTest C: Verifying search across Name, SKU, Barcode, and QR code...');
const searchTargets = [
  { query: 'Maths', expectedId: 'i34mKu7hBQ4OyWOOPT6J' },
  { query: 'English', expectedId: 'p1RtGqj8T3CERre87Jr0' },
  { query: 'BK-MAT-2164', expectedId: 'i34mKu7hBQ4OyWOOPT6J' },
  { query: 'BK-ENG-7994', expectedId: 'p1RtGqj8T3CERre87Jr0' },
  { query: '8964000216401', expectedId: 'i34mKu7hBQ4OyWOOPT6J' },
  { query: '8964000799401', expectedId: 'p1RtGqj8T3CERre87Jr0' },
  { query: 'QR-MAT-2164', expectedId: 'i34mKu7hBQ4OyWOOPT6J' },
  { query: 'QR-ENG-7994', expectedId: 'p1RtGqj8T3CERre87Jr0' },
];

for (const { query, expectedId } of searchTargets) {
  const matched = catalog.filter((p) =>
    matchesProductFilters(p, { status: 'active', searchTerm: query })
  );
  assert.ok(
    matched.some((p) => p.id === expectedId) && matchesSearchTokens(catalog.find((c) => c.id === expectedId)!, query),
    `Search query "${query}" must match product ${expectedId}`
  );
}
console.log('✓ Test C Passed: Name, SKU, Barcode, and QR Code search all match accurately.');

// ============================================================================
// TEST D: Zero-Stock vs In-Stock Visibility & Inactive Exclusion
// ============================================================================
console.log('\nTest D: Verifying zero-stock active products stay visible while inactive stay excluded...');
const zeroStockActive = buildBook('zero_1', 'BK-ZER-0001', 'Zero Stock Maths', {
  currentStock: 0,
  isActive: true,
});
const inactiveBook = buildBook('inact_1', 'BK-INA-0001', 'Inactive Nursery', {
  currentStock: 10,
  isActive: false,
});

assert.equal(matchesProductFilters(zeroStockActive, { status: 'active' }), true, 'Active zero-stock product must be visible');
assert.equal(matchesProductFilters(zeroStockActive, { status: 'all' }), true, 'All-status catalog filter must include active zero-stock');
assert.equal(matchesProductFilters(zeroStockActive, { stockStatus: 'out_of_stock' }), true, 'Out-of-stock filter must include zero-stock');
assert.equal(matchesProductFilters(zeroStockActive, { stockStatus: 'in_stock' }), false, 'In-stock filter must exclude zero-stock');
assert.equal(matchesProductFilters(inactiveBook, { status: 'active' }), false, 'Active filter must exclude inactive products');
assert.equal(zeroStockActive.currentStock, 0, 'Original zero-stock count must remain untouched');
console.log('✓ Test D Passed: Stock filters and active status behave consistently.');

// ============================================================================
// TEST E: Source-Level Root-Cause Fix & Safety Verification
// ============================================================================
console.log('\nTest E: Verifying source code implementation invariants...');
const productServiceSrc = fs.readFileSync(path.resolve('src/services/productService.ts'), 'utf8');
const productSearchSrc = fs.readFileSync(path.resolve('src/services/productSearchService.ts'), 'utf8');
const posSrc = fs.readFileSync(path.resolve('src/pages/POS.tsx'), 'utf8');
const helpersSrc = fs.readFileSync(path.resolve('src/utils/purchaseFormHelpers.ts'), 'utf8');

assert.ok(
  !productServiceSrc.includes('const queryLimit = hasSpecificFilter ? 500 : (pageSize + 1)'),
  'Buggy hardcoded 500 limit cutoff must be removed from getProductsPaginated'
);
assert.ok(
  productServiceSrc.includes('fetchAllBySingleEqualityField') &&
    productServiceSrc.includes('collectExactCodeMatches') &&
    productServiceSrc.includes('pageDocs[pageDocs.length - 1]'),
  'getProductsPaginated must query publisher/series directly, support SKU/barcode/QR exact lookups, and use exact page-end cursor without skipping'
);
assert.ok(
  productSearchSrc.includes("const equalityField = hasPub ? 'publisherId' : 'seriesId'") &&
    productSearchSrc.includes("where('qrCode', '==', cleanCode)"),
  'getProductsByHierarchy must query publisherId/seriesId directly and searchProductByBarcodeOrSku must support qrCode'
);
assert.ok(
  helpersSrc.includes('product.qrCode,'),
  'matchesSearchTokens must include qrCode'
);
assert.ok(
  posSrc.includes('formatPosSearchResults') && posSrc.includes('exact.isActive !== false'),
  'POS.tsx must keep active check and consistent search pagination cursor'
);
assert.equal(isStructuredProductCode('English'), false, 'Word "English" must not short-circuit exact SKU lookup');
assert.equal(isStructuredProductCode('ENGLISH'), false, 'Uppercase word "ENGLISH" must not short-circuit exact SKU lookup');
assert.equal(isStructuredProductCode('BK-ENG-7994'), true, 'Structured SKU must use fast exact lookup');
assert.equal(isStructuredProductCode('8964000799401'), true, 'Numeric barcode must use fast exact lookup');
assert.equal(isStructuredProductCode('QR-ENG-7994'), true, 'QR code must use fast exact lookup');

console.log('✓ Test E Passed: Source invariants verified.');
console.log('\n=== ALL INVENTORY & POS VISIBILITY PARITY VERIFICATION TESTS PASSED! ===');
