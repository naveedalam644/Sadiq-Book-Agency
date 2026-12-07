import assert from 'node:assert/strict';
import {
  addOrIncrementPurchaseItem,
  updatePurchaseItemField,
  calculatePurchaseUnitCost,
  calculatePurchaseInvoiceTotals,
  roundPurchaseUnitCost,
  roundPurchaseLineTotal,
  type PurchaseItemRow,
} from '../src/utils/purchaseFormHelpers.ts';
import type { ProductDocument } from '../src/types/database.ts';

console.log('=== PURCHASE INVOICE ROUNDING & PRECISION VERIFICATION ===\n');

const makeProduct = (id: string, title: string, mrp: number, discount: number): ProductDocument =>
  ({
    id,
    title,
    sku: `SKU-${id}`,
    classification: 'book',
    retailPrice: mrp,
    costPrice: Math.round(mrp * (1 - discount / 100) * 100) / 100, // Even if catalog costPrice was rounded to 2 decimals
    publisherDiscountPercent: discount,
    currentStock: 0,
    lowStockThreshold: 5,
    isActive: true,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
  }) as ProductDocument;

// 1. Exact supplier invoice scenario from production report
const p1 = makeProduct('p1', 'Book MRP 70', 70, 42.5);
const p2 = makeProduct('p2', 'Book MRP 35', 35, 42.5);
const p3 = makeProduct('p3', 'Book MRP 135', 135, 42.5);

let items: PurchaseItemRow[] = [];
items = addOrIncrementPurchaseItem(items, p1, 100).updatedItems;
items = addOrIncrementPurchaseItem(items, p2, 100).updatedItems;
items = addOrIncrementPurchaseItem(items, p3, 200).updatedItems;

assert.equal(items[0].unitCost, 40.25, 'MRP 70 @ 42.5% unitCost must be 40.25');
assert.equal(items[0].totalCost, 4025.00, 'Line 1 total must be 4,025.00');

assert.equal(items[1].unitCost, 20.125, 'MRP 35 @ 42.5% unitCost must preserve 20.125 internally');
assert.equal(items[1].totalCost, 2012.50, 'Line 2 total must be 2,012.50 (not 2,013.00)');

assert.equal(items[2].unitCost, 77.625, 'MRP 135 @ 42.5% unitCost must preserve 77.625 internally');
assert.equal(items[2].totalCost, 15525.00, 'Line 3 total must be 15,525.00 (not 15,526.00)');

const totals = calculatePurchaseInvoiceTotals(items, 0, 0);
assert.equal(totals.subtotal, 21562.50, 'Subtotal must be exactly PKR 21,562.50');
assert.equal(totals.grandTotal, 21562.50, 'Grand Total must be exactly PKR 21,562.50');
assert.equal(totals.remainingBalance, 21562.50);
console.log('[PASS] 1: Supplier invoice lines (4,025.00 + 2,012.50 + 15,525.00) = PKR 21,562.50.');

// 2. Updating fields interactively (adding qty 1 first, then changing qty/mrp/discount)
let row = addOrIncrementPurchaseItem([], p2, 1).updatedItems[0];
assert.equal(row.unitCost, 20.125);
assert.equal(row.totalCost, 20.13); // 1 * 20.125 rounded to 20.13 for single unit line
row = updatePurchaseItemField(row, 'quantity', 100);
assert.equal(row.totalCost, 2012.50, 'Changing quantity from 1 to 100 must yield 2012.50 using 20.125');

row = updatePurchaseItemField(row, 'mrp', 135);
row = updatePurchaseItemField(row, 'quantity', 200);
assert.equal(row.unitCost, 77.625);
assert.equal(row.totalCost, 15525.00);

row = updatePurchaseItemField(row, 'publisherDiscountPercent', 42.5);
assert.equal(row.totalCost, 15525.00);
console.log('[PASS] 2: Interactive field updates preserve internal unit cost precision.');

// 3. Fractional unit costs & editing totalCost directly
let fracRow = updatePurchaseItemField(row, 'quantity', 3);
fracRow = updatePurchaseItemField(fracRow, 'totalCost', 100);
assert.equal(fracRow.unitCost, 33.333333);
fracRow = updatePurchaseItemField(fracRow, 'quantity', 3);
assert.equal(fracRow.totalCost, 100.00);

let exactSplit = updatePurchaseItemField(row, 'quantity', 100);
exactSplit = updatePurchaseItemField(exactSplit, 'totalCost', 2012.50);
assert.equal(exactSplit.unitCost, 20.125);
console.log('[PASS] 3: Editing totalCost back-calculates high-precision unitCost.');

// 4. Zero discount & 100% discount validation
assert.equal(calculatePurchaseUnitCost(135, 0), 135);
const zeroDiscRow = updatePurchaseItemField(row, 'publisherDiscountPercent', 0);
assert.equal(zeroDiscRow.unitCost, 135);
assert.equal(zeroDiscRow.totalCost, 27000);

assert.equal(calculatePurchaseUnitCost(135, 100), 0);
const fullDiscRow = updatePurchaseItemField(row, 'publisherDiscountPercent', 100);
assert.equal(fullDiscRow.unitCost, 0);
assert.equal(fullDiscRow.totalCost, 0);

const overDiscRow = updatePurchaseItemField(row, 'publisherDiscountPercent', 150);
assert.equal(overDiscRow.unitCost, 0, 'Discount > 100% must clamp to 100% (0 cost)');
console.log('[PASS] 4: Zero discount and 100% discount clamping verified.');

// 5. Additional trade discount & floating-point accumulation check
const withTradeDiscount = calculatePurchaseInvoiceTotals(items, 562.50, 10000);
assert.equal(withTradeDiscount.subtotal, 21562.50);
assert.equal(withTradeDiscount.grandTotal, 21000.00);
assert.equal(withTradeDiscount.remainingBalance, 11000.00);

// 6. FIFO cost snapshot simulation (batch depletion at preserved unitCost)
const batchUnitCost = roundPurchaseUnitCost(items[1].unitCost as number); // 20.125
const fifoCogsFor100 = roundPurchaseLineTotal(100 * batchUnitCost);
const fifoCogsFor200 = roundPurchaseLineTotal(200 * roundPurchaseUnitCost(items[2].unitCost as number));
const fifoCogsFor100Line1 = roundPurchaseLineTotal(100 * roundPurchaseUnitCost(items[0].unitCost as number));
assert.equal(
  roundPurchaseLineTotal(fifoCogsFor100Line1 + fifoCogsFor100 + fifoCogsFor200),
  21562.50,
  'FIFO depletion sum across all batches must equal exact invoice total PKR 21,562.50'
);
console.log('[PASS] 5 & 6: Trade discount and FIFO batch cost precision verified.');

console.log('\n=== ALL PURCHASE ROUNDING & CALCULATION CHECKS PASSED ===');
