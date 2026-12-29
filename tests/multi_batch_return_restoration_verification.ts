import assert from 'node:assert/strict';
import { planBatchRestoration, roundReturnUnitCost } from '../src/utils/batchReturnHelpers.ts';
import type { SaleItemBatchDepletion, StockBatchDocument } from '../src/types/database.ts';

const makeBatch = (
  id: string,
  productId: string,
  qtyPurchased: number,
  remainingQty: number,
  unitCost: number,
  batchType: 'purchase' | 'opening' | 'return' = 'purchase'
): StockBatchDocument => ({
  id,
  productId,
  productTitle: `Product ${productId}`,
  purchaseId: batchType === 'opening' ? 'OPENING_STOCK' : `PUR_${id}`,
  purchaseInvoiceNo: batchType === 'opening' ? 'OPENING_STOCK' : `PINV_${id}`,
  purchaseDate: '2026-11-20',
  quantityPurchased: qtyPurchased,
  remainingQuantity: remainingQty,
  mrp: unitCost * 1.5,
  publisherDiscountPercent: 20,
  unitCost,
  totalCost: qtyPurchased * unitCost,
  batchType,
  createdAt: '2026-11-20T10:00:00.000Z',
  updatedAt: '2026-11-20T10:00:00.000Z',
});

console.log('Running Multi-Batch Return Restoration Verification Suite...');

// 1. Standard single-batch return within available headroom
{
  const b1 = makeBatch('BATCH_P1', 'PROD_1', 100, 40, 50);
  const map = new Map<string, StockBatchDocument>([[b1.id, b1]]);
  const deps: SaleItemBatchDepletion[] = [{ batchId: b1.id, quantity: 60, unitCost: 50 }];
  const plan = planBatchRestoration({
    productId: 'PROD_1',
    returnQty: 25,
    originalDepletions: deps,
    fallbackCost: 50,
    batchSnapshotMap: map,
    options: { maxInvoiceEligibleQty: 60, returnNo: 'RET-261229-001' },
  });

  assert.equal(plan.totalRestoredQty, 25);
  assert.equal(plan.totalRestoredValue, 1250);
  assert.equal(plan.batchIncrements.length, 1);
  assert.equal(plan.batchIncrements[0].newRemaining, 65);
  assert.equal(plan.linkedReturnLayers.length, 0);
  assert.equal(plan.usedFallbackReturnLayer, false);
  console.log('PASS [1] Single-batch return within headroom');
}

// 2. Multi-batch full return where batch headroom equals depleted qty (LIFO restoration)
{
  const b1 = makeBatch('BATCH_A', 'PROD_2', 50, 0, 40);
  const b2 = makeBatch('BATCH_B', 'PROD_2', 80, 20, 45);
  const map = new Map<string, StockBatchDocument>([
    [b1.id, b1],
    [b2.id, b2],
  ]);
  const deps: SaleItemBatchDepletion[] = [
    { batchId: b1.id, quantity: 50, unitCost: 40 },
    { batchId: b2.id, quantity: 60, unitCost: 45 },
  ];
  const plan = planBatchRestoration({
    productId: 'PROD_2',
    returnQty: 110,
    originalDepletions: deps,
    fallbackCost: 42,
    batchSnapshotMap: map,
    options: { maxInvoiceEligibleQty: 110, returnNo: 'RET-261229-002' },
  });

  assert.equal(plan.totalRestoredQty, 110);
  assert.equal(plan.totalRestoredValue, 50 * 40 + 60 * 45); // 4700
  assert.equal(plan.linkedReturnLayers.length, 0);
  assert.equal(plan.batchIncrements.length, 2);
  console.log('PASS [2] Multi-batch full LIFO restoration without overflow');
}

// 3. LIVE BUG REGRESSION (INV-254 / FSoT4Et1DA966bjkFT5g):
// 350 sold, original depleted opening batch capped at 20 headroom, 330 unallocated -> linked Return Layer at historical cost!
{
  const pid = 'FSoT4Et1DA966bjkFT5g';
  const clampedOpen = makeBatch(`BATCH_OPEN_${pid}`, pid, 20, 0, 18.5, 'opening');
  const map = new Map<string, StockBatchDocument>([[clampedOpen.id, clampedOpen]]);
  const deps: SaleItemBatchDepletion[] = [
    { batchId: clampedOpen.id, quantity: 20, unitCost: 18.5 },
    { batchId: clampedOpen.id, quantity: 330, unitCost: 18.5 },
  ];
  const plan = planBatchRestoration({
    productId: pid,
    returnQty: 350,
    originalDepletions: deps,
    fallbackCost: 18.5,
    batchSnapshotMap: map,
    options: {
      previouslyReturnedQty: 0,
      maxInvoiceEligibleQty: 350,
      verifiedItemCostPrice: 18.5,
      originalSaleId: 'INV-254',
      originalInvoiceNo: 'INV-254',
      originalSaleDate: '2026-12-20',
      returnNo: 'RET-261229-INV254',
    },
  });

  assert.equal(plan.totalRestoredQty, 350);
  assert.equal(plan.batchIncrements.length, 1);
  assert.equal(plan.batchIncrements[0].addQty, 20, 'Only 20 safe units added to original batch');
  assert.equal(plan.batchIncrements[0].newRemaining, 20, 'Original batch never exceeds quantityPurchased=20');
  assert.equal(plan.linkedReturnLayers.length, 1);
  assert.equal(plan.linkedReturnLayers[0].batchId, `BATCH_RET_RET-261229-INV254_${pid}`);
  assert.equal(plan.linkedReturnLayers[0].quantity, 330);
  assert.equal(plan.linkedReturnLayers[0].unitCost, 18.5);
  assert.equal(plan.linkedReturnLayers[0].totalCost, 6105);
  assert.equal(plan.totalRestoredValue, 6475);
  assert.equal(plan.usedFallbackReturnLayer, true);
  console.log('PASS [3] Live bug scenario (350 sold vs 20 headroom + 330 linked return layer @ PKR 18.50)');
}

