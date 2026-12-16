import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  filterRoughBillBooksBySeries,
  getAvailableClassesForRoughBillSeries,
  filterRoughBillBooksByClass,
  NO_CLASS_OPTION_VALUE,
} from '../src/utils/roughBillBookHelpers.ts';
import type { ProductDocument } from '../src/types/database';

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

const makeBook = (
  id: string,
  overrides: Partial<ProductDocument> = {}
): ProductDocument =>
  ({
    id,
    title: overrides.title || `Book ${id}`,
    titleLower: (overrides.title || `Book ${id}`).toLowerCase(),
    sku: overrides.sku || `BK-${id}`,
    category: 'book',
    classification: overrides.classification || 'book',
    publisherId: overrides.publisherId ?? 'pub-ml',
    publisherName: overrides.publisherName ?? 'Moon Light',
    seriesId: overrides.seriesId ?? 'ser_moonlight_newkingdom',
    seriesName: overrides.seriesName ?? 'New Kingdom',
    targetClass: overrides.targetClass ?? 'Class 1',
    costPrice: 200,
    retailPrice: 350,
    wholesalePrice: 280,
    currentStock: 50,
    lowStockThreshold: 5,
    unit: 'piece',
    isActive: true,
    createdAt: '',
    updatedAt: '',
    ...overrides,
  }) as ProductDocument;

console.log('\n================================================================');
console.log('📋 ROUGH BILL BOOK SELECTION FLOW VERIFICATION');
console.log('================================================================\n');

const sampleCatalog: ProductDocument[] = [
  makeBook('nk-pg-eng', { title: 'English', targetClass: 'Play Group' }),
  makeBook('nk-nur-urd', { title: 'Urdu', targetClass: 'Nursery' }),
  makeBook('nk-c1-mat', { title: 'Maths', targetClass: 'Class 1' }),
  makeBook('nk-c1-eng', { title: 'English', targetClass: 'Class 1' }),
  makeBook('nk-c10-sci', { title: 'Physics', targetClass: 'Class 10' }),
  // Different series whose name is a substring ("Kingdom" vs "New Kingdom")
  makeBook('k-c1-sci', {
    title: 'G Science',
    seriesId: 'ser_moonlight_kingdom',
    seriesName: 'Kingdom',
    targetClass: 'Class 1',
  }),
  // Notebook under same publisher must not appear in Books flow
  makeBook('nb-1', {
    title: 'Register Large',
    classification: 'notebook',
    seriesId: '',
    seriesName: '',
    targetClass: '',
  }),
];

test('1. Publisher -> Series Filtering Requires Series Selection & Prevents Substring Series Bleed', () => {
  const beforeSeries = filterRoughBillBooksBySeries({
    books: sampleCatalog,
    publisherId: 'pub-ml',
    publisherName: 'Moon Light',
    seriesId: '',
    seriesName: '',
    requireSeriesSelection: true,
  });
  assert.equal(beforeSeries.length, 0);

  const newKingdomBooks = filterRoughBillBooksBySeries({
    books: sampleCatalog,
    publisherId: 'pub-ml',
    publisherName: 'Moon Light',
    seriesId: 'ser_moonlight_newkingdom',
    seriesName: 'New Kingdom',
    requireSeriesSelection: true,
  });
  assert.equal(newKingdomBooks.length, 5);
  assert.ok(newKingdomBooks.every((b) => b.seriesName === 'New Kingdom'));
  assert.ok(!newKingdomBooks.some((b) => b.id === 'k-c1-sci'), 'Kingdom book must NOT appear under New Kingdom');
  assert.ok(!newKingdomBooks.some((b) => b.id === 'nb-1'), 'Notebook must NOT appear in Books list');
});

test('2. Available Classes Extracted Strictly for Selected Series in Academic PG -> 10th Sequence', () => {
  const newKingdomBooks = filterRoughBillBooksBySeries({
    books: sampleCatalog,
    publisherId: 'pub-ml',
    publisherName: 'Moon Light',
    seriesId: 'ser_moonlight_newkingdom',
    seriesName: 'New Kingdom',
    requireSeriesSelection: true,
  });

  const classes = getAvailableClassesForRoughBillSeries(newKingdomBooks);
  assert.deepEqual(
    classes.map((c) => `${c.label} (${c.count})`),
    ['Play Group (1)', 'Nursery (1)', 'Class 1 (2)', 'Class 10 (1)']
  );

  // Switching to Kingdom shows ONLY Kingdom's classes
  const kingdomBooks = filterRoughBillBooksBySeries({
    books: sampleCatalog,
    publisherId: 'pub-ml',
    publisherName: 'Moon Light',
    seriesId: 'ser_moonlight_kingdom',
    seriesName: 'Kingdom',
    requireSeriesSelection: true,
  });
  const kingdomClasses = getAvailableClassesForRoughBillSeries(kingdomBooks);
  assert.deepEqual(kingdomClasses.map((c) => c.label), ['Class 1']);
});

test('3. Exact Class Filtering Separates Class 1 from Class 10 & Returns Sorted Books List', () => {
  const newKingdomBooks = filterRoughBillBooksBySeries({
    books: sampleCatalog,
    publisherId: 'pub-ml',
    publisherName: 'Moon Light',
    seriesId: 'ser_moonlight_newkingdom',
    seriesName: 'New Kingdom',
    requireSeriesSelection: true,
  });

  assert.equal(filterRoughBillBooksByClass(newKingdomBooks, '').length, 0);

  const class1Books = filterRoughBillBooksByClass(newKingdomBooks, 'Class 1');
  assert.deepEqual(
    class1Books.map((b) => b.id),
    ['nk-c1-eng', 'nk-c1-mat']
  );

  const class10Books = filterRoughBillBooksByClass(newKingdomBooks, 'Class 10');
  assert.deepEqual(
    class10Books.map((b) => b.id),
    ['nk-c10-sci']
  );

  // No-class book grouping fallback
  const noClassBook = makeBook('no-cls', { targetClass: '', className: '', title: 'Atlas' });
  const withNoClass = [...newKingdomBooks, noClassBook];
  const noClassOpts = getAvailableClassesForRoughBillSeries(withNoClass);
  assert.ok(noClassOpts.some((o) => o.value === NO_CLASS_OPTION_VALUE));
  assert.deepEqual(
    filterRoughBillBooksByClass(withNoClass, NO_CLASS_OPTION_VALUE).map((b) => b.id),
    ['no-cls']
  );
});

test('4. RoughBillModal Compact Books List UI & Preserved Selection/Calculation Workflow', () => {
  const modalSrc = fs.readFileSync(
    path.join(process.cwd(), 'src', 'components', 'roughBill', 'RoughBillModal.tsx'),
    'utf8'
  );
  assert.ok(modalSrc.includes('3. Class *'), 'RoughBillModal must render Step 3 Class selector');
  assert.ok(modalSrc.includes('filterRoughBillBooksBySeries'));
  assert.ok(modalSrc.includes('getAvailableClassesForRoughBillSeries'));
  assert.ok(modalSrc.includes('filterRoughBillBooksByClass'));
  assert.ok(modalSrc.includes('buildCompactBookMetadataValues'), 'Books list must use compact POS metadata formatting');
  assert.ok(modalSrc.includes('handleSelectProduct(p)'), 'Clicking book row must still select product for addition to Rough Bill');
  assert.ok(modalSrc.includes('handleAddSelectedProductToBill'), 'Existing Add to Bill calculation handler must remain intact');
});

console.log(`\n🎉 ALL ROUGH BILL HIERARCHY TESTS PASSED (${passed}/4)!\n`);
