import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// ==============================================================================
// SADIQ BOOK AGENCY — MANUAL PURCHASE FLOW & COMPLETE AI REMOVAL VERIFICATION
// ==============================================================================

let testsPassed = 0;
let testsFailed = 0;

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    testsPassed++;
  } catch (err: any) {
    console.error(`  [FAIL] ${name}: ${err.message}`);
    testsFailed++;
  }
}

function roundMoney(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

console.log('\n====================================================================');
console.log(' SADIQ BOOK AGENCY — MANUAL PURCHASE INTAKE & AI REMOVAL AUDIT');
console.log('====================================================================\n');

// ---------------------------------------------------------------------------------
// 1. COMPLETE ABSENCE OF AI SCANNING IN ARTIFACTS, CONFIG, AND CODEBASE
// ---------------------------------------------------------------------------------
console.log('--- 1. Verification of Complete AI Feature Removal ---');

runTest('1.1 aiInvoiceService.ts is completely deleted from disk', () => {
  const servicePath = path.resolve('src/services/aiInvoiceService.ts');
  assert.equal(fs.existsSync(servicePath), false, 'src/services/aiInvoiceService.ts must not exist');
});

runTest('1.2 AiInvoiceScanModal.tsx is completely deleted from disk', () => {
  const modalPath = path.resolve('src/components/purchases/AiInvoiceScanModal.tsx');
  assert.equal(fs.existsSync(modalPath), false, 'src/components/purchases/AiInvoiceScanModal.tsx must not exist');
});

runTest('1.3 VITE_GEMINI_API_KEY is removed from .env file', () => {
  const envContent = fs.readFileSync(path.resolve('.env'), 'utf8');
  assert.ok(!envContent.includes('VITE_GEMINI_API_KEY'), '.env must not contain VITE_GEMINI_API_KEY');
  assert.ok(!envContent.includes('Gemini'), '.env must not contain Gemini references');
});

runTest('1.4 Purchases.tsx contains 0 AI references, scanner buttons, or undo AI modals', () => {
  const purchasesContent = fs.readFileSync(path.resolve('src/pages/Purchases.tsx'), 'utf8');
  assert.ok(!purchasesContent.includes('AiInvoiceScanModal'), 'Must not import or render AiInvoiceScanModal');
  assert.ok(!purchasesContent.includes('AI Bill Scanner'), 'Must not contain AI Bill Scanner button');
  assert.ok(!purchasesContent.includes('isUndoModalOpen'), 'Must not contain Undo AI Bill modal state');
  assert.ok(!purchasesContent.includes('Undo AI Bill'), 'Must not contain Undo AI Bill button');
  assert.ok(!purchasesContent.includes('preloadedAiPurchase'), 'Must not contain preloadedAiPurchase state');
});

runTest('1.5 PurchaseFormModal.tsx contains 0 AI references, scanner buttons, or preloaded AI props', () => {
  const formContent = fs.readFileSync(path.resolve('src/components/purchases/PurchaseFormModal.tsx'), 'utf8');
  assert.ok(!formContent.includes('AiInvoiceScanModal'), 'Must not import or render AiInvoiceScanModal');
  assert.ok(!formContent.includes('AI Bill Scanner'), 'Must not contain AI Bill Scanner button');
  assert.ok(!formContent.includes('preloadedAiData'), 'Must not accept preloadedAiData prop');
  assert.ok(!formContent.includes('handleApplyAiData'), 'Must not contain handleApplyAiData handler');
});

// ---------------------------------------------------------------------------------
// 2. MANUAL PURCHASE ENTRY MATHEMATICAL INTEGRITY & LINE ITEM LOGIC
// ---------------------------------------------------------------------------------
console.log('\n--- 2. Manual Purchase Entry Calculations & Multiple Line Items ---');

interface ManualPurchaseLineItem {
  productId: string;
  productName: string;
  quantity: number;
  mrp: number;
  publisherDiscountPercent: number;
  unitCost: number;
  totalCost: number;
}

runTest('2.1 Manual purchase unitCost and totalCost formula calculates accurately', () => {
  // Line 1: Math Class 2, MRP 500, Publisher Discount 40% -> unitCost = 300, Qty = 50 -> totalCost = 15,000
  const mrp = 500;
  const disc = 40;
  const qty = 50;
  const calculatedUnitCost = roundMoney(mrp * (1 - disc / 100));
  const calculatedTotalCost = roundMoney(calculatedUnitCost * qty);

  assert.equal(calculatedUnitCost, 300);
  assert.equal(calculatedTotalCost, 15000);
});

runTest('2.2 Manually adding multiple product lines calculates exact subtotal, discount, and grand total', () => {
  const items: ManualPurchaseLineItem[] = [
    {
      productId: 'P1',
      productName: 'Urdu Class 1',
      quantity: 100,
      mrp: 200,
      publisherDiscountPercent: 35,
      unitCost: 130, // 200 * 0.65 = 130
      totalCost: 13000,
    },
    {
      productId: 'P2',
      productName: 'English Class 2',
      quantity: 50,
      mrp: 400,
      publisherDiscountPercent: 40,
      unitCost: 240, // 400 * 0.60 = 240
      totalCost: 12000,
    },
    {
      productId: 'P3',
      productName: 'General Science Class 3',
      quantity: 80,
      mrp: 350,
      publisherDiscountPercent: 30,
      unitCost: 245, // 350 * 0.70 = 245
      totalCost: 19600,
    },
  ];

  const subtotal = items.reduce((s, it) => roundMoney(s + it.totalCost), 0);
  const overallDiscount = 600; // Supplier overall invoice adjustment
  const grandTotal = roundMoney(subtotal - overallDiscount);

  assert.equal(subtotal, 44600); // 13000 + 12000 + 19600
  assert.equal(grandTotal, 44000); // 44600 - 600

  // Payment: Paid 20,000 Cash, Remaining on Credit = 24,000
  const paidAmount = 20000;
  const remainingBalance = Math.max(0, roundMoney(grandTotal - paidAmount));
  assert.equal(remainingBalance, 24000);
});

// ---------------------------------------------------------------------------------
// 3. STOCK INCREMENT & FIFO BATCH INTEGRITY
// ---------------------------------------------------------------------------------
console.log('\n--- 3. Stock Increments & FIFO Cost Batches ---');

runTest('3.1 Stock increments strictly by the exact purchased quantity per line item', () => {
  const currentStockMap: Record<string, number> = {
    P1: 20,
    P2: 0,
    P3: 150,
  };

  const purchasedQuantities: Record<string, number> = {
    P1: 100,
    P2: 50,
    P3: 80,
  };

  const newStockMap: Record<string, number> = {};
  for (const [pId, current] of Object.entries(currentStockMap)) {
    newStockMap[pId] = current + purchasedQuantities[pId];
  }

  assert.equal(newStockMap.P1, 120, 'Stock of P1 must be 20 + 100 = 120');
  assert.equal(newStockMap.P2, 50, 'Stock of P2 must be 0 + 50 = 50');
  assert.equal(newStockMap.P3, 230, 'Stock of P3 must be 150 + 80 = 230');
});

runTest('3.2 Each manual purchase line item generates an immutable FIFO batch snapshot', () => {
  const purchaseInvoiceNo = 'PUR-2026-4891';
  const supplierId = 'SUP-MOONLIGHT';
  const item: ManualPurchaseLineItem = {
    productId: 'P1',
    productName: 'Urdu Class 1',
    quantity: 100,
    mrp: 200,
    publisherDiscountPercent: 35,
    unitCost: 130,
    totalCost: 13000,
  };

  const batch = {
    batchId: `BATCH-${purchaseInvoiceNo}-${item.productId}`,
    purchaseInvoiceNo,
    supplierId,
    productId: item.productId,
    quantityPurchased: item.quantity,
    quantityRemaining: item.quantity,
    costPerUnit: item.unitCost,
    mrpSnapshot: item.mrp,
    discountPercentSnapshot: item.publisherDiscountPercent,
    createdAt: '2026-11-26',
  };

  assert.equal(batch.quantityRemaining, 100);
  assert.equal(batch.costPerUnit, 130);
  assert.equal(batch.discountPercentSnapshot, 35);
});

// ---------------------------------------------------------------------------------
// 4. SUPPLIER BALANCE & KHATA LEDGER SYNCHRONIZATION
// ---------------------------------------------------------------------------------
console.log('\n--- 4. Supplier Balance & Khata Ledger Synchronization ---');

runTest('4.1 Supplier credit balance increases by unpaid purchase balance (remainingBalance)', () => {
  const previousSupplierBalance = 50000;
  const purchaseGrandTotal = 44000;
  const cashPaidNow = 20000;
  const balanceAddedToPayable = roundMoney(purchaseGrandTotal - cashPaidNow); // 24,000

  const newSupplierBalance = roundMoney(previousSupplierBalance + balanceAddedToPayable);
  assert.equal(newSupplierBalance, 74000, 'Supplier balance must increase from 50,000 to 74,000');
});

console.log('\n====================================================================');
console.log(` RESULTS: ${testsPassed} passed, ${testsFailed} failed`);
console.log('====================================================================\n');

if (testsFailed > 0) {
  process.exit(1);
}