// 4. Multi-tier unallocated costs preserve exact per-slice FIFO unit costs
{
  const b1 = makeBatch('BATCH_T1', 'PROD_4', 100, 100, 20); // 0 headroom left (e.g. purchase edited)
  const b2 = makeBatch('BATCH_T2', 'PROD_4', 80, 60, 25); // 20 headroom left
  const map = new Map<string, StockBatchDocument>([
    [b1.id, b1],
    [b2.id, b2],
  ]);
  const deps: SaleItemBatchDepletion[] = [
    { batchId: b1.id, quantity: 100, unitCost: 20 },
    { batchId: b2.id, quantity: 100, unitCost: 25 },
  ];
  const plan = planBatchRestoration({
    productId: 'PROD_4',
    returnQty: 200,
    originalDepletions: deps,
    fallbackCost: 22.5,
    batchSnapshotMap: map,
    options: {
      maxInvoiceEligibleQty: 200,
      verifiedItemCostPrice: 22.5,
      returnNo: 'RET-261229-004',
    },
  });

  // 20 into BATCH_T2 (@25 = 500), 80 unallocated (@25 = 2000), 100 unallocated (@20 = 2000) -> total 4500
  assert.equal(plan.totalRestoredQty, 200);
  assert.equal(plan.totalRestoredValue, 4500);
  assert.equal(plan.batchIncrements.length, 1);
  assert.equal(plan.batchIncrements[0].addQty, 20);
  assert.equal(plan.linkedReturnLayers.length, 2);
  console.log('PASS [4] Multi-tier unallocated historical costs preserved separately');
}

// 5. Deleted / missing batch document in Firestore does not fail return restoration
{
  const map = new Map<string, StockBatchDocument>(); // deleted batch not in snapshot map
  const deps: SaleItemBatchDepletion[] = [{ batchId: 'BATCH_DELETED', quantity: 40, unitCost: 112.5 }];
  const plan = planBatchRestoration({
    productId: 'PROD_5',
    returnQty: 40,
    originalDepletions: deps,
    fallbackCost: 112.5,
    batchSnapshotMap: map,
    options: { maxInvoiceEligibleQty: 40, returnNo: 'RET-261229-005' },
  });

  assert.equal(plan.totalRestoredQty, 40);
  assert.equal(plan.batchIncrements.length, 0);
  assert.equal(plan.linkedReturnLayers.length, 1);
  assert.equal(plan.linkedReturnLayers[0].quantity, 40);
  assert.equal(plan.linkedReturnLayers[0].unitCost, 112.5);
  assert.equal(plan.totalRestoredValue, 4500);
  console.log('PASS [5] Missing/deleted original batch handled safely via Return Cost Layer');
}

// 6. Incomplete originalDepletions reconciled using verified SaleItem costPrice
{
  const b1 = makeBatch('BATCH_INC', 'PROD_6', 20, 0, 19.25);
  const map = new Map<string, StockBatchDocument>([[b1.id, b1]]);
  const deps: SaleItemBatchDepletion[] = [{ batchId: b1.id, quantity: 20, unitCost: 19.25 }];
  const plan = planBatchRestoration({
    productId: 'PROD_6',
    returnQty: 350,
    originalDepletions: deps,
    fallbackCost: 19.25,
    batchSnapshotMap: map,
    options: {
      maxInvoiceEligibleQty: 350,
      verifiedItemCostPrice: 19.25,
      returnNo: 'RET-261229-006',
    },
  });

  assert.equal(plan.totalRestoredQty, 350);
  assert.equal(plan.batchIncrements[0].addQty, 20);
  assert.equal(plan.linkedReturnLayers[0].quantity, 330);
  assert.equal(plan.totalRestoredValue, roundReturnUnitCost(350 * 19.25));
  console.log('PASS [6] Incomplete batch depletions reconciled with verified SaleItem.costPrice');
}

