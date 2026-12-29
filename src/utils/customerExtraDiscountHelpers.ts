import type {
  CustomerExtraDiscountAllocation,
  CustomerExtraDiscountDocument,
  ProductDocument,
  SaleDocument,
  SaleItem,
  SaleReturnDocument,
  SaleReturnSummaryDocument,
} from '../types/database';
import { getInvoiceBusinessDate } from './formatters';
import {
  normalizePublisherName,
  resolveSaleItemNetTotals,
} from './publisherAnalyticsHelpers';
import {
  matchesClassHierarchy,
  matchesPublisherHierarchy,
  matchesSeriesHierarchy,
  sortProductsByClassSequence,
} from './purchaseFormHelpers';

const roundMoney2 = (val: number): number => {
  const num = Number(val) || 0;
  if (!isFinite(num) || isNaN(num)) return 0;
  const res = Math.round((num + Number.EPSILON * Math.max(1, Math.abs(num))) * 100) / 100;
  return res === 0 ? 0 : res;
};

export interface CustomerSalesAnalysisFilter {
  fromDate: string;
  toDate: string;
  publisherId?: string;
  publisherName?: string;
  seriesId?: string;
  seriesName?: string;
  targetClass?: string;
  productId?: string;
  subAccountId?: string;
}

export interface AnalyzedProductSalesLine {
  productId: string;
  productTitle: string;
  sku?: string;
  publisherId?: string;
  publisherName: string;
  seriesId?: string;
  seriesName: string;
  targetClass?: string;
  className?: string;
  netQuantity: number;
  grossSaleAmount: number;
  originalDiscountAmount: number;
  netSaleAmount: number;
  appliedDiscountRates?: number[];
  effectiveDiscountPercent?: number;
  appliedDiscountLabel?: string;
}

export interface SeriesSalesSummaryRow {
  seriesId?: string;
  seriesName: string;
  totalQuantity: number;
  grossSaleAmount: number;
  originalDiscountAmount: number;
  netSaleAmount: number;
  effectiveDiscountPercent: number;
  appliedDiscountLabel: string;
  products: AnalyzedProductSalesLine[];
}

export interface CustomerSalesAnalysisResult {
  totalQuantitySold: number;
  grossSaleAmount: number;
  originalDiscountAmount: number;
  netSaleAmount: number;
  effectiveDiscountPercent?: number;
  appliedDiscountLabel?: string;
  matchedInvoiceCount: number;
  matchedInvoiceNos: string[];
  productLines: AnalyzedProductSalesLine[];
}

