import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  startAfter,
  where,
  type DocumentData,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { db } from '../config/firebase';
import type {
  CustomerDocument,
  CustomerExtraDiscountAllocation,
  CustomerExtraDiscountDocument,
  CustomerLedgerDocument,
  ProductDocument,
  SaleDocument,
  SaleReturnDocument,
  SaleReturnSummaryDocument,
} from '../types/database';
import { getBusinessTodayYMD } from '../utils/formatters';
import { getProductsByIds } from './productService';
import { getSaleReturnSummariesForInvoices } from './saleHistoryService';
import { logAuditEvent } from './auditService';

export const CUSTOMER_EXTRA_DISCOUNTS_COLLECTION = 'customerExtraDiscounts';
const BATCH_SIZE = 250;
const MAX_BATCHES = 20;

const roundMoney2 = (val: number): number => {
  const num = Number(val) || 0;
  if (!isFinite(num) || isNaN(num)) return 0;
  const res = Math.round((num + Number.EPSILON * Math.max(1, Math.abs(num))) * 100) / 100;
  return res === 0 ? 0 : res;
};

async function fetchAllByCustomerId(
  collectionName: string,
  customerId: string
): Promise<QueryDocumentSnapshot<DocumentData>[]> {
  if (!db || !customerId) return [];
  const docs: QueryDocumentSnapshot<DocumentData>[] = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;

  for (let i = 0; i < MAX_BATCHES; i++) {
    const constraints: any[] = [where('customerId', '==', customerId)];
    if (cursor) constraints.push(startAfter(cursor));
    constraints.push(limit(BATCH_SIZE));

    const snap = await getDocs(query(collection(db, collectionName), ...constraints));
    if (snap.empty) break;
    docs.push(...snap.docs);
    if (snap.docs.length < BATCH_SIZE) break;
    cursor = snap.docs[snap.docs.length - 1];
  }

  return docs;
}

export interface CustomerSalesAnalysisContext {
  sales: SaleDocument[];
  returns: SaleReturnDocument[];
  returnSummaries: Record<string, SaleReturnSummaryDocument>;
  productsCatalog: ProductDocument[];
}

/**
 * Fetches all bounded sales, return records, and referenced catalog products
 * for a single customer without scanning full store collections.
 */
export const fetchCustomerSalesAnalysisContext = async (
  customerId: string
): Promise<CustomerSalesAnalysisContext> => {
  if (!db || !customerId) {
    return { sales: [], returns: [], returnSummaries: {}, productsCatalog: [] };
  }

  const [saleDocs, returnDocs] = await Promise.all([
    fetchAllByCustomerId('sales', customerId),
    fetchAllByCustomerId('salesReturns', customerId),
  ]);

  const sales = saleDocs.map((d) => ({ ...(d.data() as SaleDocument), id: d.id }));
  const returns = returnDocs.map((d) => ({ ...(d.data() as SaleReturnDocument), id: d.id }));

  // Fetch authoritative return summaries only for invoices with return flags if detailed docs are missing
  const detailedInvSet = new Set(
    returns.map((r) => (r.originalInvoiceNo || r.originalSaleId || '').trim()).filter(Boolean)
  );
  const invoicesNeedingSummary = sales
    .filter(
      (s) =>
        (s.returnStatus === 'partial' || (Number(s.totalReturnedAmount) || 0) > 0) &&
        !detailedInvSet.has(s.invoiceNo || s.id)
    )
    .map((s) => s.invoiceNo || s.id);

  const uniqueProductIds = Array.from(
    new Set(
      sales
        .flatMap((s) => (s.items || []).map((it) => it.productId))
        .filter((pid): pid is string => Boolean(pid && pid.trim()))
    )
  );

  const [returnSummaries, productsCatalog] = await Promise.all([
    invoicesNeedingSummary.length > 0
      ? getSaleReturnSummariesForInvoices(invoicesNeedingSummary)
      : Promise.resolve({}),
    uniqueProductIds.length > 0 ? getProductsByIds(uniqueProductIds) : Promise.resolve([]),
  ]);

  return {
    sales,
    returns,
    returnSummaries,
    productsCatalog,
  };
};

