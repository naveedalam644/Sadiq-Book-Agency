import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { ProductDocument } from '../src/types/database.ts';
import {
  resolveCanonicalClassKey,
  matchesClassHierarchy,
  matchesProductFilters,
  matchesProductSearch,
} from '../src/utils/purchaseFormHelpers.ts';

console.log('--- Starting Exact Class Filtering Verification ---');

const makeBook = (overrides: Partial<ProductDocument>): ProductDocument => ({
  id: 'prod_default',
  sku: 'BK-DEF-0001',
  title: 'Default Book',
  classification: 'book',
  categoryId: 'cat_primary',
  categoryName: 'Primary',
  publisherId: 'pub_as_international_karachi',
  publisherName: 'AS International Karachi',
  seriesId: 'ser_shine',
  seriesName: 'Shine',
  authorOrPublisher: 'AS International Karachi',
  costPrice: 300,
  retailPrice: 500,
  currentStock: 10,
  lowStockThreshold: 5,
  unit: 'piece',
  isActive: true,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...overrides,
});

// Real-world reproduction records from catalog
const catalog: ProductDocument[] = [
  // AS International -> Shine -> Nursery (has edition "Lower KG")
  makeBook({
    id: 'shine_nur_eng',
    sku: 'BK-ENG-7994',
    title: 'English',
    targetClass: 'Nursery',
    className: 'Nursery',
    edition: 'Lower KG',
  }),
  // AS International -> Shine -> Prep / KG (has edition "Upper KG")
  makeBook({
    id: 'shine_kg_eng',
    sku: 'BK-ENG-8713',
    title: 'English',
    targetClass: 'Prep / KG',
    className: 'Prep / KG',
    edition: 'Upper KG',
  }),
  // AS International -> Inspire Me -> Play Group (has edition "Level 1")
  makeBook({
    id: 'inspire_pg_maths',
    sku: 'BK-BRI-8830',
    title: 'Bright Champ Workbook Maths',
    seriesId: 'ser_inspire',
    seriesName: 'Inspire Me',
    targetClass: 'Play Group',
    className: 'Play Group',
    edition: 'Level 1',
  }),
  // Moon Light -> Eschoolify -> Play Group (edition "A")
  makeBook({
    id: 'ml_pg_art',
    sku: 'BK-ART-1089',
    title: 'Art & Craft',
    publisherId: 'pub_moon_light',
    publisherName: 'Moon Light',
    seriesId: 'ser_eschoolify',
    seriesName: 'Eschoolify',
    targetClass: 'Play Group',
    className: 'Play Group',
    edition: 'A',
  }),
  // Moon Light -> Eschoolify -> Prep / KG (edition "C")
  makeBook({
    id: 'ml_kg_art',
    sku: 'BK-ART-6804',
    title: 'Art & Craft',
    publisherId: 'pub_moon_light',
    publisherName: 'Moon Light',
    seriesId: 'ser_eschoolify',
    seriesName: 'Eschoolify',
    targetClass: 'Prep / KG',
    className: 'Prep / KG',
    edition: 'C',
  }),
  // Moon Light -> Eschoolify -> Class 1 (edition "1")
  makeBook({
    id: 'ml_c1_eng',
    sku: 'BK-ENG-1150',
    title: 'English',
    publisherId: 'pub_moon_light',
    publisherName: 'Moon Light',
    seriesId: 'ser_eschoolify',
    seriesName: 'Eschoolify',
    targetClass: 'Class 1',
    className: 'Class 1',
    edition: '1',
  }),
  // Moon Light -> Eschoolify -> Class 2 (edition "2")
  makeBook({
    id: 'ml_c2_eng',
    sku: 'BK-ENG-2200',
    title: 'English',
    publisherId: 'pub_moon_light',
    publisherName: 'Moon Light',
    seriesId: 'ser_eschoolify',
    seriesName: 'Eschoolify',
    targetClass: 'Class 2',
    className: 'Class 2',
    edition: '2',
  }),
  // Oxford -> Skill Lab -> Class 10 (edition "10")
  makeBook({
    id: 'ox_c10_isl',
    sku: 'BK-ISL-4756',
    title: 'Skill Lab Islamyat',
    publisherId: 'pub_oxford',
    publisherName: 'Oxford',
    seriesId: 'ser_skill_lab',
    seriesName: 'Skill Lab',
    targetClass: 'Class 10',
    className: 'Class 10',
    edition: '10',
  }),
  // Legacy Class 10 without targetClass (only edition "10")
  makeBook({
    id: 'legacy_c10',
    sku: 'BK-LEG-1010',
    title: 'Legacy Biology',
    edition: '10',
  }),
  // Item without any class (Stationery / General Book)
  makeBook({
    id: 'no_class_item',
    sku: 'GN-GEN-0001',
    title: 'Holy Quran 15 Lines',
    classification: 'book',
  }),
];