export const formatDiscountPercentDisplay = (val: number): string => {
  const rounded = Math.round((Number(val) || 0) * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
};

const computeLineAppliedDiscountMeta = (
  grossSale: number,
  originalDiscount: number,
  rates: readonly number[]
): { effectiveDiscountPercent: number; appliedDiscountLabel: string } => {
  const effectivePct =
    grossSale > 0
      ? Math.max(0, Math.round((originalDiscount / grossSale) * 10000) / 100)
      : 0;

  if (rates.length === 0) {
    return {
      effectiveDiscountPercent: effectivePct,
      appliedDiscountLabel: `${formatDiscountPercentDisplay(effectivePct)}%`,
    };
  }
  if (rates.length === 1) {
    return {
      effectiveDiscountPercent: rates[0],
      appliedDiscountLabel: `${formatDiscountPercentDisplay(rates[0])}%`,
    };
  }
  const uniqueLabels = rates.map((r) => `${formatDiscountPercentDisplay(r)}%`).join(', ');
  return {
    effectiveDiscountPercent: effectivePct,
    appliedDiscountLabel: `${formatDiscountPercentDisplay(effectivePct)}% (${uniqueLabels})`,
  };
};

export interface ExtraDiscountCalculationSummary {
  extraDiscountPercent: number;
  extraDiscountAmount: number;
  originalDiscountAmount: number;
  totalDiscountAfterAdjustment: number;
  originalNetSaleAmount: number;
  finalNetSaleAmount: number;
}

/**
 * Resolves a synthetic ProductDocument for hierarchy filtering from a historical
 * SaleItem enriched with catalog product metadata whenever available.
 */
const buildCandidateProductMeta = (
  item: SaleItem,
  catalogProd?: ProductDocument,
  fallbackPublisherId?: string
): ProductDocument => {
  return {
    id: item.productId || catalogProd?.id || '',
    sku: item.sku || catalogProd?.sku || '',
    title: item.productName || catalogProd?.title || '',
    classification: item.classification || catalogProd?.classification || 'book',
    categoryId: catalogProd?.categoryId || '',
    publisherId: catalogProd?.publisherId || fallbackPublisherId,
    publisherName:
      item.publisherName && item.publisherName.trim().toLowerCase() !== 'unknown'
        ? item.publisherName.trim()
        : catalogProd?.publisherName || '',
    authorOrPublisher: catalogProd?.authorOrPublisher || item.publisherName || '',
    seriesId: catalogProd?.seriesId || '',
    seriesName:
      (item.seriesName && item.seriesName.trim()) ||
      (catalogProd?.seriesName && catalogProd.seriesName.trim()) ||
      '',
    targetClass:
      (item.targetClass && item.targetClass.trim()) ||
      (catalogProd?.targetClass && catalogProd.targetClass.trim()) ||
      '',
    className: catalogProd?.className || item.targetClass || '',
    edition: catalogProd?.edition || '',
    costPrice: Number(item.costPrice ?? catalogProd?.costPrice ?? 0),
    retailPrice: Number(item.unitPrice ?? catalogProd?.retailPrice ?? 0),
    currentStock: Number(catalogProd?.currentStock ?? 0),
    lowStockThreshold: Number(catalogProd?.lowStockThreshold ?? 0),
    unit: catalogProd?.unit || 'piece',
    isActive: catalogProd?.isActive ?? true,
    createdAt: catalogProd?.createdAt || '',
    updatedAt: catalogProd?.updatedAt || '',
  };
};

/**
 * Analyzes a single customer's historical sales within `[fromDate, toDate]`,
 * scoped by optional Publisher, Series, Class, Product, and Sub-Shop filters.
 *
 * Financial & Integrity Guarantees:
 * - Deduplicates sales (`sale.id || sale.invoiceNo`) and returns (`ret.id || ret.returnNo`).
 * - Excludes cancelled / fully returned invoices (`returnStatus === 'full'`).
 * - Deducts partial return quantities & refund amounts per product without double counting.
 * - Uses latest edited `sale.items` and preserves historical original vs net invoice discount.
 */
export const analyzeCustomerProductSeriesSales = (params: {
  sales: readonly SaleDocument[];
  returns?: readonly SaleReturnDocument[];
  returnSummaries?: Readonly<Record<string, SaleReturnSummaryDocument>>;
  productsCatalog?: readonly ProductDocument[];
  filters: CustomerSalesAnalysisFilter;
}): CustomerSalesAnalysisResult => {
  const {
    sales,
    returns = [],
    returnSummaries = {},
    productsCatalog = [],
    filters,
  } = params;

  const cleanFrom = (filters.fromDate || '').split('T')[0];
  const cleanTo = (filters.toDate || '').split('T')[0];
  const hasPub = Boolean(filters.publisherId && filters.publisherId !== 'all') || Boolean(filters.publisherName?.trim());
  const hasSer = Boolean(filters.seriesId && filters.seriesId !== 'all') || Boolean(filters.seriesName?.trim());
  const hasClass = Boolean(filters.targetClass && filters.targetClass !== 'all');
  const hasProduct = Boolean(filters.productId && filters.productId !== 'all');
  const hasSub = Boolean(filters.subAccountId && filters.subAccountId !== 'all');

  if (!hasPub && !hasSer && !hasProduct) {
    return {
      totalQuantitySold: 0,
      grossSaleAmount: 0,
      originalDiscountAmount: 0,
      netSaleAmount: 0,
      matchedInvoiceCount: 0,
      matchedInvoiceNos: [],
      productLines: [],
    };
  }

  // Index catalog products by id and uppercase SKU for fallback hierarchy lookups
  const catalogById = new Map<string, ProductDocument>();
  const catalogBySku = new Map<string, ProductDocument>();
  for (const prod of productsCatalog) {
    if (prod?.id) catalogById.set(prod.id, prod);
    const skuKey = (prod?.sku || '').trim().toUpperCase();
    if (skuKey) catalogBySku.set(skuKey, prod);
  }

  // Deduplicate returns by return id/returnNo and accumulate returned qty/refund per (invoiceKey, productId)
  const seenReturnKeys = new Set<string>();
  const returnsByInvoiceProd = new Map<string, { qty: number; refund: number }>();
  const invoicesWithDetailedReturns = new Set<string>();

  for (const ret of returns) {
    const retKey = ret.id || ret.returnNo;
    if (!ret || (retKey && seenReturnKeys.has(retKey))) continue;
    if (retKey) seenReturnKeys.add(retKey);

    const invKey = (ret.originalInvoiceNo || ret.originalSaleId || '').trim();
    if (!invKey) continue;
    invoicesWithDetailedReturns.add(invKey);

    for (const rItem of ret.items || []) {
      const qty = Math.max(0, Number(rItem.quantity) || 0);
      const refund = roundMoney2(Math.max(0, Number(rItem.refundLineTotal) || 0));
      if (qty <= 0 && refund <= 0) continue;

      const mapKey = `${invKey}::${rItem.productId}`;
      const prev = returnsByInvoiceProd.get(mapKey) || { qty: 0, refund: 0 };
      returnsByInvoiceProd.set(mapKey, {
        qty: prev.qty + qty,
        refund: roundMoney2(prev.refund + refund),
      });
    }
  }

  // Fallback to saleReturnSummaries ONLY when detailed salesReturns docs were absent for that invoice
  for (const [invoiceNo, summary] of Object.entries(returnSummaries || {})) {
    if (!invoiceNo || invoicesWithDetailedReturns.has(invoiceNo)) continue;
    for (const rItem of summary.returnedItems || []) {
      const qty = Math.max(0, Number(rItem.totalReturnedQuantity) || 0);
      if (qty <= 0) continue;
      const mapKey = `${invoiceNo}::${rItem.productId}`;
      const prev = returnsByInvoiceProd.get(mapKey) || { qty: 0, refund: 0 };
      returnsByInvoiceProd.set(mapKey, { qty: prev.qty + qty, refund: prev.refund });
    }
  }

  // Deduplicate sales by id or invoiceNo
  const seenSaleKeys = new Set<string>();
  const matchedInvoiceNos: string[] = [];
  const productAgg = new Map<string, AnalyzedProductSalesLine>();

  let totalQuantitySold = 0;
  let grossSaleAmount = 0;
  let originalDiscountAmount = 0;
  let netSaleAmount = 0;

  for (const sale of sales) {
    if (!sale) continue;
    const saleKey = sale.invoiceNo || sale.id;
    if (!saleKey || seenSaleKeys.has(saleKey)) continue;
    seenSaleKeys.add(saleKey);

    // Exclude cancelled / void / fully returned invoices
    const statusAny = String((sale as any).status || '').toLowerCase();
    if (
      statusAny === 'cancelled' ||
      statusAny === 'void' ||
      sale.returnStatus === 'full' ||
      (sale as any).isFullReturn === true
    ) {
      continue;
    }

    // Inclusive local business date filtering
    const saleYmd = getInvoiceBusinessDate(sale);
    if (cleanFrom && (!saleYmd || saleYmd < cleanFrom)) continue;
    if (cleanTo && (!saleYmd || saleYmd > cleanTo)) continue;

    if (hasSub && sale.subAccountId !== filters.subAccountId) continue;

    const items = Array.isArray(sale.items) ? sale.items : [];
    const resolvedLineNets = resolveSaleItemNetTotals(sale);
    let invoiceContributed = false;

    // Track remaining return deductions per productId within this invoice
    const remainingRetByProd = new Map<string, { qty: number; refund: number }>();

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      if (!item) continue;

      if (hasProduct && item.productId !== filters.productId) {
        continue;
      }

      const skuKey = (item.sku || '').trim().toUpperCase();
      const catalogProd =
        (item.productId ? catalogById.get(item.productId) : undefined) ||
        (skuKey ? catalogBySku.get(skuKey) : undefined);

      const candidate = buildCandidateProductMeta(item, catalogProd);

      if (hasPub && !matchesPublisherHierarchy(candidate, filters.publisherId || filters.publisherName, filters.publisherName)) {
        continue;
      }
      if (hasSer && !matchesSeriesHierarchy(candidate, filters.seriesId || filters.seriesName, filters.seriesName)) {
        continue;
      }
      if (hasClass && !matchesClassHierarchy(candidate, filters.targetClass)) {
        continue;
      }

      const origQty = Math.max(0, Number(item.quantity) || 0);
      if (origQty <= 0) continue;

      const retLookupKey = `${sale.invoiceNo || sale.id}::${item.productId}`;
      if (!remainingRetByProd.has(retLookupKey)) {
        const retData = returnsByInvoiceProd.get(retLookupKey);
        remainingRetByProd.set(retLookupKey, {
          qty: retData?.qty || 0,
          refund: retData?.refund || 0,
        });
      }
      const remRet = remainingRetByProd.get(retLookupKey)!;
      const retQtyUsed = Math.min(origQty, remRet.qty);
      remRet.qty = Math.max(0, remRet.qty - retQtyUsed);

      const netQty = origQty - retQtyUsed;
      if (netQty <= 0) {
        // Fully returned item line; consume corresponding proportional refund if present
        remRet.refund = Math.max(0, roundMoney2(remRet.refund - (resolvedLineNets[idx] || 0)));
        continue;
      }

      const origLineNet = roundMoney2(resolvedLineNets[idx] ?? (Number(item.lineTotal) || 0));
      let netLine = origLineNet;
      if (retQtyUsed > 0) {
        if (remRet.refund > 0) {
          const lineRefund = Math.min(origLineNet, remRet.refund);
          remRet.refund = roundMoney2(remRet.refund - lineRefund);
          netLine = Math.max(0, roundMoney2(origLineNet - lineRefund));
        } else {
          netLine = roundMoney2(origLineNet * (netQty / origQty));
        }
      }

      const rawUnitRate = Number(item.unitPrice || item.originalPrice || item.mrp || 0);
      const effectiveUnitRate = origQty > 0 ? roundMoney2(origLineNet / origQty) : 0;
      const grossUnitRate = rawUnitRate > 0 ? rawUnitRate : effectiveUnitRate;

      const grossLine = roundMoney2(grossUnitRate * netQty);
      const origDiscLine = Math.max(0, roundMoney2(grossLine - netLine));

      totalQuantitySold += netQty;
      grossSaleAmount = roundMoney2(grossSaleAmount + grossLine);
      netSaleAmount = roundMoney2(netSaleAmount + netLine);
      originalDiscountAmount = roundMoney2(originalDiscountAmount + origDiscLine);
      invoiceContributed = true;

      const resolvedPubName = normalizePublisherName(candidate.publisherName || filters.publisherName);
      const resolvedSeriesName = (candidate.seriesName || '').trim() || 'General / Standalone Books';
      const resolvedClassName = (candidate.targetClass || candidate.className || '').trim() || undefined;
      const aggKey = item.productId || `${resolvedPubName}::${item.productName}`;

      // Exact item-level applied discount percentage from historical invoice line
      const lineDiscPct =
        grossLine > 0
          ? Math.max(0, Math.round((origDiscLine / grossLine) * 10000) / 100)
          : Math.max(
              0,
              Math.round((Number(item.discountRate ?? item.discountPercent ?? 0) || 0) * 100) / 100
            );

      const existing = productAgg.get(aggKey);
      if (!existing) {
        const rates = [lineDiscPct];
        const discMeta = computeLineAppliedDiscountMeta(grossLine, origDiscLine, rates);
        productAgg.set(aggKey, {
          productId: item.productId,
          productTitle: item.productName || catalogProd?.title || item.productId,
          sku: item.sku || catalogProd?.sku || '',
          publisherId: catalogProd?.publisherId || (filters.publisherId !== 'all' ? filters.publisherId : undefined),
          publisherName: resolvedPubName,
          seriesId: catalogProd?.seriesId || (filters.seriesId !== 'all' ? filters.seriesId : undefined),
          seriesName: resolvedSeriesName,
          targetClass: resolvedClassName,
          className: catalogProd?.className,
          netQuantity: netQty,
          grossSaleAmount: grossLine,
          originalDiscountAmount: origDiscLine,
          netSaleAmount: netLine,
          appliedDiscountRates: rates,
          effectiveDiscountPercent: discMeta.effectiveDiscountPercent,
          appliedDiscountLabel: discMeta.appliedDiscountLabel,
        });
      } else {
        existing.netQuantity += netQty;
        existing.grossSaleAmount = roundMoney2(existing.grossSaleAmount + grossLine);
        existing.originalDiscountAmount = roundMoney2(existing.originalDiscountAmount + origDiscLine);
        existing.netSaleAmount = roundMoney2(existing.netSaleAmount + netLine);
        const rates = existing.appliedDiscountRates || [];
        if (!rates.some((r) => Math.abs(r - lineDiscPct) < 0.01)) {
          rates.push(lineDiscPct);
          rates.sort((a, b) => a - b);
        }
        existing.appliedDiscountRates = rates;
        const discMeta = computeLineAppliedDiscountMeta(
          existing.grossSaleAmount,
          existing.originalDiscountAmount,
          rates
        );
        existing.effectiveDiscountPercent = discMeta.effectiveDiscountPercent;
        existing.appliedDiscountLabel = discMeta.appliedDiscountLabel;
      }
    }

    if (invoiceContributed) {
      matchedInvoiceNos.push(sale.invoiceNo || sale.id);
    }
  }

  const sortedProductLines = sortProductsByClassSequence(
    Array.from(productAgg.values()).map((line) => ({
      ...line,
      title: line.productTitle,
    }))
  ).map(({ title: _t, ...line }) => line);

  const summaryEffPct =
    grossSaleAmount > 0
      ? Math.max(0, Math.round((originalDiscountAmount / grossSaleAmount) * 10000) / 100)
      : 0;

  return {
    totalQuantitySold,
    grossSaleAmount,
    originalDiscountAmount,
    netSaleAmount,
    effectiveDiscountPercent: summaryEffPct,
    appliedDiscountLabel: `${formatDiscountPercentDisplay(summaryEffPct)}%`,
    matchedInvoiceCount: matchedInvoiceNos.length,
    matchedInvoiceNos,
    productLines: sortedProductLines,
  };
};

