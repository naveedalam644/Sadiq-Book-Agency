import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  runTransaction,
  type QueryDocumentSnapshot,
  type DocumentData,
} from 'firebase/firestore';
import { db } from '../config/firebase';
import type {
  SaleDocument,
  SaleReturnDocument,
  SaleReturnItem,
  ReturnItemCondition,
  SaleReturnSummaryDocument,
  SaleReturnSummaryItem,
  PaymentDocument,
  ProductDocument,
  CustomerDocument,
  CustomerLedgerDocument,
  StockMovementDocument,
  CustomerType,
} from '../types/database';
import { logAuditEvent } from './auditService';
import { compareSalesNewestFirst, getBusinessTodayYMD, parseSafeTimestamp } from '../utils/formatters';
import { getSyncedNow, getSyncedNowISO } from '../utils/serverClock';
import { ensureServerClockSynced } from './serverClockSyncService';
import { matchesSaleHistoryFilters } from '../utils/saleHistoryHelpers';
import { updateInventorySummaryDeltas } from './summaryService';
import {
  restoreBatchesInTransaction,
  getOpeningStockBatchId,
  STOCK_BATCHES_COLLECTION,
} from './stockBatchService';
import type { StockBatchDocument } from '../types/database';
import { roundReturnUnitCost } from '../utils/batchReturnHelpers';

export interface SalesHistoryFilters {
  searchTerm?: string;
  startDate?: string;
  endDate?: string;
  customerId?: string;
  customerType?: CustomerType | 'all';
  paymentStatus?: 'all' | 'paid' | 'partial' | 'unpaid';
}

export interface PaginatedSalesHistoryResult {
  sales: SaleDocument[];
  hasMore: boolean;
  nextCursor: QueryDocumentSnapshot<DocumentData> | null;
}

export const SALES_HISTORY_PAGE_SIZE = 20;

/**
 * Fetches bounded and paginated sales history.
 * Cost Protection:
 * - Employs limit(pageSize + 1).
 * - Uses cursor-based pagination (startAfter).
 * - Maximum reads per request: 21.
 */