// Test 1: Canonical key checks
console.log('Test 1: Verifying resolveCanonicalClassKey mappings...');
assert.equal(resolveCanonicalClassKey('Play Group'), 'pg');
assert.equal(resolveCanonicalClassKey('Playgroup'), 'pg');
assert.equal(resolveCanonicalClassKey('PG'), 'pg');
assert.equal(resolveCanonicalClassKey('Nursery'), 'nursery');
assert.equal(resolveCanonicalClassKey('Prep / KG'), 'prep_kg');
assert.equal(resolveCanonicalClassKey('KG'), 'prep_kg');
assert.equal(resolveCanonicalClassKey('Class 1'), 'class_1');
assert.equal(resolveCanonicalClassKey('Class 2'), 'class_2');
assert.equal(resolveCanonicalClassKey('Class 10'), 'class_10');
assert.equal(resolveCanonicalClassKey('10th'), 'class_10');
assert.equal(resolveCanonicalClassKey('1st'), 'class_1');
console.log('✓ Test 1 Passed.');

// Test 2: Strict class isolation across Play Group, Nursery, Prep/KG, Class 1, Class 2, Class 10
console.log('Test 2: Verifying strict isolation across Playgroup, Nursery, KG, Class 1, Class 2, Class 10...');
const expectIdsForClass = (cls: string, expectedIds: string[]) => {
  const actualIds = catalog
    .filter((p) => matchesClassHierarchy(p, cls))
    .filter((p) => matchesProductFilters(p, { targetClass: cls }))
    .filter((p) => matchesProductSearch(p, '', 'all', 'all', 'all', 'all', 'all', cls))
    .map((p) => p.id);
  assert.deepEqual(
    actualIds,
    expectedIds,
    `Class "${cls}" returned ${JSON.stringify(actualIds)}, expected ${JSON.stringify(expectedIds)}`
  );
};

expectIdsForClass('Play Group', ['inspire_pg_maths', 'ml_pg_art']);
expectIdsForClass('Nursery', ['shine_nur_eng']);
expectIdsForClass('Prep / KG', ['shine_kg_eng', 'ml_kg_art']);
expectIdsForClass('Class 1', ['ml_c1_eng']);
expectIdsForClass('Class 2', ['ml_c2_eng']);
expectIdsForClass('Class 10', ['ox_c10_isl', 'legacy_c10']);
console.log('✓ Test 2 Passed.');

// Test 3: Shine -> Class 1 must return [] (not Nursery/Lower KG or Prep/KG)
console.log('Test 3: Verifying AS International -> Shine -> Class 1 & Prep/KG...');
const shineClass1 = catalog.filter(
  (p) => p.seriesId === 'ser_shine' && matchesClassHierarchy(p, 'Class 1')
);
const shinePrepKg = catalog.filter(
  (p) => p.seriesId === 'ser_shine' && matchesClassHierarchy(p, 'Prep / KG')
);
assert.equal(shineClass1.length, 0, 'Shine has no Class 1 books');
assert.deepEqual(
  shinePrepKg.map((p) => p.id),
  ['shine_kg_eng'],
  'Shine Prep / KG must NOT include Nursery Lower KG book'
);
console.log('✓ Test 3 Passed.');

// Test 4: Classless product still visible under "All Classes"
console.log('Test 4: Verifying classless products remain visible under All Classes...');
assert.equal(matchesClassHierarchy(catalog[catalog.length - 1], 'all'), true);
assert.equal(matchesClassHierarchy(catalog[catalog.length - 1], 'Class 1'), false);
console.log('✓ Test 4 Passed.');

// Test 5: Source check for AddBookToSetModal using matchesClassHierarchy
console.log('Test 5: Verifying all UI filters use matchesClassHierarchy...');
const addBookSrc = fs.readFileSync(path.resolve('src/components/syllabus/AddBookToSetModal.tsx'), 'utf8');
assert.ok(addBookSrc.includes('matchesClassHierarchy(p, cls)'), 'AddBookToSetModal must use matchesClassHierarchy');
console.log('✓ Test 5 Passed.');

console.log('\n=== ALL EXACT CLASS FILTERING VERIFICATION TESTS PASSED! ===');