/**
 * Groups analyzed product lines into a Series-wise summary for Publisher-only views,
 * preserving exact mathematical equality between each Series summary row and its items.
 */
export const buildSeriesSummaryFromProductLines = (
  productLines: readonly AnalyzedProductSalesLine[]
): SeriesSalesSummaryRow[] => {
  const bySeries = new Map<
    string,
    {
      seriesId?: string;
      seriesName: string;
      totalQuantity: number;
      grossSaleAmount: number;
      originalDiscountAmount: number;
      netSaleAmount: number;
      rates: number[];
      products: AnalyzedProductSalesLine[];
    }
  >();

  for (const line of productLines) {
    const serName = (line.seriesName || '').trim() || 'General / Standalone Books';
    const key = serName.toLowerCase();
    let group = bySeries.get(key);
    if (!group) {
      group = {
        seriesId: line.seriesId,
        seriesName: serName,
        totalQuantity: 0,
        grossSaleAmount: 0,
        originalDiscountAmount: 0,
        netSaleAmount: 0,
        rates: [],
        products: [],
      };
      bySeries.set(key, group);
    }
    group.totalQuantity += line.netQuantity;
    group.grossSaleAmount = roundMoney2(group.grossSaleAmount + line.grossSaleAmount);
    group.originalDiscountAmount = roundMoney2(group.originalDiscountAmount + line.originalDiscountAmount);
    group.netSaleAmount = roundMoney2(group.netSaleAmount + line.netSaleAmount);
    for (const r of line.appliedDiscountRates || []) {
      if (!group.rates.some((ex) => Math.abs(ex - r) < 0.01)) {
        group.rates.push(r);
      }
    }
    group.products.push(line);
  }

  return Array.from(bySeries.values())
    .map((g) => {
      const sortedRates = [...g.rates].sort((a, b) => a - b);
      const discMeta = computeLineAppliedDiscountMeta(
        g.grossSaleAmount,
        g.originalDiscountAmount,
        sortedRates
      );
      return {
        seriesId: g.seriesId,
        seriesName: g.seriesName,
        totalQuantity: g.totalQuantity,
        grossSaleAmount: g.grossSaleAmount,
        originalDiscountAmount: g.originalDiscountAmount,
        netSaleAmount: g.netSaleAmount,
        effectiveDiscountPercent: discMeta.effectiveDiscountPercent,
        appliedDiscountLabel: discMeta.appliedDiscountLabel,
        products: g.products,
      };
    })
    .sort((a, b) => {
      if (b.netSaleAmount !== a.netSaleAmount) return b.netSaleAmount - a.netSaleAmount;
      return a.seriesName.localeCompare(b.seriesName);
    });
};

