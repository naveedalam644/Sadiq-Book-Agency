import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  shouldDisplayInventoryProducts,
  getRelevantClassesForInventoryScope,
  matchesProductFilters,
  sortProductsByClassSequence,
} from '../src/utils/purchaseFormHelpers.ts';
import type { ProductDocument } from '../src/types/database.ts';

console.log('=== INVENTORY & ITEMS CLASS PRODUCT LISTING VERIFICATION ===\n');

const makeProd = (
  id: string,
  title: string,
  publisherId: string,
  publisherName: string,
  seriesId: string,
  seriesName: string,
  targetClass: string
): ProductDocument =>
  ({
    id,
    sku: `SKU-${id}`,
    title,
    classification: 'book',
    publisherId,
    publisherName,
    seriesId,
    seriesName,
    targetClass,
    className: targetClass,
    costPrice: 100,
    retailPrice: 200,
    currentStock: 25,
    lowStockThreshold: 5,
    unit: 'piece',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }) as ProductDocument;

const catalog: ProductDocument[] = [
  makeProd('1', 'Urdu Nursery', 'pub_as', 'AS International Karachi', 'ser_shine', 'Shine', 'Nursery'),
  makeProd('2', 'Maths Nursery', 'pub_as', 'AS International Karachi', 'ser_shine', 'Shine', 'Nursery'),
  makeProd('3', 'English Nursery', 'pub_as', 'AS International Karachi', 'ser_shine', 'Shine', 'Nursery'),
  makeProd('4', 'English Class 1', 'pub_as', 'AS International Karachi', 'ser_shine', 'Shine', 'Class 1'),
  makeProd('5', 'Urdu Class 1', 'pub_as', 'AS International Karachi', 'ser_shine', 'Shine', 'Class 1'),
  makeProd('6', 'Science Class 10', 'pub_as', 'AS International Karachi', 'ser_shine', 'Shine', 'Class 10'),
  makeProd('7', 'English Class 5', 'pub_as', 'AS International Karachi', 'ser_bright', 'Bright', 'Class 5'),
  makeProd('8', 'Urdu Nursery', 'pub_ml', 'Moon Light', 'ser_nk', 'New Kingdom', 'Nursery'),
];

const STANDARD = ['Play Group', 'Nursery', 'KG', 'Class 1', 'Class 2', 'Class 5', 'Class 10'];

// 1. Initial blank state keeps list hidden initially, while Case 1 (Publisher only) and Case 2 (Publisher + Series) show products immediately
assert.equal(
  shouldDisplayInventoryProducts({ publisherId: 'all', seriesId: 'all', targetClass: 'all', searchTerm: '' }),
  false
);
assert.equal(
  shouldDisplayInventoryProducts({ publisherId: 'pub_as', seriesId: 'all', targetClass: 'all', searchTerm: '' }),
  true,
  'Case 1: Only Publisher selected must display publisher products without requiring Series or Class'
);
assert.equal(
  shouldDisplayInventoryProducts({ publisherId: 'pub_as', seriesId: 'ser_shine', targetClass: 'all', searchTerm: '' }),
  true,
  'Case 2: Publisher + Series selected must display products across all classes without requiring Class'
);

// 2. Series -> Relevant Classes extraction
const asPublisherProducts = catalog.filter((p) => p.publisherId === 'pub_as');
const shineClasses = getRelevantClassesForInventoryScope({
  publisherProducts: asPublisherProducts,
  seriesId: 'ser_shine',
  seriesName: 'Shine',
  standardClasses: STANDARD,
});
assert.deepEqual(
  shineClasses,
  ['Nursery', 'Class 1', 'Class 10'],
  'Series dropdown must expose only the relevant Classes available in Shine series in canonical order'
);

const brightClasses = getRelevantClassesForInventoryScope({
  publisherProducts: asPublisherProducts,
  seriesId: 'ser_bright',
  seriesName: 'Bright',
  standardClasses: STANDARD,
});
assert.deepEqual(brightClasses, ['Class 5']);
console.log('[PASS] 1 & 2: Initial empty state & Series -> Relevant Classes filtering verified.');

// 3 & 4. Selecting Class automatically triggers display without needing Search text
const selectedFilters = {
  publisherId: 'pub_as',
  seriesId: 'ser_shine',
  seriesName: 'Shine',
  targetClass: 'Nursery',
  searchTerm: '',
};
assert.equal(
  shouldDisplayInventoryProducts(selectedFilters),
  true,
  'Class selection under Publisher -> Series -> Class must automatically display products without typing in Search'
);

const nurseryProducts = sortProductsByClassSequence(
  catalog.filter((p) => matchesProductFilters(p, selectedFilters))
);
assert.equal(nurseryProducts.length, 3, 'Must show all 3 Nursery products of AS International -> Shine');
assert.deepEqual(
  nurseryProducts.map((p) => p.title),
  ['English Nursery', 'Maths Nursery', 'Urdu Nursery']
);

// Class 1 exact match (must NOT include Class 10 or Nursery)
const class1Filters = { ...selectedFilters, targetClass: 'Class 1' };
const class1Products = catalog.filter((p) => matchesProductFilters(p, class1Filters));
assert.equal(class1Products.length, 2);
assert.ok(class1Products.every((p) => p.targetClass === 'Class 1'));
console.log('[PASS] 3 & 4: Class selection shows all relevant products automatically without requiring Search text.');

// 5 & 6. Search box works inside selected Publisher + Series + Class and filter updates work
const searchInsideClass = catalog.filter((p) =>
  matchesProductFilters(p, { ...selectedFilters, searchTerm: 'Maths' })
);
assert.equal(searchInsideClass.length, 1);
assert.equal(searchInsideClass[0].title, 'Maths Nursery');

// Search box alone also still displays products
assert.equal(
  shouldDisplayInventoryProducts({
    publisherId: 'all',
    seriesId: 'all',
    targetClass: 'all',
    searchTerm: 'Urdu',
  }),
  true
);

// Verify Inventory.tsx wires shouldDisplayInventoryProducts and getRelevantClassesForInventoryScope
const invSrc = fs.readFileSync('src/pages/Inventory.tsx', 'utf8');
assert.ok(invSrc.includes('shouldDisplayInventoryProducts(productFilters)'));
assert.ok(invSrc.includes('getRelevantClassesForInventoryScope('));
assert.ok(invSrc.includes('if (shouldShowProducts) {'));
console.log('[PASS] 5 & 6: Scoped Search within selected hierarchy & filter updates verified.');

console.log('\nALL INVENTORY CLASS PRODUCT LISTING TESTS PASSED.');
