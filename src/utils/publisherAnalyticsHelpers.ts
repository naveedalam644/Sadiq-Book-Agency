import type {
  SaleDocument,
  SaleItem,
  SaleReturnDocument,
  ProductDocument,
  PurchaseDocument,
  PublisherDocument,
  StockBatchDocument,
  CustomerExtraDiscountDocument,
} from '../types/database';
import type {
  PublisherAnalyticsReport,
  PublisherPeriodMetrics,
  PublisherProductDetailMetrics,
  PublisherSeriesMetrics,
} from '../services/publisherAnalyticsService';
import {
  getClassSortRank,
  compareProductsByClassSequence,
} from './purchaseFormHelpers.ts';

const roundMoney2 = (val: number): number => {
  const num = Number(val) || 0;
  if (!isFinite(num) || isNaN(num)) return 0;
  const res = Math.round((num + Number.EPSILON * Math.max(1, Math.abs(num))) * 100) / 100;
  return res === 0 ? 0 : res;
};

/**
 * Normalizes publisher name: collapses repeated whitespace, trims ends,
 * preserves official casing/spelling, and maps blank/missing to 'Unknown'.
 * NEVER falls back to author or authorOrPublisher.
 */
export const normalizePublisherName = (raw?: string | null): string => {
  if (!raw || typeof raw !== 'string') return 'Unknown';
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  return collapsed.length > 0 ? collapsed : 'Unknown';
};

/**
 * Checks for fuzzy duplicate publisher names (casing/punctuation differences) to warn accountants.
 */
export const detectFuzzyDuplicateWarnings = (publisherNames: string[]): string[] => {
  const warnings: string[] = [];
  const lowerMap = new Map<string, string[]>();

  for (const name of publisherNames) {
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!lowerMap.has(key)) {
      lowerMap.set(key, []);
    }
    const list = lowerMap.get(key)!;
    if (!list.includes(name)) {
      list.push(name);
    }
  }

  for (const [, list] of lowerMap.entries()) {
    if (list.length > 1) {
      warnings.push(
        `Potential duplicate publisher names detected: [${list.join(', ')}]. Kept separate per policy.`
      );
    }
  }

  return warnings;
};

/**
 * Exact FIFO stock valuation matching stockBatchService.calculateProductValuationFromBatches:
 * sums remainingQuantity * unitCost across active FIFO batches and falls back to product.costPrice
 * only for any unallocated physical stock units not backed by batch documents.
 */
export const computeProductFifoStockValuation = (
  product: Pick<ProductDocument, 'currentStock' | 'costPrice'>,
  batches: Array<Pick<StockBatchDocument, 'remainingQuantity' | 'unitCost'>>
): number => {
  const currentStock = Math.max(0, Number(product.currentStock) || 0);
  if (currentStock <= 0) return 0;

  let totalValuation = 0;
  let batchQtySum = 0;

  for (const b of batches) {
    const activeQty = Number(b.remainingQuantity) || 0;
    if (activeQty > 0) {
      const unitCost = Number(b.unitCost) || 0;
      totalValuation = roundMoney2(totalValuation + activeQty * unitCost);
      batchQtySum += activeQty;
    }
  }

  if (batchQtySum < currentStock) {
    const unallocated = currentStock - batchQtySum;
    const fallbackCost = Number(product.costPrice) || 0;
    totalValuation = roundMoney2(totalValuation + unallocated * fallbackCost);
  }

  return roundMoney2(totalValuation);
};

/**
 * Resolves exact FIFO COGS for a SaleItem:
 * 1. Exact depleted batch sum (`sum(b.quantity * b.unitCost)`) when `batchesDepleted` covers sold quantity.
 * 2. Historical `item.costPrice * qty` (preserving explicit `0` cost without falsifying with catalog cost).
 * 3. Fallback to product catalog `costPrice * qty` ONLY when `item.costPrice` is missing/undefined.
 */
export const resolveSaleItemCogs = (
  item: Pick<SaleItem, 'quantity' | 'costPrice' | 'batchesDepleted'>,
  prod?: Pick<ProductDocument, 'costPrice'>
): number => {
  const qty = Number(item.quantity) || 0;
  if (qty <= 0) return 0;

  if (Array.isArray(item.batchesDepleted) && item.batchesDepleted.length > 0) {
    let depQty = 0;
    let depCost = 0;
    for (const d of item.batchesDepleted) {
      const dq = Number(d.quantity) || 0;
      const du = Number(d.unitCost) || 0;
      depQty += dq;
      depCost = roundMoney2(depCost + dq * du);
    }
    if (Math.abs(depQty - qty) <= 0.001 && (depCost > 0 || Number(item.costPrice) === 0)) {
      return roundMoney2(depCost);
    }
  }

  if (typeof item.costPrice === 'number' && !isNaN(item.costPrice)) {
    return roundMoney2(item.costPrice * qty);
  }

  const fallbackCost = Number(prod?.costPrice) || 0;
  return roundMoney2(fallbackCost * qty);
};