/**
 * Computes extra discount amount and distinguishes Original Discount vs Extra Discount
 * vs Final Net Sale Amount without altering historical invoice discounts.
 */
export const computeExtraDiscountSummary = (params: {
  netSaleAmount: number;
  originalDiscountAmount: number;
  extraDiscountPercent: number;
}): ExtraDiscountCalculationSummary => {
  const origNet = Math.max(0, roundMoney2(params.netSaleAmount));
  const origDisc = Math.max(0, roundMoney2(params.originalDiscountAmount));
  const pct = Math.max(0, Math.min(100, Number(params.extraDiscountPercent) || 0));

  const extraDiscountAmount = roundMoney2(origNet * (pct / 100));
  const totalDiscountAfterAdjustment = roundMoney2(origDisc + extraDiscountAmount);
  const finalNetSaleAmount = Math.max(0, roundMoney2(origNet - extraDiscountAmount));

  return {
    extraDiscountPercent: pct,
    extraDiscountAmount,
    originalDiscountAmount: origDisc,
    totalDiscountAfterAdjustment,
    originalNetSaleAmount: origNet,
    finalNetSaleAmount,
  };
};

export interface ResolvePrintExtraDiscountParams {
  analysis: CustomerSalesAnalysisResult;
  filters: CustomerSalesAnalysisFilter;
  historyList: readonly CustomerExtraDiscountDocument[];
  pendingInputPercent?: number;
}

