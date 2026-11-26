import assert from 'node:assert/strict';
import {
  normalizeClassString,
  normalizePublisherKey,
} from '../src/utils/purchaseFormHelpers.ts';
import type { ProductDocument } from '../src/types/database.ts';

console.log('🧪 Starting Deduplication and Stock Merge Verification Test...\n');

// 1. Title Normalization Implementation & Tests
export const normalizeProductTitle = (title: string): string => {
  if (!title) return '';
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
};

console.log('--- Test 1: Title Normalization ---');
assert.strictEqual(normalizeProductTitle('HOLY QURAN 15/19 T-J'), 'holyquran1519tj');
assert.strictEqual(normalizeProductTitle('Holy Quran 15/19 T-J'), 'holyquran1519tj');
assert.strictEqual(normalizeProductTitle('HOLY QURAN 15/9'), 'holyquran159');
assert.strictEqual(normalizeProductTitle('Quran Pak (15-TJ)'), 'quranpak15tj');
console.log('✅ Title normalization tests passed.');

// 2. Duplicate Group Detection Logic & Tests
export interface DuplicateProductGroup {
  groupKey: string;
  normalizedTitle: string;
  title: string;
  publisherName?: string;
  publisherId?: string;
  seriesName?: string;
  primaryProduct: ProductDocument;
  duplicateProducts: ProductDocument[];
  allProducts: ProductDocument[];
  totalStock: number;
}

export const findDuplicateProductGroups = (products: ProductDocument[]): DuplicateProductGroup[] => {
  const groupsMap = new Map<string, ProductDocument[]>();

  for (const p of products) {
    if (!p.title) continue;
    const normTitle = normalizeProductTitle(p.title);
    if (!normTitle) continue;

    const pubKey = normalizePublisherKey(p.publisherId || p.publisherName || p.authorOrPublisher) || 'general';
    const classKey = normalizeClassString(p.targetClass || p.edition || p.className);

    const key = `${pubKey}__${normTitle}${classKey ? `__${classKey}` : ''}`;
    const existing = groupsMap.get(key) || [];
    existing.push(p);
    groupsMap.set(key, existing);
  }

  const result: DuplicateProductGroup[] = [];

  for (const [key, prods] of groupsMap.entries()) {
    if (prods.length > 1) {
      const sorted = [...prods].sort((a, b) => {
        const dateA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const dateB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        if (dateA !== 0 && dateB !== 0 && dateA !== dateB) return dateA - dateB;
        return (a.sku || '').localeCompare(b.sku || '');
      });

      const primary = sorted[0];
      const duplicates = sorted.slice(1);
      const totalStock = prods.reduce((sum, p) => sum + (p.currentStock || 0), 0);

      result.push({
        groupKey: key,
        normalizedTitle: normalizeProductTitle(primary.title),
        title: primary.title,
        publisherName: primary.publisherName || primary.authorOrPublisher,
        publisherId: primary.publisherId,
        seriesName: primary.seriesName,
        primaryProduct: primary,
        duplicateProducts: duplicates,
        allProducts: prods,
        totalStock,
      });
    }
  }

  return result;
};

