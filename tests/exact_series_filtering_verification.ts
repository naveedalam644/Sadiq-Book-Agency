import assert from 'node:assert/strict';
import {
  matchesSeriesHierarchy,
  matchesProductFilters,
  matchesProductSearch,
} from '../src/utils/purchaseFormHelpers.ts';
import type { ProductDocument } from '../src/types/database.ts';

console.log('====================================================================');
console.log(' EXACT POS SERIES FILTERING VERIFICATION SUITE');
console.log('====================================================================\n');

const baseProduct = {
  classification: 'book' as const,
  isActive: true,
  costPrice: 400,
  retailPrice: 800,
  wholesalePrice: 760,
  currentStock: 50,
  lowStockThreshold: 10,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

const gScienceKingdom: ProductDocument = {
  ...baseProduct,
  id: 'prod_kingdom_4',
  title: 'G Science',
  sku: 'BK-GSC-4595',
  publisherId: 'pub_moon_light',
  publisherName: 'Moon Light',
  seriesId: 'ser_moon_light_kingdom',
  seriesName: 'Kingdom',
  targetClass: 'Class 4',
  wholesalePrice: 760,
  currentStock: 100,
};

const gScienceNewKingdom: ProductDocument = {
  ...baseProduct,
  id: 'prod_new_kingdom_4',
  title: 'G Science',
  sku: 'BK-GSC-8644',
  publisherId: 'pub_moon_light',
  publisherName: 'Moon Light',
  seriesId: 'ser_moon_light_new_kingdom',
  seriesName: 'New Kingdom',
  targetClass: 'Class 4',
  wholesalePrice: 780,
  currentStock: 75,
};

const urduNewKingdom4: ProductDocument = {
  ...baseProduct,
  id: 'prod_new_kingdom_urdu_4',
  title: 'Urdu',
  sku: 'BK-URD-8645',
  publisherId: 'pub_moon_light',
  publisherName: 'Moon Light',
  seriesId: 'ser_moon_light_new_kingdom',
  seriesName: 'New Kingdom',
  targetClass: 'Class 4',
};

const shineBook: ProductDocument = {
  ...baseProduct,
  id: 'prod_shine_1',
  title: 'English',
  sku: 'BK-ENG-1',
  publisherId: 'pub_as',
  publisherName: 'AS International Karachi',
  seriesId: 'ser_as_shine',
  seriesName: 'Shine',
  targetClass: 'Class 1',
};

const sunshineBook: ProductDocument = {
  ...baseProduct,
  id: 'prod_sunshine_1',
  title: 'English',
  sku: 'BK-ENG-2',
  publisherId: 'pub_as',
  publisherName: 'AS International Karachi',
  seriesId: 'ser_as_sunshine',
  seriesName: 'Sunshine',
  targetClass: 'Class 1',
};

const titleContainingKingdomBook: ProductDocument = {
  ...baseProduct,
  id: 'prod_other_series_title',
  title: 'Animal Kingdom Readers',
  sku: 'BK-ANM-1',
  publisherId: 'pub_moon_light',
  publisherName: 'Moon Light',
  seriesId: 'ser_moon_light_readers',
  seriesName: 'Readers',
  targetClass: 'Class 4',
};

const catalog = [
  gScienceKingdom,
  gScienceNewKingdom,
  urduNewKingdom4,
  shineBook,
  sunshineBook,
  titleContainingKingdomBook,
];

// 1. Exact reproduction: Moon Light -> New Kingdom -> Class 4 + search "science"
const newKingdomSearch = catalog.filter((p) =>
  matchesProductFilters(p, {
    status: 'active',
    classification: 'book',
    publisherId: 'pub_moon_light',
    seriesId: 'ser_moon_light_new_kingdom',
    seriesName: 'New Kingdom',
    targetClass: 'Class 4',
    searchTerm: 'science',
  })
);
assert.deepEqual(
  newKingdomSearch.map((p) => p.sku),
  ['BK-GSC-8644'],
  'New Kingdom + Class 4 + "science" MUST return ONLY BK-GSC-8644 (never Kingdom BK-GSC-4595)'
);

// 1b. Same check WITHOUT seriesName argument (pure ID fallback)
const newKingdomIdOnly = catalog.filter((p) =>
  matchesProductFilters(p, {
    status: 'active',
    classification: 'book',
    publisherId: 'pub_moon_light',
    seriesId: 'ser_moon_light_new_kingdom',
    targetClass: 'Class 4',
    searchTerm: 'science',
  })
);
assert.deepEqual(newKingdomIdOnly.map((p) => p.sku), ['BK-GSC-8644']);
console.log('✓ PASS Test 1: Moon Light -> New Kingdom -> Class 4 returns ONLY New Kingdom');

// 2. Opposite filter: Moon Light -> Kingdom -> Class 4
const kingdomResults = catalog.filter((p) =>
  matchesProductFilters(p, {
    status: 'active',
    classification: 'book',
    publisherId: 'pub_moon_light',
    seriesId: 'ser_moon_light_kingdom',
    seriesName: 'Kingdom',
    targetClass: 'Class 4',
    searchTerm: 'science',
  })
);
assert.deepEqual(
  kingdomResults.map((p) => p.sku),
  ['BK-GSC-4595'],
  'Kingdom + Class 4 MUST return ONLY BK-GSC-4595 (never New Kingdom or "Animal Kingdom Readers")'
);
console.log('✓ PASS Test 2: Moon Light -> Kingdom -> Class 4 returns ONLY Kingdom (excludes New Kingdom & title-substring books)');

// 3. Repeated switching between New Kingdom and Kingdom without search term
const browseNewKingdom = catalog.filter((p) =>
  matchesProductSearch(
    p,
    '',
    'all',
    'book',
    'all',
    'pub_moon_light',
    'ser_moon_light_new_kingdom',
    'Class 4',
    'Moon Light',
    'New Kingdom'
  )
);
assert.deepEqual(browseNewKingdom.map((p) => p.sku), ['BK-GSC-8644', 'BK-URD-8645']);

const browseKingdom = catalog.filter((p) =>
  matchesProductSearch(
    p,
    '',
    'all',
    'book',
    'all',
    'pub_moon_light',
    'ser_moon_light_kingdom',
    'Class 4',
    'Moon Light',
    'Kingdom'
  )
);
assert.deepEqual(browseKingdom.map((p) => p.sku), ['BK-GSC-4595']);
console.log('✓ PASS Test 3: Switching repeatedly between New Kingdom and Kingdom produces clean exact lists');

// 4. Other prefix/substring-overlapping series (Shine vs Sunshine, name-only legacy without seriesId)
assert.equal(matchesSeriesHierarchy(shineBook, 'ser_as_sunshine', 'Sunshine'), false);
assert.equal(matchesSeriesHierarchy(sunshineBook, 'ser_as_shine', 'Shine'), false);

const nameOnlyKingdom: ProductDocument = {
  ...gScienceKingdom,
  seriesId: undefined,
  seriesName: 'Kingdom',
};
assert.equal(
  matchesSeriesHierarchy(nameOnlyKingdom, 'ser_moon_light_new_kingdom', 'New Kingdom'),
  false,
  'Product with seriesName="Kingdom" (no seriesId) must NOT match New Kingdom'
);
assert.equal(
  matchesSeriesHierarchy(nameOnlyKingdom, 'ser_moon_light_kingdom', 'Kingdom'),
  true,
  'Product with seriesName="Kingdom" (no seriesId) matches Kingdom'
);
console.log('✓ PASS Test 4: Shine vs Sunshine and seriesName-only products match strictly without cross-contamination');

// 5. Legacy product with neither seriesId nor seriesName still falls back to title phrase
const legacyNoSeries: ProductDocument = {
  ...baseProduct,
  id: 'legacy_1',
  title: 'eSCHOLOFY W. English',
  sku: 'BK-ESC-1540',
  publisherId: 'pub_moonlight',
  publisherName: 'Moon Light',
  targetClass: 'Play Group',
};
assert.equal(matchesSeriesHierarchy(legacyNoSeries, 'ser_escholofy', 'Eschoolify'), true);
console.log('✓ PASS Test 5: Legacy products missing seriesId and seriesName retain backward-compatible matching');

console.log('\n====================================================================');
console.log(' ALL 5 EXACT POS SERIES FILTERING TESTS PASSED!');
console.log('====================================================================');