const isActiveFilterSet = (val?: string): val is string =>
  Boolean(val && val.trim() !== '' && val !== 'all');

const normalizeScopeStr = (val?: string): string =>
  (val || '').trim().toLowerCase().replace(/\s+/g, ' ');

const matchesDocumentLevelScope = (
  adj: CustomerExtraDiscountDocument,
  filters: CustomerSalesAnalysisFilter
): boolean => {
  if (isActiveFilterSet(filters.publisherId) || isActiveFilterSet(filters.publisherName)) {
    const pubIdMatch =
      isActiveFilterSet(filters.publisherId) &&
      adj.publisherId &&
      adj.publisherId === filters.publisherId;
    const pubNameMatch =
      isActiveFilterSet(filters.publisherName) &&
      adj.publisherName &&
      normalizePublisherName(adj.publisherName) === normalizePublisherName(filters.publisherName);
    if (!pubIdMatch && !pubNameMatch) return false;
  }

  if (isActiveFilterSet(filters.seriesId) || isActiveFilterSet(filters.seriesName)) {
    if (isActiveFilterSet(adj.seriesId) || isActiveFilterSet(adj.seriesName)) {
      const serIdMatch =
        isActiveFilterSet(filters.seriesId) &&
        adj.seriesId &&
        adj.seriesId === filters.seriesId;
      const serNameMatch =
        isActiveFilterSet(filters.seriesName) &&
        adj.seriesName &&
        normalizeScopeStr(adj.seriesName) === normalizeScopeStr(filters.seriesName);
      if (!serIdMatch && !serNameMatch) return false;
    }
  }

  if (isActiveFilterSet(filters.targetClass) && isActiveFilterSet(adj.targetClass)) {
    if (normalizeScopeStr(adj.targetClass) !== normalizeScopeStr(filters.targetClass)) {
      return false;
    }
  }

  if (isActiveFilterSet(filters.productId) && isActiveFilterSet(adj.productId)) {
    if (adj.productId !== filters.productId) {
      return false;
    }
  }

  return true;
};

/**
 * Resolves the authoritative Extra Discount summary for printing Customer Product/Series
 * Sales Analysis by combining saved `customerExtraDiscounts` adjustment records that match the
 * active date range, invoices, and Publisher/Series/Class/Product scope, while preserving
 * live preview when an unsaved percentage is typed before saving.
 */
export const resolvePrintExtraDiscountSummary = (
  params: ResolvePrintExtraDiscountParams
): ExtraDiscountCalculationSummary => {
  const { analysis, filters, historyList, pendingInputPercent = 0 } = params;
  const origNet = Math.max(0, roundMoney2(analysis.netSaleAmount));
  const origDisc = Math.max(0, roundMoney2(analysis.originalDiscountAmount));
  const pendingPct = Math.max(0, Math.min(100, Number(pendingInputPercent) || 0));

  if (origNet <= 0 || analysis.totalQuantitySold <= 0) {
    return computeExtraDiscountSummary({
      netSaleAmount: origNet,
      originalDiscountAmount: origDisc,
      extraDiscountPercent: 0,
    });
  }

  const activeProductIds = new Set(
    analysis.productLines.map((line) => line.productId).filter(Boolean)
  );
  const matchedInvoiceSet = new Set(analysis.matchedInvoiceNos || []);
  const seenAdjKeys = new Set<string>();

  const matchedDocs: Array<{
    doc: CustomerExtraDiscountDocument;
    amount: number;
  }> = [];

  const cleanFilterFrom = (filters.fromDate || '').split('T')[0];
  const cleanFilterTo = (filters.toDate || '').split('T')[0];

  for (const adj of historyList || []) {
    const dedupKey = adj.id || adj.adjustmentNo || adj.adjustmentSessionId;
    if (dedupKey) {
      if (seenAdjKeys.has(dedupKey)) continue;
      seenAdjKeys.add(dedupKey);
    }

    // Sub-account isolation: when viewing a specific sub-shop, include only its adjustments
    if (isActiveFilterSet(filters.subAccountId)) {
      if (adj.subAccountId !== filters.subAccountId) continue;
    }

    // Date period overlap check (`[adj.fromDate, adj.toDate]` must intersect `[filters.fromDate, filters.toDate]`)
    const adjFrom = (adj.fromDate || '').split('T')[0];
    const adjTo = (adj.toDate || '').split('T')[0];
    if (cleanFilterFrom && adjTo && adjTo < cleanFilterFrom) continue;
    if (cleanFilterTo && adjFrom && adjFrom > cleanFilterTo) continue;

    // Require invoice overlap whenever both records track matched invoice numbers
    if (
      Array.isArray(adj.matchedInvoiceNos) &&
      adj.matchedInvoiceNos.length > 0 &&
      matchedInvoiceSet.size > 0
    ) {
      const hasInvoiceOverlap = adj.matchedInvoiceNos.some((invNo) =>
        matchedInvoiceSet.has(invNo)
      );
      if (!hasInvoiceOverlap) continue;
    }

    // Attribute extra discount strictly within the currently filtered product/series scope
    let scopedExtraAmt = 0;
    if (Array.isArray(adj.allocations) && adj.allocations.length > 0) {
      const matchingAllocs = adj.allocations.filter((alloc) => {
        if (alloc.productId && activeProductIds.size > 0) {
          return activeProductIds.has(alloc.productId);
        }
        return false;
      });

      if (matchingAllocs.length > 0) {
        scopedExtraAmt = roundMoney2(
          matchingAllocs.reduce((sum, a) => sum + Math.max(0, Number(a.extraDiscountAmount) || 0), 0)
        );
      }
    } else if (matchesDocumentLevelScope(adj, filters)) {
      scopedExtraAmt = Math.max(0, roundMoney2(Number(adj.extraDiscountAmount) || 0));
    }

    if (scopedExtraAmt > 0) {
      matchedDocs.push({ doc: adj, amount: scopedExtraAmt });
    }
  }

  const totalSavedAmountRaw = roundMoney2(
    matchedDocs.reduce((sum, entry) => sum + entry.amount, 0)
  );
  const savedExtraAmount = Math.min(origNet, totalSavedAmountRaw);

  // If no saved adjustment applies to the current scope/date range, use live preview input (or 0)
  if (savedExtraAmount <= 0) {
    return computeExtraDiscountSummary({
      netSaleAmount: origNet,
      originalDiscountAmount: origDisc,
      extraDiscountPercent: pendingPct,
    });
  }

  // Combine saved adjustments + optional unsaved preview discount on remaining net
  const remainingNetAfterSaved = Math.max(0, roundMoney2(origNet - savedExtraAmount));
  const pendingPreviewAmt =
    pendingPct > 0 ? roundMoney2(remainingNetAfterSaved * (pendingPct / 100)) : 0;

  const finalExtraDiscountAmount = Math.min(
    origNet,
    roundMoney2(savedExtraAmount + pendingPreviewAmt)
  );

  let effectiveExtraPercent: number;
  if (
    pendingPct <= 0 &&
    matchedDocs.length === 1 &&
    Math.abs(savedExtraAmount - (Number(matchedDocs[0].doc.extraDiscountAmount) || 0)) <= 0.01 &&
    Math.abs(origNet - (Number(matchedDocs[0].doc.originalNetSaleAmount) || 0)) <= 0.01
  ) {
    // Preserve exact percentage entered when the printed scope matches the saved adjustment 1-to-1
    effectiveExtraPercent = Number(matchedDocs[0].doc.extraDiscountPercent) || 0;
  } else {
    effectiveExtraPercent =
      origNet > 0
        ? Math.round((finalExtraDiscountAmount / origNet) * 10000) / 100
        : 0;
  }

  const totalDiscountAfterAdjustment = roundMoney2(origDisc + finalExtraDiscountAmount);
  const finalNetSaleAmount = Math.max(0, roundMoney2(origNet - finalExtraDiscountAmount));

  return {
    extraDiscountPercent: effectiveExtraPercent,
    extraDiscountAmount: finalExtraDiscountAmount,
    originalDiscountAmount: origDisc,
    totalDiscountAfterAdjustment,
    originalNetSaleAmount: origNet,
    finalNetSaleAmount,
  };
};