/**
 * Fetches Extra Discount adjustment history for a single customer (no composite index required).
 */
export const getCustomerExtraDiscounts = async (
  customerId: string
): Promise<CustomerExtraDiscountDocument[]> => {
  if (!db || !customerId) return [];
  try {
    const docs = await fetchAllByCustomerId(CUSTOMER_EXTRA_DISCOUNTS_COLLECTION, customerId);
    return docs
      .map((d) => ({ ...(d.data() as CustomerExtraDiscountDocument), id: d.id }))
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  } catch (err) {
    console.warn('Could not fetch customer extra discount history:', err);
    return [];
  }
};

/**
 * Fetches all Extra Discount adjustments recorded within [startDate, endDate] by `adjustmentDate`.
 * Used by Financial Reports & Publisher Analytics without requiring composite Firestore indexes.
 */
export const getExtraDiscountsInDateRange = async (
  startDate: string,
  endDate: string
): Promise<CustomerExtraDiscountDocument[]> => {
  if (!db || !startDate || !endDate) return [];

  const cleanStart = startDate.split('T')[0];
  const cleanEndBound = endDate.split('T')[0] + '\uf8ff';
  const results: CustomerExtraDiscountDocument[] = [];

  try {
    let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const constraints: any[] = [
        where('adjustmentDate', '>=', cleanStart),
        where('adjustmentDate', '<=', cleanEndBound),
        orderBy('adjustmentDate', 'asc'),
        limit(500),
      ];
      if (cursor) constraints.push(startAfter(cursor));

      const snap = await getDocs(
        query(collection(db, CUSTOMER_EXTRA_DISCOUNTS_COLLECTION), ...constraints)
      );
      if (snap.empty) break;

      for (const d of snap.docs) {
        results.push({ ...(d.data() as CustomerExtraDiscountDocument), id: d.id });
      }
      if (snap.docs.length < 500) break;
      cursor = snap.docs[snap.docs.length - 1];
    }
  } catch (err) {
    console.warn('Could not fetch extra discount adjustments for period:', err);
  }

  return results;
};

export interface ApplyCustomerExtraDiscountInput {
  adjustmentSessionId: string;
  customerId: string;
  subAccountId?: string;
  subAccountName?: string;
  publisherId?: string;
  publisherName: string;
  seriesId?: string;
  seriesName?: string;
  targetClass?: string;
  productId?: string;
  productTitle?: string;
  fromDate: string;
  toDate: string;
  totalQuantity: number;
  grossSaleAmount: number;
  originalDiscountAmount: number;
  originalNetSaleAmount: number;
  extraDiscountPercent: number;
  extraDiscountAmount: number;
  totalDiscountAfterAdjustment: number;
  finalNetSaleAmount: number;
  matchedInvoiceNos: string[];
  allocations: CustomerExtraDiscountAllocation[];
  adjustmentDate?: string;
  notes?: string;
}

/**
 * Atomically records a Customer Extra Discount adjustment:
 * 1. Idempotency guard via `adjustmentSessionId` prevents duplicate submissions.
 * 2. Writes adjustment record in `customerExtraDiscounts` (Financial Reports & Publisher Analytics source).
 * 3. Writes separate `credit` adjustment entry in `customerLedger` (never `payments`, so Cash/Bank stay untouched).
 * 4. Reduces `customers/{customerId}.currentBalance` atomically (turns negative advance if customer already paid in full).
 * 5. Preserves historical `sales`, stock, COGS, and existing payments untouched.
 */