/**
 * Resolves per-item net sales lines for a SaleDocument, preserving exact `item.lineTotal`
 * when items already reconcile to `sale.grandTotal` and scaling proportionally if a legacy
 * invoice carried an unallocated invoice-level discount.
 */
export const resolveSaleItemNetTotals = (sale: Pick<SaleDocument, 'items' | 'grandTotal'>): number[] => {
  const items = Array.isArray(sale.items) ? sale.items : [];
  if (items.length === 0) return [];

  const rawTotals = items.map((it) => roundMoney2(Number(it.lineTotal) || 0));
  const rawSum = roundMoney2(rawTotals.reduce((acc, v) => acc + v, 0));
  const grandTotal = roundMoney2(Number(sale.grandTotal) || 0);

  if (rawSum <= 0 || Math.abs(rawSum - grandTotal) <= 0.05) {
    return rawTotals;
  }

  const ratio = grandTotal / rawSum;
  const scaled = rawTotals.map((val) => roundMoney2(val * ratio));
  const scaledSum = roundMoney2(scaled.reduce((acc, v) => acc + v, 0));
  const diff = roundMoney2(grandTotal - scaledSum);
  if (diff !== 0) {
    let lastNonZeroIdx = scaled.length - 1;
    for (let i = scaled.length - 1; i >= 0; i--) {
      if (scaled[i] > 0) {
        lastNonZeroIdx = i;
        break;
      }
    }
    scaled[lastNonZeroIdx] = roundMoney2(scaled[lastNonZeroIdx] + diff);
  }
  return scaled;
};

/**
 * Resolves per-item net costs for a PurchaseDocument, preserving exact `item.totalCost`
 * when items already sum to `purchase.grandTotal` and scaling proportionally only if
 * a bill-level discount creates a gap between subtotal and grandTotal.
 */
export const resolvePurchaseItemNetCosts = (
  purchase: Pick<PurchaseDocument, 'items' | 'grandTotal'>
): number[] => {
  const items = Array.isArray(purchase.items) ? purchase.items : [];
  if (items.length === 0) return [];

  const rawCosts = items.map((it) => {
    const qty = Number(it.quantity) || 0;
    return typeof it.totalCost === 'number' && !isNaN(it.totalCost)
      ? roundMoney2(it.totalCost)
      : roundMoney2(qty * (Number(it.unitCost) || 0));
  });
  const rawSum = roundMoney2(rawCosts.reduce((acc, v) => acc + v, 0));
  const grandTotal = roundMoney2(Number(purchase.grandTotal) || 0);

  if (grandTotal <= 0 || rawSum <= 0 || Math.abs(rawSum - grandTotal) <= 0.05) {
    return rawCosts;
  }

  const ratio = grandTotal / rawSum;
  const scaled = rawCosts.map((val) => roundMoney2(val * ratio));
  const scaledSum = roundMoney2(scaled.reduce((acc, v) => acc + v, 0));
  const diff = roundMoney2(grandTotal - scaledSum);
  if (diff !== 0) {
    let lastNonZeroIdx = scaled.length - 1;
    for (let i = scaled.length - 1; i >= 0; i--) {
      if (scaled[i] > 0) {
        lastNonZeroIdx = i;
        break;
      }
    }
    scaled[lastNonZeroIdx] = roundMoney2(scaled[lastNonZeroIdx] + diff);
  }
  return scaled;
};

/**
 * Unambiguously resolves a purchase `supplierName` (e.g. "Moon Light Publisher", "Al-Gaba")
 * to an official canonical publisher (e.g. "Moon Light", "Al Gaba") ONLY when:
 * - item-level / product-level publisher fields are missing (deleted/orphaned products), AND
 * - exactly ONE canonical publisher matches after normalizing publisher suffixes.
 * Multi-publisher distributors (e.g. "Shah Book Agency") return undefined and are never misattributed.
 */