/**
 * Proportionally allocates `extraDiscountAmount` across analyzed product lines by their
 * `netSaleAmount` so Publisher & Series Analytics reflect exact reconciliation down to PKR 0.01.
 */
export const allocateExtraDiscountAcrossLines = (
  lines: readonly AnalyzedProductSalesLine[],
  extraDiscountAmount: number
): CustomerExtraDiscountAllocation[] => {
  const targetTotal = Math.max(0, roundMoney2(extraDiscountAmount));
  if (lines.length === 0 || targetTotal <= 0) {
    return lines.map((line) => ({
      productId: line.productId,
      productTitle: line.productTitle,
      sku: line.sku,
      publisherId: line.publisherId,
      publisherName: line.publisherName,
      seriesId: line.seriesId,
      seriesName: line.seriesName,
      targetClass: line.targetClass,
      netQuantity: line.netQuantity,
      grossSaleAmount: line.grossSaleAmount,
      originalDiscountAmount: line.originalDiscountAmount,
      netSaleAmount: line.netSaleAmount,
      extraDiscountAmount: 0,
    }));
  }

  const totalNet = roundMoney2(lines.reduce((s, l) => s + Math.max(0, l.netSaleAmount), 0));
  const allocations: CustomerExtraDiscountAllocation[] = lines.map((line) => {
    const share =
      totalNet > 0
        ? roundMoney2(targetTotal * (Math.max(0, line.netSaleAmount) / totalNet))
        : roundMoney2(targetTotal / lines.length);
    return {
      productId: line.productId,
      productTitle: line.productTitle,
      sku: line.sku,
      publisherId: line.publisherId,
      publisherName: line.publisherName,
      seriesId: line.seriesId,
      seriesName: line.seriesName,
      targetClass: line.targetClass,
      netQuantity: line.netQuantity,
      grossSaleAmount: line.grossSaleAmount,
      originalDiscountAmount: line.originalDiscountAmount,
      netSaleAmount: line.netSaleAmount,
      extraDiscountAmount: share,
    };
  });

  const allocatedSum = roundMoney2(allocations.reduce((s, a) => s + a.extraDiscountAmount, 0));
  const diff = roundMoney2(targetTotal - allocatedSum);
  if (diff !== 0) {
    let targetIdx = allocations.length - 1;
    for (let i = allocations.length - 1; i >= 0; i--) {
      if (allocations[i].netSaleAmount > 0 || allocations[i].extraDiscountAmount > 0) {
        targetIdx = i;
        break;
      }
    }
    allocations[targetIdx].extraDiscountAmount = Math.max(
      0,
      roundMoney2(allocations[targetIdx].extraDiscountAmount + diff)
    );
  }

  return allocations;
};

