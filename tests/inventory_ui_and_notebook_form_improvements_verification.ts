import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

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

const formSrc = fs
  .readFileSync(
    path.join(process.cwd(), 'src', 'components', 'inventory', 'ProductFormModal.tsx'),
    'utf8'
  )
  .replace(/\r\n/g, '\n');
const invSrc = fs
  .readFileSync(
    path.join(process.cwd(), 'src', 'pages', 'Inventory.tsx'),
    'utf8'
  )
  .replace(/\r\n/g, '\n');

console.log('\n================================================================');
console.log('📋 INVENTORY FORM, INTERFACE & COLUMNS VERIFICATION');
console.log('================================================================\n');

test('1. Notebook & Register Form Removes Category, Size, Grammage, Brand, & Ruling', () => {
  // Classification options preserved
  for (const val of ["'book'", "'notebook'", "'register'", "'stationery'", "'general'"]) {
    assert.ok(formSrc.includes(val), `Classification option ${val} must remain`);
  }

  // Category hidden for Notebook/Register only
  assert.ok(formSrc.includes('{!isNotebookOrRegister && (\n            <Select\n              label="Category"'));
  assert.ok(formSrc.includes('resolvedCategoryId'));

  // Specifications keeps ONLY Sheets Count (Size & Grammage removed)
  assert.ok(formSrc.includes('label="Sheets Count"'));
  assert.ok(!formSrc.includes('label="Size"'));
  assert.ok(!formSrc.includes('label="Grammage (GSM)"'));

  // Brand / Manufacturer and Ruling / Pattern hidden for Notebook/Register (kept for others)
  assert.ok(formSrc.includes('{!isNotebookOrRegister && (\n          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">'));
  assert.ok(!formSrc.includes('Ruling / Pattern (Optional)'));
});

test('2. ProductFormModal Preserves SKU, Barcode, QR Code, Pricing & Stock Fields', () => {
  assert.ok(formSrc.includes('handleAutoSku'));
  assert.ok(formSrc.includes('generateSuggestedSku'));
  assert.ok(formSrc.includes('checkProductDuplicate'));
  assert.ok(formSrc.includes('Barcode / ISBN') || formSrc.includes('setBarcode'));
  assert.ok(formSrc.includes('setQrCode'));
  assert.ok(formSrc.includes('Purchase Price (Cost) (PKR) *'));
  assert.ok(formSrc.includes('setCurrentStock'));
  assert.ok(formSrc.includes('setLowStockThreshold'));
  assert.ok(formSrc.includes('setUnit'));
  assert.ok(formSrc.includes('setShelfLocation'));
});

test('3. Inventory Interface Removes Adjust Stock, Price List, All Categories, & Landing Section', () => {
  assert.ok(!invSrc.includes('Adjust Stock'));
  assert.ok(!invSrc.includes('StockAdjustmentModal'));
  assert.ok(!invSrc.includes('title="Stock Adjustment"'));

  assert.ok(!invSrc.includes('Price List'));
  assert.ok(!invSrc.includes('PriceListTable'));

  assert.ok(!invSrc.includes('All Categories'));

  assert.ok(!invSrc.includes('Select Publisher, Series & Class to View Books'));
  assert.ok(!invSrc.includes('View Full Catalog'));
  assert.ok(!invSrc.includes('Or Click a Publisher to Begin:'));

  // Search, Table, and Modals remain intact
  assert.ok(invSrc.includes('handleProductSearch'));
  assert.ok(invSrc.includes('<ProductFormModal'));
  assert.ok(invSrc.includes('<ProductDetailModal'));
  assert.ok(invSrc.includes('<ProductHistoryModal'));
  assert.ok(invSrc.includes('<PublisherSeriesManagerModal'));
});

test('4. Inventory Table Hides Series & Publisher, Type & Category, and Status Columns Only', () => {
  const colSectionStart = invSrc.indexOf('const productColumns:');
  const colSectionEnd = invSrc.indexOf('// Movement Table Columns');
  assert.ok(colSectionStart > 0 && colSectionEnd > colSectionStart);
  const productColsCode = invSrc.slice(colSectionStart, colSectionEnd);

  // Removed 3 headers
  assert.ok(!productColsCode.includes("header: 'Series & Publisher'"));
  assert.ok(!productColsCode.includes("header: 'Type & Category'"));
  assert.ok(!productColsCode.includes("header: 'Status'"));

  // Kept 6 headers
  for (const h of [
    "header: 'Product / Item Title (PG → 10th)'",
    "header: 'SKU / Barcode'",
    "header: 'Original MRP'",
    "header: 'Actual Cost'",
    "header: 'Stock on Hand'",
    "header: 'Actions'",
  ]) {
    assert.ok(productColsCode.includes(h), `Visible column ${h} must remain`);
  }
});

console.log(`\n🎉 ALL INVENTORY & NOTEBOOK FORM VERIFICATION TESTS PASSED (${passed}/4)!\n`);