export const getSalesHistoryPaginated = async (
  filters: SalesHistoryFilters = {},
  cursorDoc: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = SALES_HISTORY_PAGE_SIZE
): Promise<PaginatedSalesHistoryResult> => {
  if (!db) {
    return { sales: [], hasMore: false, nextCursor: null };
  }

  try {
    await ensureServerClockSynced({ maxWaitMs: 800 });
    const nowRefMs = getSyncedNow().getTime();
    const salesRef = collection(db, 'sales');
    const constraints: any[] = [];

    // Apply at most ONE indexed equality filter at the Firestore level so combining
    // Customer Type + Payment Status or filtering Unpaid (which also covers Partial)
    // never fails on a missing composite index.
    if (filters.customerId) {
      constraints.push(where('customerId', '==', filters.customerId));
    } else if (filters.customerType && filters.customerType !== 'all') {
      constraints.push(where('customerType', '==', filters.customerType));
    } else if (filters.paymentStatus === 'paid') {
      constraints.push(where('paymentStatus', '==', 'paid'));
    }

    // Default order by createdAt DESC
    constraints.push(orderBy('createdAt', 'desc'));

    const hasFilterPaymentStatus = Boolean(filters.paymentStatus && filters.paymentStatus !== 'all');
    const hasFilterCustomerType = Boolean(!filters.customerId && filters.customerType && filters.customerType !== 'all');
    const needsInMemoryFilterForStatusOrCombo =
      Boolean(filters.customerId && hasFilterPaymentStatus) ||
      Boolean(hasFilterCustomerType && hasFilterPaymentStatus) ||
      filters.paymentStatus === 'unpaid' ||
      filters.paymentStatus === 'partial';

    const hasInMemoryFilters = Boolean(
      (filters.searchTerm && filters.searchTerm.trim()) ||
      filters.startDate ||
      filters.endDate ||
      needsInMemoryFilterForStatusOrCombo
    );
    const term = filters.searchTerm?.trim().toLowerCase() || '';

    const matchesSearchCriteria = (s: SaleDocument): boolean =>
      matchesSaleHistoryFilters(s, filters);

    // When text/date/combined filters are applied client-side, scan forward in bounded batches
    // so older Sub-Shop/customer/unpaid/date-range invoices are reliably found.
    const batchSize = hasInMemoryFilters ? Math.max(pageSize * 4, 100) : (pageSize + 1);
    const maxBatches = term ? 30 : hasInMemoryFilters ? 50 : 1;

    const collectedSales: SaleDocument[] = [];
    const collectedIds = new Set<string>();
    let lastKeptDocSnap: QueryDocumentSnapshot<DocumentData> | null = null;

    // Fast O(1) direct invoice lookup on first page when query resembles an invoice number
    // so even very old invoices beyond the batch scan window are always found cleanly.
    if (!cursorDoc && term && /^(?:inv[- ]?)?(\d{8}[- ]?\d+|\d+)$/i.test(term)) {
      const normalizedCandidates = new Set<string>();
      const rawUpper = filters.searchTerm!.trim().toUpperCase().replace(/\s+/g, '-');
      normalizedCandidates.add(rawUpper);
      const datedMatch = rawUpper.match(/^(?:INV-)?(\d{8})-(\d{1,4})$/);
      if (datedMatch) {
        normalizedCandidates.add(`INV-${datedMatch[1]}-${datedMatch[2].padStart(4, '0')}`);
      } else {
        const seqMatch = rawUpper.match(/^(?:INV-)?(\d+)$/);
        if (seqMatch) {
          normalizedCandidates.add(`INV-${seqMatch[1]}`);
          normalizedCandidates.add(`INV-${seqMatch[1].padStart(2, '0')}`);
        }
      }

      const candidateSnaps = await Promise.all(
        Array.from(normalizedCandidates).map((cand) => getDoc(doc(db!, 'sales', cand)))
      );
      for (const snap of candidateSnaps) {
        if (snap.exists()) {
          const data = snap.data() as any;
          let normalizedCreatedAt = data.createdAt;
          if (data.createdAt?.toDate) {
            normalizedCreatedAt = data.createdAt.toDate().toISOString();
          } else if (typeof data.createdAt !== 'string') {
            normalizedCreatedAt = new Date(parseSafeTimestamp(data.createdAt)).toISOString();
          }
          let normalizedServerCreatedAt = data.serverCreatedAt;
          if (data.serverCreatedAt?.toDate) {
            normalizedServerCreatedAt = data.serverCreatedAt.toDate().toISOString();
          } else if (data.serverCreatedAt && typeof data.serverCreatedAt !== 'string') {
            normalizedServerCreatedAt = new Date(parseSafeTimestamp(data.serverCreatedAt)).toISOString();
          }
          const directSale: SaleDocument = {
            ...data,
            id: snap.id,
            createdAt: normalizedCreatedAt,
            ...(normalizedServerCreatedAt ? { serverCreatedAt: normalizedServerCreatedAt } : {}),
          };
          if (matchesSearchCriteria(directSale) && !collectedIds.has(directSale.id)) {
            collectedIds.add(directSale.id);
            collectedSales.push(directSale);
          }
        }
      }
    }

    let scanCursor = cursorDoc;
    let hasMore = false;
    let nextCursor: QueryDocumentSnapshot<DocumentData> | null = null;

    let activeConstraints = constraints;
    let activeHasInMemory = hasInMemoryFilters;
    let activeBatchSize = batchSize;
    let activeMaxBatches = maxBatches;
    let usedIndexFallback = false;

    for (let batch = 0; batch < activeMaxBatches; batch++) {
      const batchConstraints = [...activeConstraints];
      if (scanCursor) {
        batchConstraints.push(startAfter(scanCursor));
      }
      batchConstraints.push(limit(activeBatchSize));

      const q = query(salesRef, ...batchConstraints);
      let snap;
      try {
        snap = await getDocs(q);
      } catch (queryErr: any) {
        const isMissingIndex =
          queryErr?.code === 'failed-precondition' ||
          /index/i.test(String(queryErr?.message || ''));

        if (!usedIndexFallback && isMissingIndex && activeConstraints.length > 1) {
          // Live Firestore project may not have the composite index deployed;
          // fall back seamlessly to single-field orderBy('createdAt', 'desc') + in-memory AND filter.
          usedIndexFallback = true;
          activeConstraints = [orderBy('createdAt', 'desc')];
          activeHasInMemory = true;
          activeBatchSize = Math.max(pageSize * 4, 100);
          activeMaxBatches = 50;
          scanCursor = cursorDoc;
          batch = -1;
          continue;
        }
        throw queryErr;
      }

      if (snap.empty) {
        hasMore = false;
        nextCursor = null;
        break;
      }

      const rawDocs = snap.docs;
      const mappedSales: Array<{ docSnap: QueryDocumentSnapshot<DocumentData>; sale: SaleDocument }> = rawDocs.map((d) => {
        const data = (d as any).data({ serverTimestamps: 'estimate' }) as any;
        let normalizedCreatedAt = data.createdAt;
        if (data.createdAt?.toDate) {
          normalizedCreatedAt = data.createdAt.toDate().toISOString();
        } else if (typeof data.createdAt !== 'string') {
          normalizedCreatedAt = new Date(parseSafeTimestamp(data.createdAt)).toISOString();
        }
        let normalizedServerCreatedAt = data.serverCreatedAt;
        if (data.serverCreatedAt?.toDate) {
          normalizedServerCreatedAt = data.serverCreatedAt.toDate().toISOString();
        } else if (data.serverCreatedAt && typeof data.serverCreatedAt !== 'string') {
          normalizedServerCreatedAt = new Date(parseSafeTimestamp(data.serverCreatedAt)).toISOString();
        }
        return {
          docSnap: d,
          sale: {
            ...data,
            id: d.id,
            createdAt: normalizedCreatedAt,
            ...(normalizedServerCreatedAt ? { serverCreatedAt: normalizedServerCreatedAt } : {}),
          } as SaleDocument,
        };
      });

      if (!activeHasInMemory) {
        hasMore = rawDocs.length > pageSize;
        const pageItems = hasMore ? mappedSales.slice(0, pageSize) : mappedSales;
        for (const item of pageItems) {
          const k = item.sale.id || item.sale.invoiceNo;
          if (!collectedIds.has(k)) {
            collectedIds.add(k);
            collectedSales.push(item.sale);
          }
        }
        const onlyFutureAnomaliesOnFirstPage =
          !cursorDoc &&
          collectedSales.length > 0 &&
          collectedSales.every(
            (s) => !parseSafeTimestamp(s.serverCreatedAt) && parseSafeTimestamp(s.createdAt) > nowRefMs + 5 * 60_000
          );

        if (onlyFutureAnomaliesOnFirstPage && hasMore && batch < 3 && pageItems.length > 0) {
          scanCursor = pageItems[pageItems.length - 1].docSnap;
          continue;
        }

        nextCursor = hasMore && pageItems.length > 0 ? pageItems[pageItems.length - 1].docSnap : null;
        break;
      }

      let reachedLimitInBatch = false;
      for (const item of mappedSales) {
        const s = item.sale;
        if (!matchesSearchCriteria(s)) continue;
        if (collectedIds.has(s.id)) continue;

        if (collectedSales.length >= pageSize) {
          reachedLimitInBatch = true;
          break;
        }
        collectedIds.add(s.id);
        collectedSales.push(s);
        lastKeptDocSnap = item.docSnap;
      }

      if (reachedLimitInBatch) {
        hasMore = true;
        nextCursor = lastKeptDocSnap;
        break;
      }

      if (rawDocs.length < activeBatchSize) {
        hasMore = false;
        nextCursor = null;
        break;
      }

      scanCursor = rawDocs[rawDocs.length - 1];
      hasMore = batch === activeMaxBatches - 1;
      nextCursor = hasMore ? scanCursor : null;
    }

    // Deterministic descending sort: newest valid createdAt first; future-clock anomalies placed after current invoices
    collectedSales.sort((a, b) => compareSalesNewestFirst(a, b, nowRefMs));

    return {
      sales: collectedSales,
      hasMore,
      nextCursor,
    };
  } catch (err) {
    console.error('Error fetching sales history:', err);
    return { sales: [], hasMore: false, nextCursor: null };
  }
};