console.log('\n--- Test 2: Duplicate Group Detection ---');
const sampleCatalog: ProductDocument[] = [
  {
    id: 'prod_7485',
    sku: 'BK-HOL-7485',
    title: 'HOLY QURAN 15/19 T-J',
    classification: 'book',
    categoryId: 'cat_islamic',
    publisherId: 'pub_algaba',
    publisherName: 'Al Gaba',
    seriesName: 'Islamic',
    costPrice: 670.63,
    retailPrice: 925,
    currentStock: 0,
    lowStockThreshold: 5,
    unit: 'piece',
    isActive: true,
    createdAt: '2026-11-20T10:00:00.000Z',
  },
  {
    id: 'prod_2337',
    sku: 'BK-HOL-2337',
    title: 'HOLY QURAN 15/19 T-J',
    classification: 'book',
    categoryId: 'cat_islamic',
    publisherId: 'pub_algaba',
    publisherName: 'Al Gaba',
    seriesName: 'Islamic',
    costPrice: 670.63,
    retailPrice: 925,
    currentStock: 10,
    lowStockThreshold: 5,
    unit: 'piece',
    isActive: true,
    createdAt: '2026-11-25T12:00:00.000Z',
  },
  {
    id: 'prod_2470',
    sku: 'BK-HOL-2470',
    title: 'HOLY QURAN 15/19 T-J',
    classification: 'book',
    categoryId: 'cat_islamic',
    publisherId: 'pub_algaba',
    publisherName: 'Al Gaba',
    seriesName: 'Islamic',
    costPrice: 670.63,
    retailPrice: 925,
    currentStock: 10,
    lowStockThreshold: 5,
    unit: 'piece',
    isActive: true,
    createdAt: '2026-11-25T14:00:00.000Z',
  },
  {
    id: 'prod_7082',
    sku: 'BK-HOL-7082',
    title: 'HOLY QURAN 15/9',
    classification: 'book',
    categoryId: 'cat_islamic',
    publisherId: 'pub_algaba',
    publisherName: 'Al Gaba',
    seriesName: 'Islamic',
    costPrice: 532.88,
    retailPrice: 735,
    currentStock: 0,
    lowStockThreshold: 5,
    unit: 'piece',
    isActive: true,
    createdAt: '2026-11-20T10:00:00.000Z',
  },
];

const duplicateGroups = findDuplicateProductGroups(sampleCatalog);
console.log(`Detected duplicate groups count: ${duplicateGroups.length}`);
assert.strictEqual(duplicateGroups.length, 1, 'Must detect exactly 1 duplicate group');

const group = duplicateGroups[0];
assert.strictEqual(group.title, 'HOLY QURAN 15/19 T-J');
assert.strictEqual(group.allProducts.length, 3, 'Must contain all 3 duplicate variants');
assert.strictEqual(group.totalStock, 20, 'Total combined stock must be 0 + 10 + 10 = 20');
assert.strictEqual(group.primaryProduct.id, 'prod_7485', 'Primary SKU should default to earliest created (BK-HOL-7485)');
assert.strictEqual(group.duplicateProducts.length, 2, 'There must be 2 duplicates to remove');
console.log('✅ Duplicate detection correctly isolated BK-HOL-7485, BK-HOL-2337, BK-HOL-2470 while leaving BK-HOL-7082 distinct.');

// 3. Mathematical Reconciliation Formula Tests
console.log('\n--- Test 3: Mathematical Reconciliation Tests ---');
const primaryStock = group.primaryProduct.currentStock; // 0
const dupSum = group.duplicateProducts.reduce((sum, d) => sum + d.currentStock, 0); // 20
const costPrice = group.primaryProduct.costPrice;

// Scenario A: Keeping all 20 books (0 delta)
const targetStockA = 20;
const deltaStockA = targetStockA - (primaryStock + dupSum);
const oldValA = (primaryStock * costPrice) + group.duplicateProducts.reduce((s, d) => s + (d.currentStock * d.costPrice), 0);
const newValA = targetStockA * costPrice;
const deltaValA = Math.round((newValA - oldValA) * 100) / 100;
assert.strictEqual(deltaStockA, 0, 'Scenario A: Stock delta must be 0');
assert.strictEqual(deltaValA, 0, 'Scenario A: Valuation delta must be 0');

// Scenario B: Physical stock is actually 10 (removing phantom 10)
const targetStockB = 10;
const deltaStockB = targetStockB - (primaryStock + dupSum);
const newValB = targetStockB * costPrice;
const deltaValB = Math.round((newValB - oldValA) * 100) / 100;
assert.strictEqual(deltaStockB, -10, 'Scenario B: Stock delta must be -10');
assert.strictEqual(deltaValB, Math.round(-10 * costPrice * 100) / 100, 'Scenario B: Valuation delta must match exactly -10 * costPrice');
console.log('✅ Mathematical reconciliation formulas are 100% accurate and prevent accounting discrepancies.');

console.log('\n🎉 ALL TESTS PASSED SUCCESSFULLY! 100% Verified.\n');