// 7. Verified historical cost guard rejects unallocated layers when cost is missing/unknown
{
  const b1 = makeBatch('BATCH_NOCOST_1', 'PROD_7', 10, 0, 0);
  const map = new Map<string, StockBatchDocument>([[b1.id, b1]]);
  const deps: SaleItemBatchDepletion[] = [
    { batchId: b1.id, quantity: 10, unitCost: 0 },
    { batchId: 'BATCH_MISSING_NOCOST', quantity: 50, unitCost: 0 },
  ];

  assert.throws(
    () =>
      planBatchRestoration({
        productId: 'PROD_7',
        returnQty: 60,
        originalDepletions: deps,
        fallbackCost: Number.NaN,
        batchSnapshotMap: map,
        options: { maxInvoiceEligibleQty: 60, verifiedItemCostPrice: undefined },
      }),
    /verified original historical unit cost/i
  );
  console.log('PASS [7] Refuses unallocated layer creation without verified historical cost');
}

// 8. Over-return protection blocks returning beyond invoice eligible qty
{
  const b1 = makeBatch('BATCH_OV', 'PROD_8', 50, 0, 30);
  const map = new Map<string, StockBatchDocument>([[b1.id, b1]]);
  const deps: SaleItemBatchDepletion[] = [{ batchId: b1.id, quantity: 50, unitCost: 30 }];

  assert.throws(
    () =>
      planBatchRestoration({
        productId: 'PROD_8',
        returnQty: 35,
        originalDepletions: deps,
        fallbackCost: 30,
        batchSnapshotMap: map,
        options: { previouslyReturnedQty: 20, maxInvoiceEligibleQty: 30 },
      }),
    /Remaining eligible invoice quantity is 30/i
  );
  console.log('PASS [8] Over-return guard rejects returning more than remaining eligible quantity');
}

// 9. Multi-stage partial returns preserve LIFO order across Stage 1 and Stage 2
{
  const b1 = makeBatch('BATCH_ST1', 'PROD_9', 100, 0, 18);
  const b2 = makeBatch('BATCH_ST2', 'PROD_9', 250, 0, 22);
  const map = new Map<string, StockBatchDocument>([
    [b1.id, b1],
    [b2.id, b2],
  ]);
  const deps: SaleItemBatchDepletion[] = [
    { batchId: b1.id, quantity: 100, unitCost: 18 },
    { batchId: b2.id, quantity: 250, unitCost: 22 },
  ];

  // Stage 1: return 150 -> takes 150 from BATCH_ST2 @ 22
  const stage1 = planBatchRestoration({
    productId: 'PROD_9',
    returnQty: 150,
    originalDepletions: deps,
    fallbackCost: 20,
    batchSnapshotMap: map,
    options: { previouslyReturnedQty: 0, maxInvoiceEligibleQty: 350, returnNo: 'RET-S1' },
  });
  assert.equal(stage1.totalRestoredValue, 150 * 22);
  assert.equal(stage1.batchIncrements[0].batchId, b2.id);
  // Apply stage 1 mutation to map
  b2.remainingQuantity = stage1.batchIncrements[0].newRemaining;

  // Stage 2: return remaining 200 -> skips already returned 150 of BATCH_ST2, restores 100 @ 22 + 100 @ 18
  const stage2 = planBatchRestoration({
    productId: 'PROD_9',
    returnQty: 200,
    originalDepletions: deps,
    fallbackCost: 20,
    batchSnapshotMap: map,
    options: { previouslyReturnedQty: 150, maxInvoiceEligibleQty: 200, returnNo: 'RET-S2' },
  });
  assert.equal(stage2.totalRestoredValue, 100 * 22 + 100 * 18);
  assert.equal(b2.remainingQuantity + stage2.batchIncrements.find((i) => i.batchId === b2.id)!.addQty, 250);
  assert.equal(stage1.totalRestoredValue + stage2.totalRestoredValue, 100 * 18 + 250 * 22);
  console.log('PASS [9] Multi-stage partial returns sum cleanly to exact LIFO FIFO cost');
}

// 10. Legacy sale without batch depletion array uses opening stock layer with verified cost
{
  const plan = planBatchRestoration({
    productId: 'PROD_LEG',
    returnQty: 12,
    originalDepletions: undefined,
    fallbackCost: 24.5,
    batchSnapshotMap: new Map(),
    options: { maxInvoiceEligibleQty: 12, returnNo: 'RET-LEG' },
  });

  assert.equal(plan.totalRestoredQty, 12);
  assert.equal(plan.totalRestoredValue, 294);
  assert.equal(plan.linkedReturnLayers.length, 1);
  assert.equal(plan.linkedReturnLayers[0].batchId, 'LEGACY_OPEN_PROD_LEG');
  console.log('PASS [10] Legacy sale without batchesDepleted restores via LEGACY_OPEN layer');
}

console.log('ALL 10 MULTI-BATCH RETURN RESTORATION CHECKS PASSED!');