/**
 * Retrieves a single sale document by exact invoice number.
 * O(1) direct document read: Costs exactly 1 Firestore read.
 */
export const getSaleByInvoiceNo = async (invoiceNo: string): Promise<SaleDocument | null> => {
  if (!db || !invoiceNo.trim()) return null;

  try {
    const docRef = doc(db, 'sales', invoiceNo.trim());
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    const data = (snap as any).data({ serverTimestamps: 'estimate' }) as any;
    let normalizedServerCreatedAt = data.serverCreatedAt;
    if (data.serverCreatedAt?.toDate) {
      normalizedServerCreatedAt = data.serverCreatedAt.toDate().toISOString();
    } else if (data.serverCreatedAt && typeof data.serverCreatedAt !== 'string') {
      normalizedServerCreatedAt = new Date(parseSafeTimestamp(data.serverCreatedAt)).toISOString();
    }
    return {
      ...(data as SaleDocument),
      id: snap.id,
      ...(normalizedServerCreatedAt ? { serverCreatedAt: normalizedServerCreatedAt } : {}),
    };
  } catch (err) {
    console.error(`Error fetching sale ${invoiceNo}:`, err);
    return null;
  }
};

/**
 * Retrieves all sales returns executed for a given sale invoice.
 */
export const getSaleReturnsForSale = async (originalInvoiceNo: string): Promise<SaleReturnDocument[]> => {
  if (!db || !originalInvoiceNo.trim()) return [];

  try {
    const q = query(
      collection(db, 'salesReturns'),
      where('originalInvoiceNo', '==', originalInvoiceNo.trim()),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      ...(d.data() as SaleReturnDocument),
      id: d.id,
    }));
  } catch (err) {
    console.error(`Error fetching returns for sale ${originalInvoiceNo}:`, err);
    return [];
  }
};

