import {
  collection,
  query,
  where,
  getDocs,
  limit,
  orderBy,
  startAfter,
  type QueryDocumentSnapshot,
  type DocumentData,
} from 'firebase/firestore';
import { db } from '../config/firebase';
import type {
  SaleDocument,
  SaleReturnDocument,
  ProductDocument,
  PurchaseDocument,
  PublisherDocument,
  StockBatchDocument,
  CustomerExtraDiscountDocument,
} from '../types/database';
import { getExtraDiscountsInDateRange } from './customerExtraDiscountService';
import {
  normalizePublisherName,
  detectFuzzyDuplicateWarnings,
  computePublisherAnalyticsReportData,
} from '../utils/publisherAnalyticsHelpers';

export { normalizePublisherName, detectFuzzyDuplicateWarnings };

export interface PublisherProductDetailMetrics {
  productId: string;
  productTitle: string;
  sku: string;
  seriesId?: string;
  seriesName?: string;
  targetClass?: string;
  className?: string;
  classRank: number;
  // Current Shop Stock on Hand ("hamare pas kitna para hai")
  stockOnHand: number;
  stockCostValue: number;
  stockRetailValue: number;
  costPrice: number;
  retailPrice: number;
  publisherDiscountPercent?: number;
  // Purchases Inflow in Period
  purchasedQty: number;
  purchasedAmount: number;
  // Sales Performance in Period ("kitan sold howa hai")
  soldQty: number;
  returnedQty: number;
  quantity: number; // Net Sold Units (backward compatible alias)
  grossSales: number;
  returnAmount: number;
  netAmount: number; // Net Sales PKR (backward compatible alias)
  // Financial Hisab (COGS, Profit, Margin)
  costOfGoodsSold: number;
  grossProfit: number;
  grossMarginPercent: number;
}

export interface PublisherSeriesMetrics {
  seriesId?: string;
  seriesName: string;
  totalProductsCount: number;
  publisherDiscountPercent?: number;
  // Current Shop Stock on Hand ("ye series ka mal hamare pas kitna para hai")
  stockQuantity: number;
  stockCostValue: number;
  stockRetailValue: number;
  // Purchases Inflow in Period
  purchasedQuantity: number;
  totalPurchasedAmount: number;
  // Sales Performance in Period ("kitan sold howa hai")
  salesQuantity: number;
  returnedQuantity: number;
  netSalesQuantity: number;
  grossSalesAmount: number;
  returnAmount: number;
  netSales: number;
  // Financial Hisab (COGS, Profit, Margin)
  costOfGoodsSold: number;
  grossProfit: number;
  grossMarginPercent: number;
  // Itemized Single Products under this series (sorted in class sequence PG -> 10th)
  products: PublisherProductDetailMetrics[];
}

export interface PublisherPeriodMetrics {
  publisherName: string;
  // Current Shop Stock on Hand ("kis publisher ka stock hamare pass kitne paiso ka para hai")
  currentStockQuantity: number;
  currentStockCostValue: number;
  currentStockRetailValue: number;
  // Purchases Inflow ("kitna us se purchase kia hai")
  purchasedQuantity: number;
  totalPurchasedAmount: number;
  // Sales Performance ("kitna sell hogaya hai")
  salesQuantity: number;
  grossSalesAmount: number;
  returnedQuantity: number;
  returnAmount: number;
  netSales: number;
  costOfGoodsSold: number;
  grossProfit: number;
  grossMarginPercent: number;
  // Series Breakdown ("publisher ke sat series ka be pata ho... pora hisab ho")
  seriesBreakdown: PublisherSeriesMetrics[];
  // Flat Top Products (backward compatible)
  topProducts: PublisherProductDetailMetrics[];
}

export interface PublisherAnalyticsReport {
  periodName: string;
  startDate: string;
  endDate: string;
  publishers: PublisherPeriodMetrics[];
  summary: {
    totalStockQuantity: number;
    totalStockCostValue: number;
    totalPurchasedQuantity: number;
    totalPurchasedAmount: number;
    totalSalesQuantity: number;
    totalGrossSales: number;
    totalReturnedQuantity: number;
    totalReturnAmount: number;
    totalNetSales: number;
    totalCogs: number;
    totalGrossProfit: number;
    averageMarginPercent: number;
  };
  warnings: string[];
}