export const resolveUniquePublisherFromSupplier = (
  supplierName: string | undefined,
  canonicalPublishers: Iterable<string>
): string | undefined => {
  const raw = normalizePublisherName(supplierName);
  if (!raw || raw === 'Unknown') return undefined;

  const normalizeWords = (val: string) =>
    val
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const stripPublisherSuffixes = (val: string) =>
    normalizeWords(val)
      .replace(/\b(publishers?|publications?|printers?|distributors?)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const compact = (val: string) => val.replace(/\s+/g, '');

  const supCompact = compact(normalizeWords(raw));
  const supStrippedWords = stripPublisherSuffixes(raw);
  const supStrippedCompact = compact(supStrippedWords);
  if (!supCompact && !supStrippedCompact) return undefined;

  const exactMatches = new Set<string>();
  const prefixMatches = new Set<string>();

  for (const pub of canonicalPublishers) {
    if (!pub || pub === 'Unknown') continue;
    const pubCompact = compact(normalizeWords(pub));
    const pubStrippedWords = stripPublisherSuffixes(pub);
    const pubStrippedCompact = compact(pubStrippedWords);

    if (
      supCompact === pubCompact ||
      (supStrippedCompact.length > 0 && (supStrippedCompact === pubCompact || supStrippedCompact === pubStrippedCompact))
    ) {
      exactMatches.add(pub);
    } else if (
      supStrippedWords.length >= 4 &&
      (normalizeWords(pub).startsWith(`${supStrippedWords} `) ||
        supStrippedWords.startsWith(`${pubStrippedWords} `))
    ) {
      prefixMatches.add(pub);
    }
  }

  if (exactMatches.size === 1) {
    return Array.from(exactMatches)[0];
  }
  if (exactMatches.size === 0 && prefixMatches.size === 1) {
    return Array.from(prefixMatches)[0];
  }
  return undefined;
};

/**
 * Pure, deterministic multi-publisher aggregation engine used by Publisher Analytics.
 * Computes exact Stock on Hand (active products via FIFO batches), Purchases Intake,
 * Gross/Net Sales, Returns, FIFO COGS, Gross Profit, and Margin for ALL publishers uniformly.
 */
export const computePublisherAnalyticsReportData = (params: {
  products: Array<ProductDocument & { id: string }>;
  publishers?: Array<PublisherDocument>;
  stockBatches?: Array<StockBatchDocument>;
  purchases: Array<PurchaseDocument>;
  sales: Array<SaleDocument>;
  returns: Array<SaleReturnDocument>;
  extraDiscounts?: Array<CustomerExtraDiscountDocument>;
  startDate: string;
  endDate: string;
  periodLabel?: string;
}): PublisherAnalyticsReport => {
  const {
    products,
    publishers = [],
    stockBatches = [],
    purchases,
    sales,
    returns,
    extraDiscounts = [],
    startDate,
    endDate,
    periodLabel = 'Custom Period',
  } = params;

  interface ProductAgg {
    productId: string;
    title: string;
    sku: string;
    seriesId?: string;
    seriesName: string;
    targetClass?: string;
    className?: string;
    classRank: number;
    costPrice: number;
    retailPrice: number;
    publisherDiscountPercent?: number;
    stockOnHand: number;
    stockCostValue: number;
    stockRetailValue: number;
    purchasedQty: number;
    purchasedAmount: number;
    soldQty: number;
    returnedQty: number;
    grossSales: number;
    returnAmount: number;
    extraDiscountAmount: number;
    grossCogs: number;
    returnedCogs: number;
  }

  interface AggBucket {
    publisherName: string;
    currentStockQty: number;
    currentStockCostValue: number;
    currentStockRetailValue: number;
    purchasedQty: number;
    totalPurchasedAmount: number;
    salesQty: number;
    grossSales: number;
    returnedQty: number;
    returnAmount: number;
    extraDiscountAmount: number;
    grossCogs: number;
    returnedCogs: number;
    productsMap: Map<string, ProductAgg>;
  }

  const buckets = new Map<string, AggBucket>();
  const getBucket = (name?: string | null): AggBucket => {
    const norm = normalizePublisherName(name);
    if (!buckets.has(norm)) {
      buckets.set(norm, {
        publisherName: norm,
        currentStockQty: 0,
        currentStockCostValue: 0,
        currentStockRetailValue: 0,
        purchasedQty: 0,
        totalPurchasedAmount: 0,
        salesQty: 0,
        grossSales: 0,
        returnedQty: 0,
        returnAmount: 0,
        extraDiscountAmount: 0,
        grossCogs: 0,
        returnedCogs: 0,
        productsMap: new Map(),
      });
    }
    return buckets.get(norm)!;
  };

  // Canonical publisher registry set & lookup (id -> normalized official name)
  const canonicalPublishers = new Set<string>();
  const publisherIdToName = new Map<string, string>();
  for (const pub of publishers) {
    if (pub?.id && pub?.name) {
      const normName = normalizePublisherName(pub.name);
      publisherIdToName.set(pub.id, normName);
      if (normName !== 'Unknown') {
        canonicalPublishers.add(normName);
      }
    }
  }

  // Index active FIFO batches by productId
  const activeBatchesByProduct = new Map<string, StockBatchDocument[]>();
  for (const batch of stockBatches) {
    if (batch?.productId && (Number(batch.remainingQuantity) || 0) > 0) {
      const list = activeBatchesByProduct.get(batch.productId) || [];
      list.push(batch);
      activeBatchesByProduct.set(batch.productId, list);
    }
  }

  const productIdToProduct = new Map<string, ProductDocument>();
  const productIdToPublisher = new Map<string, string>();
  const skuToProduct = new Map<string, ProductDocument>();
  const skuToPublisher = new Map<string, string>();

  // 1. Index all products & aggregate Current Shop Stock on Hand ONLY for active products using FIFO batches
  for (const prod of products) {
    const pId = prod.id;
    productIdToProduct.set(pId, prod);

    const rawPubName =
      prod.publisherName && prod.publisherName.trim().length > 0
        ? prod.publisherName
        : prod.publisherId
        ? publisherIdToName.get(prod.publisherId)
        : undefined;
    const pubName = normalizePublisherName(rawPubName);
    productIdToPublisher.set(pId, pubName);
    if (pubName !== 'Unknown') {
      canonicalPublishers.add(pubName);
    }

    const cleanSku = (prod.sku || '').trim().toUpperCase();
    if (cleanSku) {
      skuToProduct.set(cleanSku, prod);
      skuToPublisher.set(cleanSku, pubName);
    }

    // Active catalog items only for Stock on Hand (matches Inventory / summaryService policy)
    if (prod.isActive === false) {
      continue;
    }

    const b = getBucket(pubName);
    const stock = Math.max(0, Number(prod.currentStock) || 0);
    const catalogCost = Number(prod.costPrice) || 0;
    const retail = Number(prod.retailPrice) || 0;
    const productBatches = activeBatchesByProduct.get(pId) || [];
    const fifoStockCostVal = computeProductFifoStockValuation(prod, productBatches);
    const retailStockVal = roundMoney2(stock * retail);
    const effectiveDisplayCost = stock > 0 ? roundMoney2(fifoStockCostVal / stock) : catalogCost;

    b.currentStockQty += stock;
    b.currentStockCostValue = roundMoney2(b.currentStockCostValue + fifoStockCostVal);
    b.currentStockRetailValue = roundMoney2(b.currentStockRetailValue + retailStockVal);

    const sName = (prod.seriesName || '').trim() || 'General / Standalone Books';
    if (!b.productsMap.has(pId)) {
      b.productsMap.set(pId, {
        productId: pId,
        title: prod.title,
        sku: prod.sku,
        seriesId: prod.seriesId,
        seriesName: sName,
        targetClass: prod.targetClass,
        className: prod.className,
        classRank: getClassSortRank(prod),
        costPrice: effectiveDisplayCost,
        retailPrice: retail,
        publisherDiscountPercent: prod.publisherDiscountPercent,
        stockOnHand: stock,
        stockCostValue: fifoStockCostVal,
        stockRetailValue: retailStockVal,
        purchasedQty: 0,
        purchasedAmount: 0,
        soldQty: 0,
        returnedQty: 0,
        grossSales: 0,
        returnAmount: 0,
        extraDiscountAmount: 0,
        grossCogs: 0,
        returnedCogs: 0,
      });
    } else {
      const pEntry = b.productsMap.get(pId)!;
      pEntry.stockOnHand += stock;
      pEntry.stockCostValue = roundMoney2(pEntry.stockCostValue + fifoStockCostVal);
      pEntry.stockRetailValue = roundMoney2(pEntry.stockRetailValue + retailStockVal);
    }
  }

  const resolveItemPublisher = (
    item: {
      publisherName?: string;
      publisherId?: string;
      productId?: string;
      sku?: string;
    },
    supplierFallbackPublisher?: string
  ): { pubName: string; prod?: ProductDocument } => {
    const cleanSku = (item.sku || '').trim().toUpperCase();
    const prod =
      (item.productId ? productIdToProduct.get(item.productId) : undefined) ||
      (cleanSku ? skuToProduct.get(cleanSku) : undefined);

    let pubName = item.publisherName;
    if ((!pubName || !pubName.trim()) && item.productId) {
      pubName = productIdToPublisher.get(item.productId);
    }
    if ((!pubName || !pubName.trim()) && cleanSku) {
      pubName = skuToPublisher.get(cleanSku);
    }
    if ((!pubName || !pubName.trim()) && item.publisherId) {
      pubName = publisherIdToName.get(item.publisherId);
    }
    if ((!pubName || !pubName.trim()) && prod) {
      pubName =
        prod.publisherName && prod.publisherName.trim()
          ? prod.publisherName
          : prod.publisherId
          ? publisherIdToName.get(prod.publisherId)
          : undefined;
    }
    if ((!pubName || !pubName.trim()) && supplierFallbackPublisher) {
      pubName = supplierFallbackPublisher;
    }

    return { pubName: normalizePublisherName(pubName), prod };
  };

  // 2. Aggregate Purchases in the period
  for (const purchase of purchases) {
    const items = Array.isArray(purchase.items) ? purchase.items : [];
    const supplierFallback = resolveUniquePublisherFromSupplier(
      purchase.supplierName,
      canonicalPublishers
    );
    const lineNetCosts = resolvePurchaseItemNetCosts(purchase);

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      const itemAny = item as any;
      const { pubName, prod } = resolveItemPublisher(
        {
          publisherName: itemAny.publisherName,
          publisherId: itemAny.publisherId,
          productId: item.productId,
          sku: itemAny.sku,
        },
        supplierFallback
      );
      const b = getBucket(pubName);
      const itemQty = Number(item.quantity) || 0;
      const itemCost =
        lineNetCosts[idx] ??
        (typeof item.totalCost === 'number' && !isNaN(item.totalCost)
          ? roundMoney2(item.totalCost)
          : roundMoney2(itemQty * (Number(item.unitCost) || 0)));

      b.purchasedQty += itemQty;
      b.totalPurchasedAmount = roundMoney2(b.totalPurchasedAmount + itemCost);

      const pId = item.productId || prod?.id || item.productName;
      const sName = (itemAny.seriesName || prod?.seriesName || '').trim() || 'General / Standalone Books';
      if (!b.productsMap.has(pId)) {
        b.productsMap.set(pId, {
          productId: pId,
          title: item.productName,
          sku: itemAny.sku || prod?.sku || '',
          seriesId: itemAny.seriesId || prod?.seriesId,
          seriesName: sName,
          targetClass: itemAny.targetClass || prod?.targetClass,
          className: prod?.className,
          classRank: getClassSortRank({
            targetClass: itemAny.targetClass || prod?.targetClass,
            title: item.productName,
          }),
          costPrice: Number(item.unitCost) || prod?.costPrice || 0,
          retailPrice: Number(itemAny.mrp) || prod?.retailPrice || 0,
          stockOnHand: 0,
          stockCostValue: 0,
          stockRetailValue: 0,
          purchasedQty: itemQty,
          purchasedAmount: itemCost,
          soldQty: 0,
          returnedQty: 0,
          grossSales: 0,
          returnAmount: 0,
          extraDiscountAmount: 0,
          grossCogs: 0,
          returnedCogs: 0,
        });
      } else {
        const pEntry = b.productsMap.get(pId)!;
        pEntry.purchasedQty += itemQty;
        pEntry.purchasedAmount = roundMoney2(pEntry.purchasedAmount + itemCost);
      }
    }
  }

  // 3. Aggregate Sales in the period
  for (const sale of sales) {
    const items = Array.isArray(sale.items) ? sale.items : [];
    const lineNetTotals = resolveSaleItemNetTotals(sale);

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      const itemAny = item as any;
      const { pubName, prod } = resolveItemPublisher({
        publisherName: item.publisherName,
        publisherId: itemAny.publisherId,
        productId: item.productId,
        sku: item.sku,
      });

      const b = getBucket(pubName);
      const qty = Number(item.quantity) || 0;
      const lineSales = lineNetTotals[idx] ?? roundMoney2(Number(item.lineTotal) || 0);
      const lineCogs = resolveSaleItemCogs(item, prod);
      const effectiveUnitCost = qty > 0 ? roundMoney2(lineCogs / qty) : (Number(item.costPrice) || prod?.costPrice || 0);

      b.salesQty += qty;
      b.grossSales = roundMoney2(b.grossSales + lineSales);
      b.grossCogs = roundMoney2(b.grossCogs + lineCogs);

      const pId = item.productId || prod?.id || item.productName;
      const sName = (item.seriesName || prod?.seriesName || '').trim() || 'General / Standalone Books';
      if (!b.productsMap.has(pId)) {
        b.productsMap.set(pId, {
          productId: pId,
          title: item.productName,
          sku: item.sku || prod?.sku || '',
          seriesId: prod?.seriesId,
          seriesName: sName,
          targetClass: item.targetClass || prod?.targetClass,
          className: prod?.className,
          classRank: getClassSortRank({
            targetClass: item.targetClass || prod?.targetClass,
            title: item.productName,
          }),
          costPrice: effectiveUnitCost,
          retailPrice: item.unitPrice || prod?.retailPrice || 0,
          stockOnHand: 0,
          stockCostValue: 0,
          stockRetailValue: 0,
          purchasedQty: 0,
          purchasedAmount: 0,
          soldQty: qty,
          returnedQty: 0,
          grossSales: lineSales,
          returnAmount: 0,
          extraDiscountAmount: 0,
          grossCogs: lineCogs,
          returnedCogs: 0,
        });
      } else {
        const prodEntry = b.productsMap.get(pId)!;
        prodEntry.soldQty += qty;
        prodEntry.grossSales = roundMoney2(prodEntry.grossSales + lineSales);
        prodEntry.grossCogs = roundMoney2(prodEntry.grossCogs + lineCogs);
      }
    }
  }

  // 4. Aggregate Returns in the period (including returned items missing from catalog/salesMap)
  for (const ret of returns) {
    for (const item of ret.items || []) {
      const itemAny = item as any;
      const { pubName, prod } = resolveItemPublisher({
        publisherName: item.publisherName,
        publisherId: itemAny.publisherId,
        productId: item.productId,
        sku: itemAny.sku,
      });

      const b = getBucket(pubName);
      const qty = Number(item.quantity) || 0;
      const refundAmt = roundMoney2(Number(item.refundLineTotal) || 0);
      const unitCost =
        typeof item.originalCostPrice === 'number' && !isNaN(item.originalCostPrice)
          ? item.originalCostPrice
          : Number(prod?.costPrice) || 0;
      const retLineCogs = roundMoney2(unitCost * qty);

      b.returnedQty += qty;
      b.returnAmount = roundMoney2(b.returnAmount + refundAmt);
      b.returnedCogs = roundMoney2(b.returnedCogs + retLineCogs);

      const pId = item.productId || prod?.id || item.productName;
      if (!b.productsMap.has(pId)) {
        const sName = (itemAny.seriesName || prod?.seriesName || '').trim() || 'General / Standalone Books';
        b.productsMap.set(pId, {
          productId: pId,
          title: item.productName || prod?.title || pId,
          sku: itemAny.sku || prod?.sku || '',
          seriesId: prod?.seriesId,
          seriesName: sName,
          targetClass: itemAny.targetClass || prod?.targetClass,
          className: prod?.className,
          classRank: getClassSortRank({
            targetClass: itemAny.targetClass || prod?.targetClass,
            title: item.productName || prod?.title,
          }),
          costPrice: unitCost,
          retailPrice: Number(prod?.retailPrice) || 0,
          stockOnHand: 0,
          stockCostValue: 0,
          stockRetailValue: 0,
          purchasedQty: 0,
          purchasedAmount: 0,
          soldQty: 0,
          returnedQty: qty,
          grossSales: 0,
          returnAmount: refundAmt,
          extraDiscountAmount: 0,
          grossCogs: 0,
          returnedCogs: retLineCogs,
        });
      } else {
        const prodEntry = b.productsMap.get(pId)!;
        prodEntry.returnedQty += qty;
        prodEntry.returnAmount = roundMoney2(prodEntry.returnAmount + refundAmt);
        prodEntry.returnedCogs = roundMoney2(prodEntry.returnedCogs + retLineCogs);
      }
    }
  }

  // 4b. Aggregate Customer Extra Discount Adjustments cleanly onto matched Publishers, Series & Products
  const seenExtraAdjIds = new Set<string>();
  for (const adj of extraDiscounts) {
    if (!adj) continue;
    const adjKey = adj.id || adj.adjustmentSessionId || adj.adjustmentNo;
    if (adjKey && seenExtraAdjIds.has(adjKey)) continue;
    if (adjKey) seenExtraAdjIds.add(adjKey);

    const allocations =
      Array.isArray(adj.allocations) && adj.allocations.length > 0
        ? adj.allocations
        : [
            {
              productId: adj.productId || adj.adjustmentNo || adjKey || 'extra_disc',
              productTitle: adj.productTitle || adj.seriesName || 'Extra Discount Adjustment',
              sku: '',
              publisherId: adj.publisherId,
              publisherName: adj.publisherName,
              seriesId: adj.seriesId,
              seriesName: adj.seriesName || 'General / Standalone Books',
              targetClass: adj.targetClass,
              netQuantity: 0,
              grossSaleAmount: 0,
              originalDiscountAmount: 0,
              netSaleAmount: 0,
              extraDiscountAmount: adj.extraDiscountAmount,
            },
          ];

    for (const alloc of allocations) {
      const extraAmt = roundMoney2(Number(alloc.extraDiscountAmount) || 0);
      if (extraAmt <= 0) continue;

      const { pubName, prod } = resolveItemPublisher({
        publisherName: alloc.publisherName || adj.publisherName,
        publisherId: alloc.publisherId || adj.publisherId,
        productId: alloc.productId,
        sku: alloc.sku,
      });

      const b = getBucket(pubName);
      b.extraDiscountAmount = roundMoney2(b.extraDiscountAmount + extraAmt);

      const pId = alloc.productId || prod?.id || alloc.productTitle || 'extra_disc';
      const sName =
        (alloc.seriesName || adj.seriesName || prod?.seriesName || '').trim() ||
        'General / Standalone Books';

      if (!b.productsMap.has(pId)) {
        b.productsMap.set(pId, {
          productId: pId,
          title: alloc.productTitle || prod?.title || pId,
          sku: alloc.sku || prod?.sku || '',
          seriesId: alloc.seriesId || adj.seriesId || prod?.seriesId,
          seriesName: sName,
          targetClass: alloc.targetClass || adj.targetClass || prod?.targetClass,
          className: prod?.className,
          classRank: getClassSortRank({
            targetClass: alloc.targetClass || adj.targetClass || prod?.targetClass,
            title: alloc.productTitle || prod?.title,
          }),
          costPrice: Number(prod?.costPrice) || 0,
          retailPrice: Number(prod?.retailPrice) || 0,
          stockOnHand: 0,
          stockCostValue: 0,
          stockRetailValue: 0,
          purchasedQty: 0,
          purchasedAmount: 0,
          soldQty: 0,
          returnedQty: 0,
          grossSales: 0,
          returnAmount: 0,
          extraDiscountAmount: extraAmt,
          grossCogs: 0,
          returnedCogs: 0,
        });
      } else {
        const prodEntry = b.productsMap.get(pId)!;
        prodEntry.extraDiscountAmount = roundMoney2(prodEntry.extraDiscountAmount + extraAmt);
      }
    }
  }

  // 5. Finalize Metrics per Publisher, Series, Product & Overall Summary
  const publisherList: PublisherPeriodMetrics[] = [];

  let totStockQty = 0;
  let totStockCostVal = 0;
  let totPurchasedQty = 0;
  let totPurchasedAmt = 0;
  let totSalesQty = 0;
  let totGross = 0;
  let totRetQty = 0;
  let totRetAmt = 0;
  let totNetSales = 0;
  let totNetCogs = 0;
  let totGrossProfit = 0;

  for (const b of buckets.values()) {
    if (
      b.currentStockQty === 0 &&
      b.purchasedQty === 0 &&
      b.salesQty === 0 &&
      b.returnedQty === 0 &&
      b.extraDiscountAmount === 0
    ) {
      continue;
    }

    const netSales = roundMoney2(b.grossSales - b.returnAmount - b.extraDiscountAmount);
    const netCogs = roundMoney2(b.grossCogs - b.returnedCogs);
    const grossProfit = roundMoney2(netSales - netCogs);
    const margin = netSales > 0 ? Math.round((grossProfit / netSales) * 1000) / 10 : 0;

    const productMetricsList: PublisherProductDetailMetrics[] = Array.from(b.productsMap.values()).map((p) => {
      const netSold = p.soldQty - p.returnedQty;
      const prodNetSales = roundMoney2(p.grossSales - p.returnAmount - p.extraDiscountAmount);
      const prodNetCogs = roundMoney2(p.grossCogs - p.returnedCogs);
      const prodProfit = roundMoney2(prodNetSales - prodNetCogs);
      const prodMargin = prodNetSales > 0 ? Math.round((prodProfit / prodNetSales) * 1000) / 10 : 0;

      return {
        productId: p.productId,
        productTitle: p.title,
        sku: p.sku,
        seriesId: p.seriesId,
        seriesName: p.seriesName,
        targetClass: p.targetClass,
        className: p.className,
        classRank: p.classRank || getClassSortRank({ targetClass: p.targetClass, className: p.className, title: p.title }),
        costPrice: p.costPrice,
        retailPrice: p.retailPrice,
        publisherDiscountPercent: p.publisherDiscountPercent,
        stockOnHand: p.stockOnHand,
        stockCostValue: roundMoney2(p.stockCostValue),
        stockRetailValue: roundMoney2(p.stockRetailValue),
        purchasedQty: p.purchasedQty,
        purchasedAmount: roundMoney2(p.purchasedAmount),
        soldQty: p.soldQty,
        returnedQty: p.returnedQty,
        quantity: netSold,
        grossSales: roundMoney2(p.grossSales),
        returnAmount: roundMoney2(p.returnAmount),
        netAmount: prodNetSales,
        costOfGoodsSold: prodNetCogs,
        grossProfit: prodProfit,
        grossMarginPercent: prodMargin,
      };
    });

    const seriesMap = new Map<string, PublisherProductDetailMetrics[]>();
    for (const prod of productMetricsList) {
      const sName = prod.seriesName || 'General / Standalone Books';
      if (!seriesMap.has(sName)) {
        seriesMap.set(sName, []);
      }
      seriesMap.get(sName)!.push(prod);
    }

    const seriesBreakdown: PublisherSeriesMetrics[] = [];
    for (const [serName, seriesProds] of seriesMap.entries()) {
      seriesProds.sort(compareProductsByClassSequence);

      let sStockQty = 0;
      let sStockCostVal = 0;
      let sStockRetailVal = 0;
      let sPurchasedQty = 0;
      let sPurchasedAmt = 0;
      let sSoldQty = 0;
      let sRetQty = 0;
      let sGrossSales = 0;
      let sRetAmt = 0;
      let sCogs = 0;

      for (const sp of seriesProds) {
        sStockQty += sp.stockOnHand;
        sStockCostVal = roundMoney2(sStockCostVal + sp.stockCostValue);
        sStockRetailVal = roundMoney2(sStockRetailVal + sp.stockRetailValue);
        sPurchasedQty += sp.purchasedQty;
        sPurchasedAmt = roundMoney2(sPurchasedAmt + sp.purchasedAmount);
        sSoldQty += sp.soldQty;
        sRetQty += sp.returnedQty;
        sGrossSales = roundMoney2(sGrossSales + sp.grossSales);
        sRetAmt = roundMoney2(sRetAmt + sp.returnAmount);
        sCogs = roundMoney2(sCogs + sp.costOfGoodsSold);
      }

      const sNetSold = sSoldQty - sRetQty;
      const sNetSales = roundMoney2(
        seriesProds.reduce((sum, sp) => sum + sp.netAmount, 0)
      );
      const sNetCogs = roundMoney2(sCogs);
      const sProfit = roundMoney2(sNetSales - sNetCogs);
      const sMargin = sNetSales > 0 ? Math.round((sProfit / sNetSales) * 1000) / 10 : 0;
      const firstWithDisc = seriesProds.find((p) => typeof p.publisherDiscountPercent === 'number');
      const sDisc = firstWithDisc ? firstWithDisc.publisherDiscountPercent : 0;

      seriesBreakdown.push({
        seriesId: seriesProds[0]?.seriesId,
        seriesName: serName,
        totalProductsCount: seriesProds.length,
        publisherDiscountPercent: sDisc,
        stockQuantity: sStockQty,
        stockCostValue: sStockCostVal,
        stockRetailValue: sStockRetailVal,
        purchasedQuantity: sPurchasedQty,
        totalPurchasedAmount: sPurchasedAmt,
        salesQuantity: sSoldQty,
        returnedQuantity: sRetQty,
        netSalesQuantity: sNetSold,
        grossSalesAmount: sGrossSales,
        returnAmount: sRetAmt,
        netSales: sNetSales,
        costOfGoodsSold: sNetCogs,
        grossProfit: sProfit,
        grossMarginPercent: sMargin,
        products: seriesProds,
      });
    }

    seriesBreakdown.sort((s1, s2) => {
      if (s2.netSales !== s1.netSales) return s2.netSales - s1.netSales;
      return s2.stockCostValue - s1.stockCostValue;
    });

    const topProducts = [...productMetricsList].sort((p1, p2) => {
      if (p2.netAmount !== p1.netAmount) return p2.netAmount - p1.netAmount;
      return p2.stockOnHand - p1.stockOnHand;
    });

    publisherList.push({
      publisherName: b.publisherName,
      currentStockQuantity: b.currentStockQty,
      currentStockCostValue: roundMoney2(b.currentStockCostValue),
      currentStockRetailValue: roundMoney2(b.currentStockRetailValue),
      purchasedQuantity: b.purchasedQty,
      totalPurchasedAmount: roundMoney2(b.totalPurchasedAmount),
      salesQuantity: b.salesQty,
      grossSalesAmount: roundMoney2(b.grossSales),
      returnedQuantity: b.returnedQty,
      returnAmount: roundMoney2(b.returnAmount),
      netSales,
      costOfGoodsSold: netCogs,
      grossProfit,
      grossMarginPercent: margin,
      seriesBreakdown,
      topProducts,
    });

    totStockQty += b.currentStockQty;
    totStockCostVal = roundMoney2(totStockCostVal + b.currentStockCostValue);
    totPurchasedQty += b.purchasedQty;
    totPurchasedAmt = roundMoney2(totPurchasedAmt + b.totalPurchasedAmount);
    totSalesQty += b.salesQty;
    totGross = roundMoney2(totGross + b.grossSales);
    totRetQty += b.returnedQty;
    totRetAmt = roundMoney2(totRetAmt + b.returnAmount);
    totNetSales = roundMoney2(totNetSales + netSales);
    totNetCogs = roundMoney2(totNetCogs + netCogs);
    totGrossProfit = roundMoney2(totGrossProfit + grossProfit);
  }

  publisherList.sort((a, b) => {
    if (b.netSales !== a.netSales) return b.netSales - a.netSales;
    return b.currentStockCostValue - a.currentStockCostValue;
  });

  const avgMargin = totNetSales > 0 ? Math.round((totGrossProfit / totNetSales) * 1000) / 10 : 0;
  const warnings = detectFuzzyDuplicateWarnings(Array.from(buckets.keys()));

  return {
    periodName: periodLabel,
    startDate,
    endDate,
    publishers: publisherList,
    summary: {
      totalStockQuantity: totStockQty,
      totalStockCostValue: roundMoney2(totStockCostVal),
      totalPurchasedQuantity: totPurchasedQty,
      totalPurchasedAmount: roundMoney2(totPurchasedAmt),
      totalSalesQuantity: totSalesQty,
      totalGrossSales: roundMoney2(totGross),
      totalReturnedQuantity: totRetQty,
      totalReturnAmount: roundMoney2(totRetAmt),
      totalNetSales: roundMoney2(totNetSales),
      totalCogs: roundMoney2(totNetCogs),
      totalGrossProfit: roundMoney2(totGrossProfit),
      averageMarginPercent: avgMargin,
    },
    warnings,
  };
};