/**
 * Retrieves the authoritative transactional return summary for a sale invoice.
 * Exact 1 Firestore document read.
 */
export const getSaleReturnSummary = async (
  invoiceNo: string
): Promise<SaleReturnSummaryDocument | null> => {
  if (!db || !invoiceNo.trim()) return null;

  try {
    const docRef = doc(db, 'saleReturnSummaries', invoiceNo.trim());
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    return snap.data() as SaleReturnSummaryDocument;
  } catch (err) {
    console.error(`Error fetching return summary for sale ${invoiceNo}:`, err);
    return null;
  }
};

/**
 * Batch-fetches authoritative return summaries for a list of invoice numbers.
 * Supports up to 30 items per query chunk, returning a lookup map of summaries.
 */
export const getSaleReturnSummariesForInvoices = async (
  invoiceNos: string[]
): Promise<Record<string, SaleReturnSummaryDocument>> => {
  if (!db || !invoiceNos || invoiceNos.length === 0) return {};

  const result: Record<string, SaleReturnSummaryDocument> = {};
  const uniqueInvoices = Array.from(new Set(invoiceNos.map((n) => n.trim()).filter(Boolean)));
  if (uniqueInvoices.length === 0) return {};

  const chunkSize = 30;
  for (let i = 0; i < uniqueInvoices.length; i += chunkSize) {
    const chunk = uniqueInvoices.slice(i, i + chunkSize);
    try {
      const q = query(
        collection(db, 'saleReturnSummaries'),
        where('invoiceNo', 'in', chunk)
      );
      const snap = await getDocs(q);
      for (const d of snap.docs) {
        const data = d.data() as SaleReturnSummaryDocument;
        result[data.invoiceNo] = data;
      }
    } catch (err) {
      console.warn('Failed to fetch return summaries chunk:', err);
    }
  }

  return result;
};

export interface ProcessReturnItemInput {
  productId: string;
  quantity: number;
  condition?: ReturnItemCondition; // 'saleable' (restocked) | 'damaged' (not restocked)
}

export interface ProcessReturnInput {
  originalInvoiceNo: string;
  items: ProcessReturnItemInput[];
  refundMethod: 'cash' | 'credit_deduction';
  reason: string;
  returnDate?: string;
  idempotencyKey?: string; // Optional client idempotency key to prevent accidental double-submits
}

/**
 * Processes a Sales Return atomically using a Firestore Transaction.
 * Concurrency & Integrity Invariants (Hardened Fix 1 & Fix 4):
 * 1. Transactional Mutual Exclusion: Authoritative per-sale return summary (`saleReturnSummaries/{invoiceNo}`)
 *    is locked and read INSIDE the transaction. Concurrent attempts conflict or retry safely.
 * 2. Over-Return Prevention: `requestedQty + previouslyReturnedQty <= soldQty` validated inside transaction.
 * 3. Original Sale Immutability: Original sale invoice is never updated or deleted.
 * 4. Cash Outflow Voucher (Fix 4): Cash refunds atomically create a payment voucher with `targetType: 'sales_refund'`.
 * 5. Automatic Inventory Restocking (Phase 4): Saleable returned items automatically increase product stock.
 *    Damaged / unsaleable returned items are NOT added to saleable stock.
 * 6. Khata Adjustment (Phase 3): Customer debt balance reduced; customer advances / credit notes recorded if balance <= 0.
 */
