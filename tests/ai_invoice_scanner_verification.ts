import assert from 'assert';
import {
  matchExtractedItemsWithCatalog,
  matchPublisherToSupplier,
} from '../src/services/aiInvoiceService.ts';
import type { ProductDocument, SupplierDocument } from '../src/types/database.ts';

console.log('🧪 Starting AI Invoice Scanner Verification Tests...\n');

// 1. Mock Catalog Products
const mockProducts: ProductDocument[] = [
  {
    id: 'prod_1',
    sku: 'BK-2847',
    barcode: '2847',
    title: 'New Kingdom Math 2',
    classification: 'book',
    categoryId: 'cat_primary',
    publisherId: 'sup_moonlight',
    publisherName: 'Moon Light Publishers',
    seriesName: 'Kingdom',
    targetClass: 'Class 2',
    costPrice: 468,
    retailPrice: 780,
    mrp: 780,
    publisherDiscountPercent: 40,
    currentStock: 100,
    lowStockThreshold: 10,
    unit: 'piece',
    isActive: true,
  },
  {
    id: 'prod_2',
    sku: 'BK-9789695099216',
    barcode: '978-969-509-921-6',
    title: 'NEW ACTIVE MATHEMATICS - 1 (APPROVED)',
    classification: 'book',
    categoryId: 'cat_primary',
    publisherId: 'sup_algaba',
    publisherName: 'Al-Gaba Educational Books',
    seriesName: 'Active Mathematics',
    targetClass: 'Class 1',
    costPrice: 273,
    retailPrice: 390,
    mrp: 390,
    publisherDiscountPercent: 30,
    currentStock: 50,
    lowStockThreshold: 10,
    unit: 'piece',
    isActive: true,
  },
];

// 2. Mock Registered Suppliers
const mockSuppliers: SupplierDocument[] = [
  {
    id: 'sup_moonlight',
    companyName: 'Moon Light Publishers',
    contactPerson: 'Irfan Hanif',
    phone: '042-37111000',
    currentBalance: 50000,
    isActive: true,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  },
  {
    id: 'sup_algaba',
    companyName: 'Al-Gaba Educational Books',
    contactPerson: 'Zubair',
    phone: '021-32628266',
    currentBalance: 30000,
    isActive: true,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  },
];

// TEST 1: Match Publisher to Supplier
console.log('Testing Test 1: Publisher Matching...');
const matchedSup1 = matchPublisherToSupplier('Moon Light Publishers (Super Star)', mockSuppliers);
assert.strictEqual(matchedSup1, 'sup_moonlight', 'Should match Moon Light Publishers');

const matchedSup2 = matchPublisherToSupplier('Al-Gaba Educational Books Karachi', mockSuppliers);
assert.strictEqual(matchedSup2, 'sup_algaba', 'Should match Al-Gaba Educational Books');

const unmatchedSup = matchPublisherToSupplier('Unknown Foreign Publisher', mockSuppliers);
assert.strictEqual(unmatchedSup, undefined, 'Unknown supplier should return undefined');
console.log('✅ Test 1 Passed: Publisher matching correctly identified suppliers.');

// TEST 2: Match Extracted Line Items against Catalog
console.log('\nTesting Test 2: Item Matching & Calculations...');
const rawExtractedItems = [
  {
    codeOrIsbn: '2847',
    title: 'New Kingdom Math 2',
    quantity: 50,
    mrp: 780,
    discountPercent: 40,
  },
  {
    codeOrIsbn: '978-969-509-921-6',
    title: 'NEW ACTIVE MATHEMATICS - 1 (APPROVED)',
    quantity: 10,
    mrp: 390,
    discountPercent: 30,
  },
  {
    codeOrIsbn: '2550',
    title: 'eSchoolify Mathematics 5',
    series: 'eSchoolify',
    targetClass: 'Class 5',
    quantity: 150,
    mrp: 780,
    discountPercent: 40,
  },
];

const processed = matchExtractedItemsWithCatalog(rawExtractedItems, mockProducts);

assert.strictEqual(processed.length, 3, 'Should process all 3 items');

// Item 1: In Catalog (Matched by Code 2847)
assert.strictEqual(processed[0].matchedProductId, 'prod_1', 'Item 1 should match prod_1');
assert.strictEqual(processed[0].isNewProduct, false, 'Item 1 is existing product');
assert.strictEqual(processed[0].unitCost, 468, 'Unit cost should be 780 * 0.6 = 468');
assert.strictEqual(processed[0].totalCost, 23400, 'Total cost should be 50 * 468 = 23400');

// Item 2: In Catalog (Matched by ISBN)
assert.strictEqual(processed[1].matchedProductId, 'prod_2', 'Item 2 should match prod_2');
assert.strictEqual(processed[1].isNewProduct, false, 'Item 2 is existing product');
assert.strictEqual(processed[1].unitCost, 273, 'Unit cost should be 390 * 0.7 = 273');
assert.strictEqual(processed[1].totalCost, 2730, 'Total cost should be 10 * 273 = 2730');

// Item 3: Not in catalog (New Product)
assert.strictEqual(processed[2].matchedProductId, undefined, 'Item 3 is not in catalog');
assert.strictEqual(processed[2].isNewProduct, true, 'Item 3 should be flagged as new product');
assert.strictEqual(processed[2].unitCost, 468, 'Unit cost should be 780 * 0.6 = 468');
assert.strictEqual(processed[2].totalCost, 70200, 'Total cost should be 150 * 468 = 70200');
assert.strictEqual(processed[2].series, 'eSchoolify', 'Series should be preserved');
assert.strictEqual(processed[2].targetClass, 'Class 5', 'Target class should be preserved');

console.log('✅ Test 2 Passed: Line items accurately matched and costs correctly computed.');

console.log('\n🎉 ALL AI INVOICE SCANNER VERIFICATION TESTS PASSED SUCCESSFULLY!');