const escapePrintHtml = (raw: string | number | undefined | null): string =>
  String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const fmtPkrPrint = (amt: number): string =>
  `PKR ${(Number(amt) || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;

export interface CustomerSalesAnalysisPrintParams {
  customerName: string;
  publisherName: string;
  seriesName?: string;
  className?: string;
  productTitle?: string;
  fromDate: string;
  toDate: string;
  printedAtLabel: string;
  analysis: CustomerSalesAnalysisResult;
  discountSummary: ExtraDiscountCalculationSummary;
  isPublisherOnlySummaryMode: boolean;
  seriesRows: readonly SeriesSalesSummaryRow[];
  expandedSeriesNames?: readonly string[];
}

/**
 * Generates clean, self-contained A4 HTML for printing Customer Product / Series Sales Analysis
 * without affecting app navigation, modal layouts, or existing invoice print behavior.
 */
export const buildCustomerSalesAnalysisPrintHtml = (
  params: CustomerSalesAnalysisPrintParams
): string => {
  const {
    customerName,
    publisherName,
    seriesName,
    className,
    productTitle,
    fromDate,
    toDate,
    printedAtLabel,
    analysis,
    discountSummary,
    isPublisherOnlySummaryMode,
    seriesRows,
    expandedSeriesNames = [],
  } = params;

  const expandedSet = new Set(expandedSeriesNames.map((n) => n.toLowerCase()));
  const overallAppliedDisc =
    analysis.appliedDiscountLabel ||
    `${formatDiscountPercentDisplay(
      analysis.grossSaleAmount > 0
        ? Math.round((analysis.originalDiscountAmount / analysis.grossSaleAmount) * 10000) / 100
        : 0
    )}%`;

  let mainTableHtml = '';
  if (isPublisherOnlySummaryMode) {
    const seriesBodyRows = seriesRows
      .map((ser) => {
        const isOpen = expandedSet.has(ser.seriesName.toLowerCase());
        const summaryRow = `
          <tr>
            <td class="bold">${escapePrintHtml(ser.seriesName)}</td>
            <td class="num bold">${ser.totalQuantity.toLocaleString()}</td>
            <td class="num">${escapePrintHtml(fmtPkrPrint(ser.grossSaleAmount))}</td>
            <td class="num amber">${escapePrintHtml(fmtPkrPrint(ser.originalDiscountAmount))}</td>
            <td class="num">${escapePrintHtml(ser.appliedDiscountLabel)}</td>
            <td class="num bold navy">${escapePrintHtml(fmtPkrPrint(ser.netSaleAmount))}</td>
          </tr>
        `;
        if (!isOpen || ser.products.length === 0) {
          return summaryRow;
        }
        const childRows = ser.products
          .map(
            (prod) => `
            <tr class="sub-row">
              <td class="sub-indent">${escapePrintHtml(prod.productTitle)}${
                prod.targetClass ? ` <span class="muted">(${escapePrintHtml(prod.targetClass)})</span>` : ''
              }</td>
              <td class="num">${prod.netQuantity.toLocaleString()}</td>
              <td class="num">${escapePrintHtml(fmtPkrPrint(prod.grossSaleAmount))}</td>
              <td class="num">${escapePrintHtml(fmtPkrPrint(prod.originalDiscountAmount))}</td>
              <td class="num">${escapePrintHtml(prod.appliedDiscountLabel || '0%')}</td>
              <td class="num">${escapePrintHtml(fmtPkrPrint(prod.netSaleAmount))}</td>
            </tr>
          `
          )
          .join('');
        return summaryRow + childRows;
      })
      .join('');

    mainTableHtml = `
      <div class="section-title">Series-Wise Sales Summary</div>
      <table>
        <thead>
          <tr>
            <th>Series / Item</th>
            <th class="num">Total Qty</th>
            <th class="num">Gross Sale</th>
            <th class="num">Original Discount</th>
            <th class="num">Applied Disc %</th>
            <th class="num">Net Sale</th>
          </tr>
        </thead>
        <tbody>
          ${seriesBodyRows}
        </tbody>
      </table>
    `;
  } else {
    const productRows = analysis.productLines
      .map(
        (prod, i) => `
        <tr>
          <td class="center">${i + 1}</td>
          <td class="bold">${escapePrintHtml(prod.productTitle)}</td>
          <td>${escapePrintHtml([prod.seriesName, prod.targetClass].filter(Boolean).join(' • '))}</td>
          <td class="num bold">${prod.netQuantity.toLocaleString()}</td>
          <td class="num">${escapePrintHtml(fmtPkrPrint(prod.grossSaleAmount))}</td>
          <td class="num amber">${escapePrintHtml(fmtPkrPrint(prod.originalDiscountAmount))}</td>
          <td class="num bold">${escapePrintHtml(prod.appliedDiscountLabel || '0%')}</td>
          <td class="num bold navy">${escapePrintHtml(fmtPkrPrint(prod.netSaleAmount))}</td>
        </tr>
      `
      )
      .join('');

    mainTableHtml = `
      <div class="section-title">Product-Wise Sales Breakdown</div>
      <table>
        <thead>
          <tr>
            <th class="center" style="width:28px">#</th>
            <th>Product</th>
            <th>Series / Class</th>
            <th class="num">Quantity</th>
            <th class="num">Gross Sale</th>
            <th class="num">Original Discount</th>
            <th class="num">Applied Disc %</th>
            <th class="num">Net Sale</th>
          </tr>
        </thead>
        <tbody>
          ${productRows}
        </tbody>
      </table>
    `;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Sales Analysis Report - ${escapePrintHtml(customerName)}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 12mm;
    }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      color: #0f172a;
      margin: 0;
      padding: 0;
      font-size: 11px;
      line-height: 1.4;
    }
    .header {
      border-bottom: 2px solid #071F49;
      padding-bottom: 10px;
      margin-bottom: 12px;
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      gap: 12px;
    }
    .brand h1 {
      margin: 0;
      font-size: 19px;
      font-weight: 800;
      color: #071F49;
      letter-spacing: 0.4px;
    }
    .brand p {
      margin: 2px 0 0;
      font-size: 11px;
      color: #475569;
    }
    .meta-right {
      text-align: right;
      font-size: 10px;
      color: #475569;
    }
    .filter-box {
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 8px 10px;
      margin-bottom: 12px;
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 6px 12px;
    }
    .filter-item span.lbl {
      display: block;
      font-size: 9px;
      font-weight: 700;
      text-transform: uppercase;
      color: #64748b;
    }
    .filter-item span.val {
      display: block;
      font-size: 11px;
      font-weight: 700;
      color: #0f172a;
    }
    .section-title {
      font-size: 11px;
      font-weight: 800;
      text-transform: uppercase;
      color: #071F49;
      margin: 10px 0 6px;
      letter-spacing: 0.4px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 12px;
    }
    thead {
      display: table-header-group;
    }
    tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    th, td {
      border: 1px solid #cbd5e1;
      padding: 5px 7px;
      text-align: left;
      vertical-align: top;
    }
    th {
      background: #071F49;
      color: #ffffff;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
    }
    td.num, th.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
    td.center, th.center { text-align: center; }
    td.bold { font-weight: 700; }
    td.navy { color: #071F49; }
    td.amber { color: #b45309; }
    tr.sub-row td {
      background: #f8fafc;
      font-size: 10px;
      color: #334155;
    }
    td.sub-indent { padding-left: 20px; }
    .muted { color: #64748b; font-weight: 400; }
    .totals-grid {
      width: 100%;
      border-collapse: collapse;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .totals-grid th {
      background: #f1f5f9;
      color: #071F49;
      width: 55%;
      text-transform: none;
      font-size: 11px;
    }
    .totals-grid td {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-weight: 700;
      text-align: right;
      font-size: 11.5px;
    }
    .totals-grid tr.highlight th,
    .totals-grid tr.highlight td {
      background: #eff6ff;
      color: #071F49;
      font-weight: 800;
      font-size: 12px;
    }
    .footer-note {
      margin-top: 14px;
      font-size: 9.5px;
      color: #64748b;
      border-top: 1px solid #e2e8f0;
      padding-top: 6px;
      display: flex;
      justify-content: space-between;
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="brand">
      <h1>SADIQ BOOK AGENCY</h1>
      <p>Customer Product / Series Sales Analysis &amp; Extra Discount Statement</p>
    </div>
    <div class="meta-right">
      <div><strong>Printed:</strong> ${escapePrintHtml(printedAtLabel)}</div>
      <div><strong>Invoices Matched:</strong> ${analysis.matchedInvoiceCount}</div>
    </div>
  </div>

  <div class="filter-box">
    <div class="filter-item">
      <span class="lbl">Customer Name</span>
      <span class="val">${escapePrintHtml(customerName)}</span>
    </div>
    <div class="filter-item">
      <span class="lbl">Publisher</span>
      <span class="val">${escapePrintHtml(publisherName)}</span>
    </div>
    <div class="filter-item">
      <span class="lbl">Date Range</span>
      <span class="val">${escapePrintHtml(fromDate)} to ${escapePrintHtml(toDate)}</span>
    </div>
    ${
      seriesName
        ? `<div class="filter-item"><span class="lbl">Selected Series</span><span class="val">${escapePrintHtml(seriesName)}</span></div>`
        : ''
    }
    ${
      className
        ? `<div class="filter-item"><span class="lbl">Selected Class</span><span class="val">${escapePrintHtml(className)}</span></div>`
        : ''
    }
    ${
      productTitle
        ? `<div class="filter-item"><span class="lbl">Selected Product</span><span class="val">${escapePrintHtml(productTitle)}</span></div>`
        : ''
    }
  </div>

  ${mainTableHtml}

  <div class="section-title">Financial Summary &amp; Extra Discount Breakdown</div>
  <table class="totals-grid">
    <tbody>
      <tr>
        <th>Total Quantity Sold</th>
        <td>${analysis.totalQuantitySold.toLocaleString()}</td>
      </tr>
      <tr>
        <th>Gross Sale Amount</th>
        <td>${escapePrintHtml(fmtPkrPrint(analysis.grossSaleAmount))}</td>
      </tr>
      <tr>
        <th>Original Invoice Discount (${escapePrintHtml(overallAppliedDisc)})</th>
        <td>${escapePrintHtml(fmtPkrPrint(discountSummary.originalDiscountAmount))}</td>
      </tr>
      <tr>
        <th>Original Net Sale Amount</th>
        <td>${escapePrintHtml(fmtPkrPrint(discountSummary.originalNetSaleAmount))}</td>
      </tr>
      <tr>
        <th>Extra Discount Percentage</th>
        <td>${escapePrintHtml(formatDiscountPercentDisplay(discountSummary.extraDiscountPercent))}%</td>
      </tr>
      <tr>
        <th>Extra Discount Amount</th>
        <td>${escapePrintHtml(fmtPkrPrint(discountSummary.extraDiscountAmount))}</td>
      </tr>
      <tr>
        <th>Total Discount After Adjustment</th>
        <td>${escapePrintHtml(fmtPkrPrint(discountSummary.totalDiscountAfterAdjustment))}</td>
      </tr>
      <tr class="highlight">
        <th>Final Adjusted Net Amount</th>
        <td>${escapePrintHtml(fmtPkrPrint(discountSummary.finalNetSaleAmount))}</td>
      </tr>
    </tbody>
  </table>

  <div class="footer-note">
    <span>Generated from Sadiq Book Agency Portal</span>
    <span>A4 Format Report</span>
  </div>
</body>
</html>`;
};