export const processSaleReturnTransaction = async (
  input: ProcessReturnInput,
  operatorUserId = 'system',
  operatorEmail = 'cashier@sadiqbookagency.com'
): Promise<SaleReturnDocument> => {
  if (!db) throw new Error('Firestore is not initialized.');

  const originalSale = await getSaleByInvoiceNo(input.originalInvoiceNo);
  if (!originalSale) {
    throw new Error(`Original sale invoice "${input.originalInvoiceNo}" not found.`);
  }

  // Validate Khata Adjustment eligibility
  if (input.refundMethod === 'credit_deduction' && !originalSale.customerId) {
    throw new Error(
      `Cannot adjust Khata: Original sale "${input.originalInvoiceNo}" has no registered customer account (walk-in cash sale). Please select Cash Refund.`
    );
  }

  // Pre-filter positive requested quantities
  const activeReturnRequests = input.items.filter((item) => item.quantity > 0);
  if (activeReturnRequests.length === 0) {
    throw new Error('No valid items selected for return.');
  }

  // Ensure all requested products belong to original invoice
  for (const retItem of activeReturnRequests) {
    const origItem = originalSale.items.find((i) => i.productId === retItem.productId);
    if (!origItem) {
      throw new Error(`Product ${retItem.productId} was not part of original invoice ${input.originalInvoiceNo}.`);
    }
  }

  await ensureServerClockSynced({ maxWaitMs: 1000 });
  const returnDate = (input.returnDate || getBusinessTodayYMD()).split('T')[0];
  const dateObj = getSyncedNow();
  const ymd = getBusinessTodayYMD(dateObj);
  const [yStr, mStr, dStr] = ymd.split('-');
  const yy = yStr.slice(-2);
  const mm = mStr;
  const dd = dStr;
  const randomHex = input.idempotencyKey || Math.random().toString(16).slice(2, 8).toUpperCase();
  const returnNo = `RET-${yy}${mm}${dd}-${randomHex}`;

  const returnDocRef = doc(db, 'salesReturns', returnNo);
  const summaryRef = doc(db, 'saleReturnSummaries', originalSale.invoiceNo);

  let finalSaleReturnDoc: SaleReturnDocument | null = null;
  let totalStockQtyDelta = 0;
  let totalStockValueDelta = 0;

  // Run Atomic Firestore Transaction
  await runTransaction(db, async (txn) => {
    // ---------------------------------------------------------------------------------
    // STEP 1: TRANSACTIONAL READ PHASE
    // ---------------------------------------------------------------------------------

    // 1.1 Read Authoritative Per-Sale Return Summary (Tracks cumulative returns transactionally)
    const summarySnap = await txn.get(summaryRef);
    const authoritativeReturnedMap = new Map<string, number>();
    let existingSummary: SaleReturnSummaryDocument | null = null;

    if (summarySnap.exists()) {
      existingSummary = summarySnap.data() as SaleReturnSummaryDocument;
      for (const item of existingSummary.returnedItems) {
        authoritativeReturnedMap.set(item.productId, item.totalReturnedQuantity);
      }
    }

    // 1.1b Read Original Sale Document in Transaction (authoritative latest items & batchesDepleted)
    const saleRef = doc(db, 'sales', originalSale.id);
    const saleSnap = await txn.get(saleRef);
    const liveSale: SaleDocument = saleSnap.exists()
      ? ({ ...(saleSnap.data() as SaleDocument), id: saleSnap.id })
      : originalSale;

    // 1.2 Check idempotency: if this exact returnNo was already committed, fail-safe or return
    const existingReturnSnap = await txn.get(returnDocRef);
    if (existingReturnSnap.exists()) {
      finalSaleReturnDoc = existingReturnSnap.data() as SaleReturnDocument;
      return;
    }

    // 1.3 Transactional Validation: Verify requested return quantities against authoritative balance
    const returnItemsResolved: SaleReturnItem[] = [];
    let totalRefund = 0;
    let stockQtyDelta = 0;
    let stockValueDelta = 0;

    for (const retItem of activeReturnRequests) {
      const originalItem = liveSale.items.find((i) => i.productId === retItem.productId);
      if (!originalItem) {
        throw new Error(`Product ${retItem.productId} was not found on live invoice ${liveSale.invoiceNo}.`);
      }
      const previouslyReturned = authoritativeReturnedMap.get(retItem.productId) || 0;
      const remainingEligible = originalItem.quantity - previouslyReturned;

      if (retItem.quantity > remainingEligible) {
        throw new Error(
          `Cannot return ${retItem.quantity} units of "${originalItem.productName}". Only ${remainingEligible} eligible (Sold: ${originalItem.quantity}, Already Returned: ${previouslyReturned}).`
        );
      }

      const condition: ReturnItemCondition = retItem.condition || 'saleable';
      const unitRefund = originalItem.effectivePrice;
      const lineRefund = Math.round(unitRefund * retItem.quantity * 100) / 100;
      totalRefund += lineRefund;

      const rawItemCost = (originalItem as { costPrice?: number }).costPrice;
      const unitCost =
        typeof rawItemCost === 'number' && Number.isFinite(rawItemCost) ? rawItemCost : 0;

      // Only saleable items are added back to saleable inventory and summary deltas
      if (condition === 'saleable') {
        stockQtyDelta += retItem.quantity;
      }

      returnItemsResolved.push({
        productId: originalItem.productId,
        productName: originalItem.productName,
        publisherName: originalItem.publisherName || 'Unknown',
        originalCostPrice: unitCost,
        quantity: retItem.quantity,
        condition,
        refundUnitPrice: unitRefund,
        refundLineTotal: lineRefund,
      });
    }

    totalRefund = Math.round(totalRefund * 100) / 100;

    // 1.4 Read customer document if refundMethod === 'credit_deduction'
    let customerDocSnap = null;
    let customerRef = null;

    if (liveSale.customerId && input.refundMethod === 'credit_deduction') {
      customerRef = doc(db, 'customers', liveSale.customerId);
      customerDocSnap = await txn.get(customerRef);
      if (!customerDocSnap.exists()) {
        throw new Error(`Customer "${liveSale.customerId}" record not found.`);
      }
    }

    // 1.5 Read product documents ONLY for saleable items to restock
    const saleableReturnItems = returnItemsResolved.filter((item) => item.condition === 'saleable');
    const productRefsAndSnaps = await Promise.all(
      saleableReturnItems.map(async (item) => {
        const pRef = doc(db, 'products', item.productId);
        const pSnap = await txn.get(pRef);
        return { ref: pRef, snap: pSnap, returnItem: item };
      })
    );

    // 1.6 Read stock batch documents for saleable items (for transactional FIFO restoration)
    const batchSnapshots: Map<string, StockBatchDocument> = new Map();
    for (const retItem of saleableReturnItems) {
      const origItem = liveSale.items.find((i) => i.productId === retItem.productId);
      if (origItem?.batchesDepleted && origItem.batchesDepleted.length > 0) {
        for (const dep of origItem.batchesDepleted) {
          if (!batchSnapshots.has(dep.batchId)) {
            const bRef = doc(db, STOCK_BATCHES_COLLECTION, dep.batchId);
            const bSnap = await txn.get(bRef);
            if (bSnap.exists()) {
              batchSnapshots.set(dep.batchId, bSnap.data() as StockBatchDocument);
            }
          }
        }
      }
      const openBatchId = getOpeningStockBatchId(retItem.productId);
      if (!batchSnapshots.has(openBatchId)) {
        const openRef = doc(db, STOCK_BATCHES_COLLECTION, openBatchId);
        const openSnap = await txn.get(openRef);
        if (openSnap.exists()) {
          batchSnapshots.set(openBatchId, openSnap.data() as StockBatchDocument);
        }
      }
    }

    // ---------------------------------------------------------------------------------
    // STEP 2: TRANSACTIONAL WRITE PHASE
    // ---------------------------------------------------------------------------------

    // 2.1 Update Authoritative Per-Sale Return Summary
    const updatedReturnedItems: SaleReturnSummaryItem[] = [];
    const allProductIds = new Set([
      ...authoritativeReturnedMap.keys(),
      ...returnItemsResolved.map((i) => i.productId),
    ]);

    for (const pId of allProductIds) {
      const prevQty = authoritativeReturnedMap.get(pId) || 0;
      const addedQty = returnItemsResolved.find((i) => i.productId === pId)?.quantity || 0;
      updatedReturnedItems.push({
        productId: pId,
        totalReturnedQuantity: prevQty + addedQty,
      });
    }

    const updatedSummary: SaleReturnSummaryDocument = {
      id: originalSale.invoiceNo,
      invoiceNo: originalSale.invoiceNo,
      returnedItems: updatedReturnedItems,
      totalRefundedAmount: Math.round(((existingSummary?.totalRefundedAmount || 0) + totalRefund) * 100) / 100,
      returnCount: (existingSummary?.returnCount || 0) + 1,
      lastReturnNo: returnNo,
      updatedAt: getSyncedNowISO(),
      createdAt: existingSummary?.createdAt || getSyncedNowISO(),
    };
    txn.set(summaryRef, updatedSummary);

    // 2.1b Update Original Sale Document with Return Indicators & Audit Linkage
    const totalReturnedAmt = updatedSummary.totalRefundedAmount;
    const isFullReturn =
      totalReturnedAmt >= liveSale.grandTotal ||
      liveSale.items.every((item) => {
        const retQty =
          updatedReturnedItems.find((r) => r.productId === item.productId)?.totalReturnedQuantity || 0;
        return retQty >= item.quantity;
      });

    if (saleSnap.exists()) {
      txn.update(saleRef, {
        returnStatus: isFullReturn ? 'full' : 'partial',
        totalReturnedAmount: totalReturnedAmt,
        lastReturnNo: returnNo,
        returnedAt: getSyncedNowISO(),
        updatedAt: getSyncedNowISO(),
      });
    }

    // 2.2 Restore FIFO Batches FIRST (so verified restored cost updates SaleReturnItem.originalCostPrice accurately)
    const nowIso = getSyncedNowISO();
    for (const retItem of saleableReturnItems) {
      const origItem = liveSale.items.find((i) => i.productId === retItem.productId);
      const previouslyReturnedQty = authoritativeReturnedMap.get(retItem.productId) || 0;
      const maxInvoiceEligibleQty = origItem ? Math.max(0, origItem.quantity - previouslyReturnedQty) : 0;
      const rawItemCost = (origItem as { costPrice?: number } | undefined)?.costPrice;
      const verifiedCost =
        typeof rawItemCost === 'number' && Number.isFinite(rawItemCost) ? rawItemCost : Number.NaN;

      const restoredVal = restoreBatchesInTransaction(
        txn,
        retItem.productId,
        retItem.quantity,
        origItem?.batchesDepleted,
        verifiedCost,
        nowIso,
        batchSnapshots,
        returnNo,
        {
          previouslyReturnedQty,
          maxInvoiceEligibleQty,
          verifiedItemCostPrice:
            typeof rawItemCost === 'number' && Number.isFinite(rawItemCost) ? rawItemCost : undefined,
          originalSaleId: liveSale.id,
          originalInvoiceNo: liveSale.invoiceNo,
          originalSaleDate: liveSale.saleDate,
          returnNo,
          productTitle: origItem?.productName || retItem.productName,
          mrp: origItem?.originalPrice ?? origItem?.mrp ?? origItem?.unitPrice,
        }
      );

      if (retItem.quantity > 0) {
        retItem.originalCostPrice = roundReturnUnitCost(restoredVal / retItem.quantity);
      }
      stockValueDelta += restoredVal;
    }

    // 2.3 Create SaleReturn Document (after FIFO cost resolution)
    const saleReturnDoc: SaleReturnDocument = {
      id: returnNo,
      returnNo,
      originalSaleId: liveSale.id,
      originalInvoiceNo: liveSale.invoiceNo,
      customerId: liveSale.customerId,
      customerName: liveSale.customerName,
      items: returnItemsResolved,
      productIds: Array.from(new Set(returnItemsResolved.map((i) => i.productId))),
      totalRefundAmount: totalRefund,
      refundMethod: input.refundMethod,
      reason: input.reason.trim() || 'Customer return',
      processedByUserId: operatorUserId,
      processedByEmail: operatorEmail,
      returnDate,
      createdAt: nowIso,
    };
    txn.set(returnDocRef, saleReturnDoc);

    // 2.3b Restock Product Inventory & Write Stock Movements (ONLY for Saleable Items)
    for (const { ref: pRef, snap: pSnap, returnItem } of productRefsAndSnaps) {
      if (pSnap.exists()) {
        const pData = pSnap.data() as ProductDocument;
        const currentStock = Number(pData.currentStock) || 0;
        const newStock = currentStock + returnItem.quantity;
        const isLow = newStock <= (pData.lowStockThreshold || 5);

        txn.update(pRef, {
          currentStock: newStock,
          isLowStock: isLow,
          lastReturnNo: returnNo, // Audit linkage matching security rules
          updatedAt: nowIso,
        });

        // Stock Movement audit entry
        const movementRef = doc(collection(db, 'stockMovements'));
        const movement: StockMovementDocument = {
          id: movementRef.id,
          productId: returnItem.productId,
          productName: returnItem.productName,
          movementType: 'in',
          quantity: returnItem.quantity,
          previousStock: currentStock,
          newStock,
          reason: 'customer_return',
          referenceDocId: returnNo,
          recordedByUserId: operatorUserId,
          createdAt: nowIso,
        };
        txn.set(movementRef, movement);
      }
    }

    // 2.4 Credit Deduction: Adjust Customer Balance & Ledger
    if (customerRef && customerDocSnap) {
      const custData = customerDocSnap.data() as CustomerDocument;
      const prevBal = Number(custData.currentBalance) || 0;
      const newBal = Math.round((prevBal - totalRefund) * 100) / 100; // Credit deduction decreases customer debt (negative = advance)

      txn.update(customerRef, {
        currentBalance: newBal,
        lastReturnNo: returnNo,
        updatedAt: new Date().toISOString(),
      });

      // Customer Ledger entry (Credit decreases debt)
      const ledgerRef = doc(collection(db, 'customerLedger'));
      const ledgerEntry: CustomerLedgerDocument = {
        id: ledgerRef.id,
        customerId: originalSale.customerId!,
        customerName: custData.name,
        date: returnDate,
        entryType: 'credit', // Credit reduces customer debt
        amount: totalRefund,
        runningBalance: newBal,
        description: `Sales Return Khata Adjustment for Invoice ${originalSale.invoiceNo}`,
        referenceInvoiceNo: originalSale.invoiceNo,
        referenceReceiptNo: returnNo,
        recordedByUserId: operatorUserId,
        createdAt: new Date().toISOString(),
      };
      txn.set(ledgerRef, ledgerEntry);
    }

    // 2.5 Cash Refund: Generate Outflow Payment Voucher
    if (input.refundMethod === 'cash') {
      const refundPayRef = doc(db, 'payments', `REF_${returnNo}`);
      const refundPaymentDoc: PaymentDocument = {
        id: `REF_${returnNo}`,
        receiptNo: `VOUCHER-${returnNo}`,
        targetType: 'sales_refund',
        referenceId: originalSale.invoiceNo,
        partyName: originalSale.customerName,
        amount: totalRefund,
        paymentMode: 'cash',
        transactionReference: returnNo,
        receivedByUserId: operatorUserId,
        paymentDate: returnDate,
        notes: `Cash Refund for Return ${returnNo} (Invoice #${originalSale.invoiceNo}): ${input.reason.trim() || 'Customer return'}`,
        createdAt: new Date().toISOString(),
      };
      txn.set(refundPayRef, refundPaymentDoc);
    }

    finalSaleReturnDoc = saleReturnDoc;
    totalStockQtyDelta = stockQtyDelta;
    totalStockValueDelta = Math.round(stockValueDelta * 100) / 100;
  });

  const committedReturnDoc = finalSaleReturnDoc as SaleReturnDocument | null;
  if (!committedReturnDoc) {
    throw new Error('Return transaction completed but document was not created.');
  }

  // Update Inventory Summary deltas asynchronously
  if (totalStockQtyDelta > 0) {
    updateInventorySummaryDeltas({
      stockQtyDelta: totalStockQtyDelta,
      stockValueDelta: totalStockValueDelta,
    }).catch((err) => {
      console.warn('Failed to update background inventory summary delta:', err);
    });
  }

  logAuditEvent(
    'SALES_RETURN',
    'salesReturns',
    `Processed return ${committedReturnDoc.returnNo} for invoice ${originalSale.invoiceNo}: Refund PKR ${committedReturnDoc.totalRefundAmount}`,
    committedReturnDoc.returnNo,
    operatorUserId,
    operatorEmail
  ).catch((err) => {
    console.warn('Failed to log sales return audit event:', err);
  });

  // Automatically synchronize customer portal if return was for registered customer
  if (originalSale.customerId) {
    try {
      const { syncCustomerPortal } = await import('./customerPortalService');
      syncCustomerPortal(originalSale.customerId).catch((err) =>
        console.warn('Customer portal sync error after return:', err)
      );
    } catch {
      // Graceful fallback
    }
  }

  return committedReturnDoc;
};
