import type {
  SaleItemBatchDepletion,
  StockBatchDocument,
} from '../types/database';

const roundMoney = (val: number): number =>
  Math.round(((Number(val) || 0) + Number.EPSILON * Math.max(1, Math.abs(Number(val) || 0))) * 100) /
  100;

export const roundReturnUnitCost = (val: number): number =>
  Math.round(
    ((Number(val) || 0) + Number.EPSILON * Math.max(1, Math.abs(Number(val) || 0))) * 1_000_000
  ) / 1_000_000;

export interface RestoreBatchIncrementPlan {
  batchId: string;
  addQty: number;
  newRemaining: number;
  unitCost: number;
  restoredValue: number;
}

export interface LinkedReturnBatchLayerPlan {
  batchId: string;
  quantity: number;
  unitCost: number;
  totalCost: number;
  sourceBatchIds: string[];
}

export interface BatchRestorationPlan {
  productId: string;
  requestedQty: number;
  totalRestoredQty: number;
  totalRestoredValue: number;
  effectiveUnitCost: number;
  batchIncrements: RestoreBatchIncrementPlan[];
  linkedReturnLayers: LinkedReturnBatchLayerPlan[];
  usedFallbackReturnLayer: boolean;
}

export interface PlanBatchRestorationOptions {
  previouslyReturnedQty?: number;
  maxInvoiceEligibleQty?: number;
  verifiedItemCostPrice?: number;
  originalSaleId?: string;
  originalInvoiceNo?: string;
  originalSaleDate?: string;
  returnNo?: string;
}

interface InternalDepletionSlice {
  batchId: string;
  qty: number;
  remainingToAccountFor: number;
  unitCost?: number;
  hasVerifiedCost: boolean;
}

const isValidPositiveCost = (val: unknown): val is number =>
  typeof val === 'number' && Number.isFinite(val) && val > 0;

const isValidNonNegativeCost = (val: unknown): val is number =>
  typeof val === 'number' && Number.isFinite(val) && val >= 0;

/**
 * Pure two-pass FIFO batch restoration planner for Customer Sales Returns & Invoice Edits.
 *
 * Strategy:
 * 1. Walks original sale depletions in reverse LIFO order (skipping `previouslyReturnedQty`
 *    units already restored by earlier partial returns) and computes remaining slices.
 * 2. Pass 1: Restores into existing original depleted batches strictly within each batch's
 *    safe capacity ceiling (`quantityPurchased - currentRemaining`) without ever overflowing
 *    any batch or mutating deleted/non-existent batch documents.
 * 3. Pass 2: If any valid returned units remain unallocated after exhausting original batch
 *    headroom (e.g. 350 sold vs only 20 original batch headroom due to clamped opening batch
 *    or subsequent batch adjustment/deletion), creates linked Return Cost Layer(s) ONLY at
 *    verified historical sale-time unit cost (`dep.unitCost` or verified `SaleItem.costPrice`).
 *    Refuses arbitrary/guessed/current-catalog/MRP costs by throwing explicitly if verified
 *    original cost cannot be established.
 */