export const applyCustomerExtraDiscountTransaction = async (
  input: ApplyCustomerExtraDiscountInput,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<{
  adjustment: CustomerExtraDiscountDocument;
  previousBalance: number;
  newBalance: number;
  ledgerEntryId: string;
  wasDuplicateReplay: boolean;
}> => {
  if (!db) throw new Error('Firestore not initialized');
  if (!input.customerId) throw new Error('Customer ID is required');

  const cleanSessionId = (input.adjustmentSessionId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleanSessionId) {
    throw new Error('Adjustment session key is required to prevent duplicates');
  }

  const pct = Number(input.extraDiscountPercent) || 0;
  if (pct <= 0 || pct > 100) {
    throw new Error('Extra discount percentage must be between 0.01% and 100%.');
  }

  const extraAmt = roundMoney2(input.extraDiscountAmount);
  if (!isFinite(extraAmt) || extraAmt <= 0) {
    throw new Error('Calculated extra discount amount must be greater than zero.');
  }

  if ((Number(input.totalQuantity) || 0) <= 0 || (Number(input.originalNetSaleAmount) || 0) <= 0) {
    throw new Error('Cannot apply extra discount without valid matching sales in the selected range.');
  }

  const now = new Date().toISOString();
  const adjustmentDate = (input.adjustmentDate || getBusinessTodayYMD()).split('T')[0];
  const adjustmentNo = `EXD-${adjustmentDate.replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;

  const customerRef = doc(db, 'customers', input.customerId);
  const adjRef = doc(db, CUSTOMER_EXTRA_DISCOUNTS_COLLECTION, cleanSessionId);
  const ledgerRef = doc(db, 'customerLedger', `LEDGER_${cleanSessionId}`);

  let finalAdjustment!: CustomerExtraDiscountDocument;
  let previousBalance = 0;
  let newBalance = 0;
  let wasDuplicateReplay = false;

  await runTransaction(db, async (transaction) => {
    const [existingAdjSnap, custSnap] = await Promise.all([
      transaction.get(adjRef),
      transaction.get(customerRef),
    ]);

    if (!custSnap.exists()) {
      throw new Error(`Customer with ID ${input.customerId} not found.`);
    }

    const custData = custSnap.data() as CustomerDocument;

    if (existingAdjSnap.exists()) {
      const existing = existingAdjSnap.data() as CustomerExtraDiscountDocument;
      finalAdjustment = { ...existing, id: existingAdjSnap.id };
      previousBalance = existing.previousCustomerBalance;
      newBalance = Number(custData.currentBalance) || 0;
      wasDuplicateReplay = true;
      return;
    }

    previousBalance = roundMoney2(Number(custData.currentBalance) || 0);
    newBalance = roundMoney2(previousBalance - extraAmt);

    const customerName = custData.shopName || custData.name;
    const scopeParts = [
      input.publisherName,
      input.seriesName,
      input.targetClass,
      input.productTitle,
    ].filter((v) => Boolean(v && v.trim()));

    const description = `Extra Discount Adjustment (${pct}% on ${scopeParts.join(' • ') || 'Selected Sales'} | ${input.fromDate} to ${input.toDate}) [${adjustmentNo}]${
      input.notes?.trim() ? ` — ${input.notes.trim()}` : ''
    }`;

    const adjustmentDoc: CustomerExtraDiscountDocument = {
      id: cleanSessionId,
      adjustmentNo,
      adjustmentSessionId: cleanSessionId,
      customerId: input.customerId,
      customerName,
      ...(input.subAccountId ? { subAccountId: input.subAccountId } : {}),
      ...(input.subAccountName ? { subAccountName: input.subAccountName } : {}),
      ...(input.publisherId && input.publisherId !== 'all' ? { publisherId: input.publisherId } : {}),
      publisherName: input.publisherName,
      ...(input.seriesId && input.seriesId !== 'all' ? { seriesId: input.seriesId } : {}),
      ...(input.seriesName ? { seriesName: input.seriesName } : {}),
      ...(input.targetClass && input.targetClass !== 'all' ? { targetClass: input.targetClass } : {}),
      ...(input.productId && input.productId !== 'all' ? { productId: input.productId } : {}),
      ...(input.productTitle ? { productTitle: input.productTitle } : {}),
      fromDate: input.fromDate.split('T')[0],
      toDate: input.toDate.split('T')[0],
      totalQuantity: Number(input.totalQuantity) || 0,
      grossSaleAmount: roundMoney2(input.grossSaleAmount),
      originalDiscountAmount: roundMoney2(input.originalDiscountAmount),
      originalNetSaleAmount: roundMoney2(input.originalNetSaleAmount),
      extraDiscountPercent: pct,
      extraDiscountAmount: extraAmt,
      totalDiscountAfterAdjustment: roundMoney2(input.totalDiscountAfterAdjustment),
      finalNetSaleAmount: roundMoney2(input.finalNetSaleAmount),
      previousCustomerBalance: previousBalance,
      newCustomerBalance: newBalance,
      matchedInvoiceNos: Array.from(new Set(input.matchedInvoiceNos || [])),
      allocations: input.allocations || [],
      adjustmentDate,
      ledgerEntryId: ledgerRef.id,
      ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
      createdByUserId: userId,
      createdByEmail: userEmail,
      createdAt: now,
    };

    const ledgerDoc: CustomerLedgerDocument = {
      id: ledgerRef.id,
      customerId: input.customerId,
      customerName,
      entryType: 'credit',
      referenceReceiptNo: adjustmentNo,
      description,
      amount: extraAmt,
      runningBalance: newBalance,
      ...(input.subAccountId ? { subAccountId: input.subAccountId } : {}),
      ...(input.subAccountName ? { subAccountName: input.subAccountName } : {}),
      recordedByUserId: userId,
      recordedByEmail: userEmail,
      date: adjustmentDate,
      createdAt: now,
    };

    transaction.set(adjRef, adjustmentDoc);
    transaction.set(ledgerRef, ledgerDoc);
    transaction.update(customerRef, {
      currentBalance: newBalance,
      updatedAt: now,
    });

    finalAdjustment = adjustmentDoc;
  });

  if (!wasDuplicateReplay) {
    try {
      const { invalidateCustomerCache } = await import('./customerService');
      invalidateCustomerCache();
    } catch {}
    try {
      const { invalidateFinancialReportsCache } = await import('./financialReportService');
      invalidateFinancialReportsCache();
    } catch {}
    try {
      const { invalidatePublisherAnalyticsCache } = await import('./publisherAnalyticsService');
      invalidatePublisherAnalyticsCache();
    } catch {}
    try {
      const { syncCustomerPortal } = await import('./customerPortalService');
      await syncCustomerPortal(input.customerId);
    } catch (portalErr) {
      console.warn('Portal sync notice after extra discount:', portalErr);
    }

    await logAuditEvent(
      'APPLY_CUSTOMER_EXTRA_DISCOUNT',
      CUSTOMER_EXTRA_DISCOUNTS_COLLECTION,
      `Applied ${finalAdjustment.extraDiscountPercent}% Extra Discount (PKR ${finalAdjustment.extraDiscountAmount}) for "${finalAdjustment.customerName}" on ${finalAdjustment.publisherName}${
        finalAdjustment.seriesName ? ` / ${finalAdjustment.seriesName}` : ''
      } [${finalAdjustment.fromDate}..${finalAdjustment.toDate}]. Balance: ${previousBalance} -> ${newBalance}`,
      finalAdjustment.id,
      userId,
      userEmail
    );
  }

  return {
    adjustment: finalAdjustment,
    previousBalance,
    newBalance,
    ledgerEntryId: finalAdjustment.ledgerEntryId || ledgerRef.id,
    wasDuplicateReplay,
  };
};