// In-Memory Analytics Cache (TTL: 5 minutes)
const analyticsCache = new Map<string, { report: PublisherAnalyticsReport; timestamp: number }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

export const invalidatePublisherAnalyticsCache = (): void => {
  analyticsCache.clear();
};

/**
 * Generates Publisher Stock, Purchases, Sales & Profitability Analytics for any date range.
 * Answers:
 * 1. Current stock on hand in shop & PKR value ("kis publisher ka stock hamare pass kitne paiso ka para hai")
 * 2. Total purchased units and cost ("kitna us se purchase kia hai")
 * 3. Total sold units and net sales ("kitna sell hogaya hai")
 */
export const getPublisherAnalyticsReport = async (
  startDate: string,
  endDate: string,
  periodLabel = 'Custom Period'
): Promise<PublisherAnalyticsReport> => {
  const cacheKey = `${startDate}_${endDate}_${periodLabel}`;
  const cached = analyticsCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached.report;
  }

  if (!db) {
    return {
      periodName: periodLabel,
      startDate,
      endDate,
      publishers: [],
      summary: {
        totalStockQuantity: 0,
        totalStockCostValue: 0,
        totalPurchasedQuantity: 0,
        totalPurchasedAmount: 0,
        totalSalesQuantity: 0,
        totalGrossSales: 0,
        totalReturnedQuantity: 0,
        totalReturnAmount: 0,
        totalNetSales: 0,
        totalCogs: 0,
        totalGrossProfit: 0,
        averageMarginPercent: 0,
      },
      warnings: [],
    };
  }

  const cleanStart = startDate.split('T')[0];
  const cleanEnd = endDate.split('T')[0];
  const cleanEndBound = cleanEnd + '\uf8ff';

  const products: Array<ProductDocument & { id: string }> = [];
  const publishers: Array<PublisherDocument> = [];
  const stockBatches: Array<StockBatchDocument> = [];
  const purchases: Array<PurchaseDocument> = [];
  const sales: Array<SaleDocument> = [];
  const returns: Array<SaleReturnDocument> = [];
  let extraDiscounts: Array<CustomerExtraDiscountDocument> = [];

  // 1. Fetch all products (cursor paginated in batches of 500 to avoid truncation)
  try {
    let lastProdDoc: QueryDocumentSnapshot<DocumentData> | null = null;
    let hasMoreProducts = true;

    while (hasMoreProducts) {
      const constraints: any[] = [orderBy('__name__'), limit(500)];
      if (lastProdDoc) {
        constraints.push(startAfter(lastProdDoc));
      }
      const productsSnap = await getDocs(query(collection(db, 'products'), ...constraints));
      if (productsSnap.empty) break;

      for (const docSnap of productsSnap.docs) {
        const data = docSnap.data() as ProductDocument;
        products.push({ ...data, id: docSnap.id });
      }

      if (productsSnap.docs.length < 500) {
        hasMoreProducts = false;
      } else {
        lastProdDoc = productsSnap.docs[productsSnap.docs.length - 1];
      }
    }
  } catch (err) {
    console.warn('Could not fetch products for publisher analytics:', err);
  }

  // 2. Fetch canonical publishers registry for authoritative publisherId -> name lookup
  try {
    const publishersSnap = await getDocs(collection(db, 'publishers'));
    for (const docSnap of publishersSnap.docs) {
      const data = docSnap.data() as PublisherDocument;
      publishers.push({ ...data, id: docSnap.id });
    }
  } catch (err) {
    console.warn('Could not fetch publishers registry for publisher analytics:', err);
  }

  // 3. Fetch FIFO stock batches (cursor paginated by __name__ like summaryService, keeping remainingQuantity > 0)
  try {
    let lastBatchDoc: QueryDocumentSnapshot<DocumentData> | null = null;
    let hasMoreBatches = true;

    while (hasMoreBatches) {
      const constraints: any[] = [orderBy('__name__'), limit(500)];
      if (lastBatchDoc) {
        constraints.push(startAfter(lastBatchDoc));
      }
      const batchesSnap = await getDocs(query(collection(db, 'stockBatches'), ...constraints));
      if (batchesSnap.empty) break;

      for (const docSnap of batchesSnap.docs) {
        const b = docSnap.data() as StockBatchDocument;
        if ((Number(b.remainingQuantity) || 0) > 0) {
          stockBatches.push({ ...b, id: docSnap.id });
        }
      }

      if (batchesSnap.docs.length < 500) {
        hasMoreBatches = false;
      } else {
        lastBatchDoc = batchesSnap.docs[batchesSnap.docs.length - 1];
      }
    }
  } catch (err) {
    console.warn('Could not fetch stock batches for publisher analytics:', err);
  }

  // 4. Fetch all matching Purchases in the period using cursor pagination (Batches of 500)
  try {
    let lastPurchasesDoc: QueryDocumentSnapshot<DocumentData> | null = null;
    let hasMorePurchases = true;

    while (hasMorePurchases) {
      const purchasesConstraints: any[] = [
        where('purchaseDate', '>=', cleanStart),
        where('purchaseDate', '<=', cleanEndBound),
        orderBy('purchaseDate', 'asc'),
        limit(500),
      ];
      if (lastPurchasesDoc) {
        purchasesConstraints.push(startAfter(lastPurchasesDoc));
      }

      const purchasesSnap = await getDocs(query(collection(db, 'purchases'), ...purchasesConstraints));
      if (purchasesSnap.empty) break;

      for (const docSnap of purchasesSnap.docs) {
        purchases.push(docSnap.data() as PurchaseDocument);
      }

      if (purchasesSnap.docs.length < 500) {
        hasMorePurchases = false;
      } else {
        lastPurchasesDoc = purchasesSnap.docs[purchasesSnap.docs.length - 1];
      }
    }
  } catch (err) {
    console.warn('Could not fetch purchases for publisher analytics:', err);
  }

  // 5. Fetch all matching Sales using cursor pagination (Batches of 500)
  let lastSalesDoc: QueryDocumentSnapshot<DocumentData> | null = null;
  let hasMoreSales = true;

  while (hasMoreSales) {
    const salesConstraints: any[] = [
      where('saleDate', '>=', cleanStart),
      where('saleDate', '<=', cleanEndBound),
      orderBy('saleDate', 'asc'),
      limit(500),
    ];
    if (lastSalesDoc) {
      salesConstraints.push(startAfter(lastSalesDoc));
    }

    const salesSnap = await getDocs(query(collection(db, 'sales'), ...salesConstraints));
    if (salesSnap.empty) break;

    for (const docSnap of salesSnap.docs) {
      sales.push(docSnap.data() as SaleDocument);
    }

    if (salesSnap.docs.length < 500) {
      hasMoreSales = false;
    } else {
      lastSalesDoc = salesSnap.docs[salesSnap.docs.length - 1];
    }
  }

  // 6. Fetch all matching Returns using cursor pagination (Batches of 200)
  let lastReturnsDoc: QueryDocumentSnapshot<DocumentData> | null = null;
  let hasMoreReturns = true;

  while (hasMoreReturns) {
    const returnsConstraints: any[] = [
      where('returnDate', '>=', cleanStart),
      where('returnDate', '<=', cleanEndBound),
      orderBy('returnDate', 'asc'),
      limit(200),
    ];
    if (lastReturnsDoc) {
      returnsConstraints.push(startAfter(lastReturnsDoc));
    }

    const returnsSnap = await getDocs(query(collection(db, 'salesReturns'), ...returnsConstraints));
    if (returnsSnap.empty) break;

    for (const docSnap of returnsSnap.docs) {
      returns.push(docSnap.data() as SaleReturnDocument);
    }

    if (returnsSnap.docs.length < 200) {
      hasMoreReturns = false;
    } else {
      lastReturnsDoc = returnsSnap.docs[returnsSnap.docs.length - 1];
    }
  }

  // 7. Fetch all Customer Extra Discount Adjustments in the period
  extraDiscounts = await getExtraDiscountsInDateRange(cleanStart, cleanEnd);

  const report = computePublisherAnalyticsReportData({
    products,
    publishers,
    stockBatches,
    purchases,
    sales,
    returns,
    extraDiscounts,
    startDate,
    endDate,
    periodLabel,
  });

  analyticsCache.set(cacheKey, { report, timestamp: Date.now() });
  return report;
};