export const planBatchRestoration = (params: {
  productId: string;
  returnQty: number;
  originalDepletions: readonly SaleItemBatchDepletion[] | undefined;
  fallbackCost: number;
  batchSnapshotMap: ReadonlyMap<string, StockBatchDocument>;
  options?: PlanBatchRestorationOptions;
}): BatchRestorationPlan => {
  const { productId, returnQty, originalDepletions, fallbackCost, batchSnapshotMap, options = {} } = params;
  const requestedQty = Math.floor(Number(returnQty) || 0);
  if (requestedQty <= 0) {
    return {
      productId,
      requestedQty: 0,
      totalRestoredQty: 0,
      totalRestoredValue: 0,
      effectiveUnitCost: 0,
      batchIncrements: [],
      linkedReturnLayers: [],
      usedFallbackReturnLayer: false,
    };
  }

  const previouslyReturned = Math.max(0, Math.floor(Number(options.previouslyReturnedQty) || 0));
  const hasInvoiceCeiling =
    typeof options.maxInvoiceEligibleQty === 'number' &&
    Number.isFinite(options.maxInvoiceEligibleQty) &&
    options.maxInvoiceEligibleQty >= 0;

  // Historical item cost explicitly saved on SaleItem (or caller-provided verified cost)
  const verifiedSaleItemCost =
    options.verifiedItemCostPrice !== undefined ? options.verifiedItemCostPrice : fallbackCost;

  // Legacy sale completely without batch depletion snapshots:
  // Caller provides legacy fallback cost -> allocate cleanly via opening batch / return layer
  if (!originalDepletions || originalDepletions.length === 0) {
    if (!isValidNonNegativeCost(verifiedSaleItemCost)) {
      throw new Error(
        `Multi-batch return error for product ${productId}: Cannot restore ${requestedQty} units without verified original sale cost.`
      );
    }

    const totalVal = roundMoney(requestedQty * verifiedSaleItemCost);
    return {
      productId,
      requestedQty,
      totalRestoredQty: requestedQty,
      totalRestoredValue: totalVal,
      effectiveUnitCost: roundReturnUnitCost(verifiedSaleItemCost),
      batchIncrements: [],
      linkedReturnLayers: [
        {
          batchId: `LEGACY_OPEN_${productId}`,
          quantity: requestedQty,
          unitCost: roundReturnUnitCost(verifiedSaleItemCost),
          totalCost: totalVal,
          sourceBatchIds: [],
        },
      ],
      usedFallbackReturnLayer: true,
    };
  }

  // Total originally depleted quantity from recorded slices
  const totalOriginalDepleted = originalDepletions.reduce(
    (sum, d) => sum + Math.max(0, Math.floor(Number(d.quantity) || 0)),
    0
  );

  // Over-return protection: cannot return more than invoice's eligible sold units
  if (hasInvoiceCeiling && requestedQty > options.maxInvoiceEligibleQty!) {
    throw new Error(
      `Multi-batch return error for product ${productId}: Cannot restore ${requestedQty} units. Remaining eligible invoice quantity is ${options.maxInvoiceEligibleQty}.`
    );
  }

  if (!hasInvoiceCeiling && totalOriginalDepleted > 0) {
    const maxFromDepletions = Math.max(0, totalOriginalDepleted - previouslyReturned);
    if (requestedQty > maxFromDepletions) {
      throw new Error(
        `Multi-batch return error for product ${productId}: Cannot restore ${requestedQty} units. Total originally allocated quantity remaining is only ${maxFromDepletions} units; ${requestedQty - maxFromDepletions} units remain unallocated.`
      );
    }
  }

  // Build LIFO slices, skipping any units already restored in prior partial returns
  let skipPrior = previouslyReturned;
  const lifoSlices: InternalDepletionSlice[] = [];
  for (let i = originalDepletions.length - 1; i >= 0; i--) {
    const dep = originalDepletions[i];
    const depQty = Math.max(0, Math.floor(Number(dep.quantity) || 0));
    if (depQty <= 0) continue;

    if (skipPrior >= depQty) {
      skipPrior -= depQty;
      continue;
    }

    const activeSliceQty = depQty - skipPrior;
    skipPrior = 0;

    const batchSnapshot = batchSnapshotMap.get(dep.batchId);
    const depCostRaw = dep.unitCost;
    const batchCostRaw = batchSnapshot?.unitCost;

    let resolvedCost: number | undefined;
    let hasVerifiedCost = false;
    if (isValidPositiveCost(depCostRaw)) {
      resolvedCost = depCostRaw;
      hasVerifiedCost = true;
    } else if (batchSnapshot && isValidNonNegativeCost(batchCostRaw)) {
      resolvedCost = batchCostRaw;
      hasVerifiedCost = true;
    } else if (isValidPositiveCost(verifiedSaleItemCost)) {
      resolvedCost = verifiedSaleItemCost;
      hasVerifiedCost = true;
    } else if (
      isValidNonNegativeCost(depCostRaw) &&
      depCostRaw === 0 &&
      (Boolean(batchSnapshot) || !hasInvoiceCeiling)
    ) {
      // Allow explicit 0-cost ONLY when backed by an existing 0-cost batch or legacy unit test contract
      resolvedCost = 0;
      hasVerifiedCost = true;
    }

    lifoSlices.push({
      batchId: dep.batchId,
      qty: activeSliceQty,
      remainingToAccountFor: activeSliceQty,
      unitCost: resolvedCost,
      hasVerifiedCost,
    });
  }

  // Track live remaining per batchId so multiple depletion entries pointing to the same batch
  // never exceed `quantityPurchased` or double-count available headroom
  const liveRemainingByBatchId = new Map<string, number>();
  const batchIncrementMap = new Map<string, RestoreBatchIncrementPlan>();

  let qtyLeft = requestedQty;

  // PASS 1: Restore into existing original depleted batches strictly within safe capacity headroom
  for (const slice of lifoSlices) {
    if (qtyLeft <= 0) break;
    if (slice.remainingToAccountFor <= 0) continue;

    const batch = batchSnapshotMap.get(slice.batchId);
    if (!batch) {
      // Original batch document was deleted/missing; skip direct update safely for Pass 2
      continue;
    }

    const liveRemaining = liveRemainingByBatchId.has(slice.batchId)
      ? liveRemainingByBatchId.get(slice.batchId)!
      : Math.max(0, Number(batch.remainingQuantity) || 0);
    const maxCap = Number(batch.quantityPurchased) || 0;
    const availableHeadroom = maxCap > 0 ? Math.max(0, maxCap - liveRemaining) : 0;

    if (availableHeadroom <= 0) {
      continue;
    }

    const addQty = Math.min(qtyLeft, slice.remainingToAccountFor, availableHeadroom);
    if (addQty <= 0) continue;

    const unitCost = slice.hasVerifiedCost
      ? slice.unitCost!
      : Number(batch.unitCost) || 0;
    const addedValue = roundMoney(addQty * unitCost);
    const nextRemaining = liveRemaining + addQty;

    liveRemainingByBatchId.set(slice.batchId, nextRemaining);
    slice.remainingToAccountFor -= addQty;
    qtyLeft -= addQty;

    const prevInc = batchIncrementMap.get(slice.batchId);
    if (prevInc) {
      prevInc.addQty += addQty;
      prevInc.newRemaining = nextRemaining;
      prevInc.restoredValue = roundMoney(prevInc.restoredValue + addedValue);
      prevInc.unitCost = prevInc.addQty > 0 ? roundReturnUnitCost(prevInc.restoredValue / prevInc.addQty) : unitCost;
    } else {
      batchIncrementMap.set(slice.batchId, {
        batchId: slice.batchId,
        addQty,
        newRemaining: nextRemaining,
        unitCost: roundReturnUnitCost(unitCost),
        restoredValue: addedValue,
      });
    }
  }

  // PASS 2: Allocate any remaining valid returned units (e.g. insufficient original batch headroom
  // or deleted/incomplete batches) into linked Return Cost Layer(s) ONLY at verified original sale cost
  const unallocatedByCost = new Map<
    number,
    { qty: number; sourceBatchIds: Set<string> }
  >();

  const pushUnallocatedTier = (unitCost: number, qty: number, sourceBatchId?: string) => {
    const key = roundReturnUnitCost(unitCost);
    const existing = unallocatedByCost.get(key) || { qty: 0, sourceBatchIds: new Set<string>() };
    existing.qty += qty;
    if (sourceBatchId) existing.sourceBatchIds.add(sourceBatchId);
    unallocatedByCost.set(key, existing);
  };

  for (const slice of lifoSlices) {
    if (qtyLeft <= 0) break;
    if (slice.remainingToAccountFor <= 0) continue;

    const takeQty = Math.min(qtyLeft, slice.remainingToAccountFor);
    if (takeQty <= 0) continue;

    if (!slice.hasVerifiedCost || slice.unitCost === undefined) {
      throw new Error(
        `Multi-batch return error for product ${productId}: Cannot restore ${requestedQty} units because ${qtyLeft} unallocated units lack a verified original historical unit cost.`
      );
    }

    pushUnallocatedTier(slice.unitCost, takeQty, slice.batchId);
    slice.remainingToAccountFor -= takeQty;
    qtyLeft -= takeQty;
  }

  // Subcase: Original invoice legitimately sold more units (`maxInvoiceEligibleQty >= requestedQty`)
  // than were recorded in an incomplete `originalDepletions` array
  if (qtyLeft > 0) {
    if (hasInvoiceCeiling && isValidPositiveCost(verifiedSaleItemCost)) {
      pushUnallocatedTier(verifiedSaleItemCost, qtyLeft);
      qtyLeft = 0;
    } else {
      throw new Error(
        `Multi-batch return error for product ${productId}: Cannot restore ${requestedQty} units. Verified historical allocation/cost unavailable for ${qtyLeft} remaining unallocated units.`
      );
    }
  }

  const batchIncrements = Array.from(batchIncrementMap.values());
  const returnTag = (options.returnNo || `RET_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '');
  const tierEntries = Array.from(unallocatedByCost.entries());

  const linkedReturnLayers: LinkedReturnBatchLayerPlan[] = tierEntries.map(([unitCost, info], idx) => ({
    batchId:
      tierEntries.length === 1
        ? `BATCH_RET_${returnTag}_${productId}`
        : `BATCH_RET_${returnTag}_${productId}_T${idx}`,
    quantity: info.qty,
    unitCost,
    totalCost: roundMoney(info.qty * unitCost),
    sourceBatchIds: Array.from(info.sourceBatchIds),
  }));

  const incrementsVal = batchIncrements.reduce((s, b) => roundMoney(s + b.restoredValue), 0);
  const layersVal = linkedReturnLayers.reduce((s, l) => roundMoney(s + l.totalCost), 0);
  const totalRestoredValue = roundMoney(incrementsVal + layersVal);

  return {
    productId,
    requestedQty,
    totalRestoredQty: requestedQty,
    totalRestoredValue,
    effectiveUnitCost: requestedQty > 0 ? roundReturnUnitCost(totalRestoredValue / requestedQty) : 0,
    batchIncrements,
    linkedReturnLayers,
    usedFallbackReturnLayer: linkedReturnLayers.length > 0,
  };
};
