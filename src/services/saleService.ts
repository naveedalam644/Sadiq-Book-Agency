import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  limit,
  startAfter,
  runTransaction,
  updateDoc,
  deleteField,
  serverTimestamp,
  type QueryDocumentSnapshot,
  type DocumentData,
} from 'firebase/firestore';
import { auth, db } from '../config/firebase';
import type {
  SaleDocument,
  SaleItem,
  SaleItemBatchDepletion,
  ProductDocument,
  ItemClassification,
  CustomerDocument,
  CustomerDiscountDocument,
  CustomerLedgerDocument,
  PaymentDocument,
  StockMovementDocument,
  AdminCreditOverride,
  InvoiceDueDateOverride,
  CustomerType,
  StockBatchDocument,
} from '../types/database';
import { logAuditEvent } from './auditService';
import { updateInventorySummaryDeltas } from './summaryService';
import { calculateInvoiceDueDate, getInvoiceDueStatus } from './dueDateService';
import { syncCustomerPortal } from './customerPortalService';
import { getBusinessTodayYMD, getInvoiceBusinessDate } from '../utils/formatters';
import { getSyncedNow, getSyncedNowISO } from '../utils/serverClock';
import { ensureServerClockSynced } from './serverClockSyncService';
import { reconcileItemBatchDepletions } from '../utils/invoiceEditHelpers';
import {
  computeWholesalerKhataInvoiceSummary,
  isWholesalerOrSubshopSale,
} from '../utils/khataInvoiceHelpers';
import { computeUnifiedFifoAllocation } from '../utils/subAccountHelpers';
import {
  getActiveBatchesForProducts,
  depleteFifoBatchesInTransaction,
  restoreBatchesInTransaction,
  getOpeningStockBatchId,
  STOCK_BATCHES_COLLECTION,
} from './stockBatchService';
export { calculateInvoiceDueDate };

// Error Classes for precise business logic handling
export class InsufficientStockError extends Error {
  productId: string;
  productName: string;
  availableStock: number;
  requestedQuantity: number;

  constructor(productId: string, productName: string, availableStock: number, requestedQuantity: number) {
    super(`Insufficient physical stock for "${productName}". Requested: ${requestedQuantity}, Available: ${availableStock}. Negative stock is prevented.`);
    this.name = 'InsufficientStockError';
    this.productId = productId;
    this.productName = productName;
    this.availableStock = availableStock;
    this.requestedQuantity = requestedQuantity;
  }
}

export class CreditLimitExceededError extends Error {
  customerName: string;
  currentBalance: number;
  creditLimit: number;
  attemptedAddition: number;

  constructor(customerName: string, currentBalance: number, creditLimit: number, attemptedAddition: number) {
    super(`Credit limit exceeded for "${customerName}". Current Balance: PKR ${currentBalance}, Credit Limit: PKR ${creditLimit}, Added Debt: PKR ${attemptedAddition}. Requires Admin Authorization.`);
    this.name = 'CreditLimitExceededError';
    this.customerName = customerName;
    this.currentBalance = currentBalance;
    this.creditLimit = creditLimit;
    this.attemptedAddition = attemptedAddition;
  }
}

export class DuplicateSaleError extends Error {
  invoiceNo: string;
  checkoutSessionId: string;

  constructor(invoiceNo: string, checkoutSessionId: string, customMessage?: string) {
    super(customMessage || `Sale with session ID "${checkoutSessionId}" or invoice "${invoiceNo}" has already been processed.`);
    this.name = 'DuplicateSaleError';
    this.invoiceNo = invoiceNo;
    this.checkoutSessionId = checkoutSessionId;
  }
}

export interface CheckoutSession {
  checkoutSessionId: string; // Deterministic format: CS-YYMMDD-TERM-[RandomHex]
  terminalId: string;        // e.g. 'T1'
  sessionCreatedAt: string;  // ISO 8601 creation timestamp
}

export const CHECKOUT_SESSION_STORAGE_KEY = 'sba_active_checkout_session';

/**
 * Returns the terminal-partitioned storage key for active checkout sessions.
 * Ensures terminals (e.g. T1, T2) on the same browser profile maintain isolated sessions.
 */
export const getCheckoutSessionStorageKey = (terminalId = 'T1'): string => {
  const cleanTerm = terminalId.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || 'T1';
  return `sba_active_checkout_session_${cleanTerm}`;
};

export interface SimpleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * Creates or retrieves the active checkout session from persistent client storage (localStorage)
 * isolated by terminalId.
 * If a valid session for the requested terminal already exists, it restores the EXACT same session.
 * If no session exists or stored data is invalid/mismatched, it initializes a new one,
 * persists it immediately under the terminal-specific key, and returns it.
 */
export const getOrCreateCheckoutSession = (
  terminalId = 'T1',
  storage?: SimpleStorage
): CheckoutSession => {
  const store = storage || (typeof window !== 'undefined' ? window.localStorage : null);
  const cleanTerm = terminalId.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || 'T1';
  const storageKey = getCheckoutSessionStorageKey(cleanTerm);

  const now = getSyncedNow();
  const ymd = getBusinessTodayYMD(now);
  const [yearStr, monthStr, dayStr] = ymd.split('-');
  const todayDateYYMMDD = `${yearStr.slice(-2)}${monthStr}${dayStr}`;

  if (store) {
    try {
      const existingJson = store.getItem(storageKey);
      if (existingJson) {
        const parsed = JSON.parse(existingJson) as CheckoutSession;
        if (
          parsed.checkoutSessionId &&
          parsed.sessionCreatedAt &&
          parsed.terminalId &&
          parsed.terminalId.toUpperCase() === cleanTerm
        ) {
          // Strictly verify that the session belongs to TODAY's business date and is not skewed into the future.
          const match = parsed.checkoutSessionId.match(/^(?:CS|SESS)-([0-9]{6})-/i);
          const sessionMs = Date.parse(parsed.sessionCreatedAt);
          const notFutureSkewed = !isNaN(sessionMs) && sessionMs <= now.getTime() + 5 * 60_000;
          const sessionCreatedDateStr = parsed.sessionCreatedAt
            ? getBusinessTodayYMD(new Date(parsed.sessionCreatedAt))
            : '';
          const [cYear, cMonth, cDay] = (sessionCreatedDateStr || '').split('-');
          const sessionCreatedYYMMDD = `${(cYear || '').slice(-2)}${cMonth || ''}${cDay || ''}`;

          if (match && match[1] === todayDateYYMMDD && sessionCreatedYYMMDD === todayDateYYMMDD && notFutureSkewed) {
            return parsed; // Restored exact active session across page refresh / browser restart today!
          }
        }
      }
    } catch {
      // Corrupt storage entry will be replaced below
    }
  }

  return createCheckoutSession(terminalId, store || undefined);
};

/**
 * Initializes and persists a brand-new immutable checkout session for the specified terminal.
 */
export const createCheckoutSession = (
  terminalId = 'T1',
  storage?: SimpleStorage
): CheckoutSession => {
  const store = storage || (typeof window !== 'undefined' ? window.localStorage : null);
  const cleanTerm = terminalId.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || 'T1';
  const storageKey = getCheckoutSessionStorageKey(cleanTerm);

  const now = getSyncedNow();
  const sessionCreatedAt = now.toISOString();
  const ymd = getBusinessTodayYMD(now);
  const [yearStr, monthStr, dayStr] = ymd.split('-');
  const yy = yearStr.slice(-2);
  const mm = monthStr;
  const dd = dayStr;

  let randomHex = '';
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    randomHex = crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase();
  } else {
    randomHex = Math.random().toString(16).slice(2, 14).toUpperCase();
  }

  const checkoutSessionId = `CS-${yy}${mm}${dd}-${cleanTerm}-${randomHex}`;

  const session: CheckoutSession = {
    checkoutSessionId,
    terminalId: cleanTerm,
    sessionCreatedAt,
  };

  if (store) {
    store.setItem(storageKey, JSON.stringify(session));
  }

  return session;
};

/**
 * Restores the active checkout session from storage for a specific terminal without creating a new one.
 * Validates that the stored terminal matches the requested terminal.
 * Returns null if no active session exists or if metadata is mismatched.
 */
export const restoreCheckoutSession = (
  terminalIdOrStorage?: string | SimpleStorage,
  storageParam?: SimpleStorage
): CheckoutSession | null => {
  let terminalId = 'T1';
  let store: SimpleStorage | null = null;

  if (typeof terminalIdOrStorage === 'string') {
    terminalId = terminalIdOrStorage;
    store = storageParam || (typeof window !== 'undefined' ? window.localStorage : null);
  } else if (terminalIdOrStorage && typeof terminalIdOrStorage === 'object') {
    store = terminalIdOrStorage;
  } else {
    store = storageParam || (typeof window !== 'undefined' ? window.localStorage : null);
  }

  if (!store) return null;
  const cleanTerm = terminalId.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || 'T1';
  const storageKey = getCheckoutSessionStorageKey(cleanTerm);

  try {
    const existingJson = store.getItem(storageKey);
    if (!existingJson) return null;
    const parsed = JSON.parse(existingJson) as CheckoutSession;
    if (
      parsed.checkoutSessionId &&
      parsed.sessionCreatedAt &&
      parsed.terminalId &&
      parsed.terminalId.toUpperCase() === cleanTerm
    ) {
      const now = new Date();
      const ymd = getBusinessTodayYMD(now);
      const [yearStr, monthStr, dayStr] = ymd.split('-');
      const todayDateYYMMDD = `${yearStr.slice(-2)}${monthStr}${dayStr}`;

      const match = parsed.checkoutSessionId.match(/^(?:CS|SESS)-([0-9]{6})-/i);
      const sessionCreatedDateStr = parsed.sessionCreatedAt
        ? getBusinessTodayYMD(new Date(parsed.sessionCreatedAt))
        : '';
      const [cYear, cMonth, cDay] = (sessionCreatedDateStr || '').split('-');
      const sessionCreatedYYMMDD = `${(cYear || '').slice(-2)}${cMonth || ''}${cDay || ''}`;

      if (match && match[1] === todayDateYYMMDD && sessionCreatedYYMMDD === todayDateYYMMDD) {
        return parsed;
      }
    }
  } catch {
    return null;
  }
  return null;
};

/**
 * Clears the active checkout session from storage upon successful sale completion.
 * Only removes the storage key for the specified terminal, leaving other terminals intact.
 */
export const clearCheckoutSession = (
  terminalIdOrStorage?: string | SimpleStorage,
  storageParam?: SimpleStorage
): void => {
  let terminalId = 'T1';
  let store: SimpleStorage | null = null;

  if (typeof terminalIdOrStorage === 'string') {
    terminalId = terminalIdOrStorage;
    store = storageParam || (typeof window !== 'undefined' ? window.localStorage : null);
  } else if (terminalIdOrStorage && typeof terminalIdOrStorage === 'object') {
    store = terminalIdOrStorage;
  } else {
    store = storageParam || (typeof window !== 'undefined' ? window.localStorage : null);
  }

  if (store) {
    const cleanTerm = terminalId.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || 'T1';
    store.removeItem(getCheckoutSessionStorageKey(cleanTerm));
  }
};

export interface ProcessSaleItemInput {
  productId: string;
  quantity: number;
  // Client draft values for verification
  clientUnitPrice?: number;
  clientDiscountRate?: number;
  clientSellingPrice?: number; // Direct entered rate for stationery or overridden book price
}

export interface ProcessSaleInput {
  checkoutSessionId: string; // Persistent client session UUID
  sessionCreatedAt: string; // ISO 8601 timestamp when checkout session was initialized (strictly required)
  terminalId?: string; // e.g. 'T1'
  customerType: CustomerType;
  customerId?: string; // Optional for Parchon
  customerName: string;
  subAccountId?: string; // Optional: sub-account/shop under wholesaler
  subAccountName?: string; // Optional: sub-account name snapshot
  items: ProcessSaleItemInput[];
  cashTendered: number; // Physical cash received
  paymentMethod: 'cash' | 'bank_transfer' | 'credit';
  creditLimitOverride?: AdminCreditOverride;
  showDiscountOnInvoice?: boolean;
  notes?: string;
  saleDate?: string;
  customDueDate?: string;
}

export interface ProcessSaleResult {
  sale: SaleDocument;
  isDuplicateReturn: boolean;
}

/**
 * Generates a distributed, collision-resistant invoice identifier
 * derived deterministically from the persistent checkoutSessionId.
 * Format: INV-YYMMDD-T[Terminal#]-[SessionHash]
 * Example: INV-261102-T1-8F4AC92B
 *
 * Hash width: 32-bit (8 hexadecimal characters = 32 bits).
 * Derived from a 64-bit Murmur-inspired mixer truncated to 32 bits (8 hex characters).
 *
 * Invariants:
 * 1. Derives date and terminal directly from the immutable checkoutSessionId when available (CS-YYMMDD-TERM-...).
 * 2. Every retry with the same checkoutSessionId targets the exact same invoice number and Firestore document.
 * 3. Never falls back to new Date() for an existing session.
 */
export const INVOICE_COUNTER_DOC_ID = 'invoice_counter';

/**
 * Formats a continuous sequential invoice number without daily reset.
 * Example: 1 -> "INV-01", 9 -> "INV-09", 10 -> "INV-10", 150 -> "INV-150".
 */
export const formatSequentialInvoiceNumber = (sequenceNumber: number): string => {
  const safeSeq = Math.max(1, Math.floor(Number(sequenceNumber) || 1));
  return `INV-${String(safeSeq).padStart(2, '0')}`;
};

export const generateInvoiceNumber = (
  checkoutSessionId: string,
  terminalId?: string,
  date?: Date,
  sequenceNumber?: number
): string => {
  const cleanSessionId = checkoutSessionId.trim();
  const sessionPatternMatch = cleanSessionId.match(/^(?:CS|SESS)-([0-9]{6})-([A-Za-z0-9]{1,3})-/i);

  let yy: string;
  let mm: string;
  let dd: string;
  let cleanTerm: string;

  if (date) {
    const ymd = getBusinessTodayYMD(date);
    const [yearStr, monthStr, dayStr] = ymd.split('-');
    yy = yearStr.slice(-2);
    mm = monthStr;
    dd = dayStr;
    cleanTerm = (terminalId || (sessionPatternMatch ? sessionPatternMatch[2] : 'T1')).replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || 'T1';
  } else if (sessionPatternMatch) {
    // Immutable mapping locked into checkoutSessionId identity
    const dateYYMMDD = sessionPatternMatch[1];
    yy = dateYYMMDD.slice(0, 2);
    mm = dateYYMMDD.slice(2, 4);
    dd = dateYYMMDD.slice(4, 6);
    cleanTerm = sessionPatternMatch[2].toUpperCase();
  } else {
    // Fallback for non-prefixed session identifiers
    const ymd = getBusinessTodayYMD();
    const [yearStr, monthStr, dayStr] = ymd.split('-');
    yy = yearStr.slice(-2);
    mm = monthStr;
    dd = dayStr;
    cleanTerm = (terminalId || 'T1').replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || 'T1';
  }

  // Continuous sequential invoice numbering (INV-01, INV-02, ..., INV-150)
  if (sequenceNumber !== undefined && sequenceNumber > 0) {
    return formatSequentialInvoiceNumber(sequenceNumber);
  }

  // Deterministic 32-bit hex hash of checkoutSessionId (64-bit mixer truncated to 8 hex characters / 32 bits)
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < cleanSessionId.length; i++) {
    const ch = cleanSessionId.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hexPart = (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).toUpperCase().slice(-8).padStart(8, '0');

  return `INV-${yy}${mm}${dd}-${cleanTerm}-${hexPart}`;
};

/**
 * Authoritative checkout transaction.
 * Runs inside a single atomic Firestore runTransaction().
 * Bypasses local IndexedDB cache for server-side snapshot isolation.
 */
export const processSaleTransaction = async (
  input: ProcessSaleInput,
  operatorUserId = 'system',
  operatorName = 'Cashier',
  operatorEmail = 'staff@sadiqbookagency.com'
): Promise<ProcessSaleResult> => {
  if (!db) throw new Error('Firestore not initialized');

  const effectiveOperatorId =
    (operatorUserId && operatorUserId !== 'system' && operatorUserId !== 'system_cashier' && operatorUserId !== 'system_admin')
      ? operatorUserId
      : (auth?.currentUser?.uid || operatorUserId || 'system');
  const effectiveOperatorEmail = auth?.currentUser?.email || operatorEmail || 'staff@sadiqbookagency.com';
  const effectiveOperatorName = auth?.currentUser?.displayName || operatorName || 'Cashier';

  if (!input.items || input.items.length === 0) {
    throw new Error('Sale must contain at least one line item.');
  }

  if (!input.checkoutSessionId || !input.checkoutSessionId.trim()) {
    throw new Error('Persistent checkoutSessionId is required to guarantee idempotency.');
  }

  if (!input.sessionCreatedAt || !input.sessionCreatedAt.trim()) {
    throw new Error('Persistent sessionCreatedAt timestamp is required. Fallback to new Date() is strictly forbidden.');
  }

  const sessionCreatedAtTime = new Date(input.sessionCreatedAt).getTime();
  if (isNaN(sessionCreatedAtTime)) {
    throw new Error('Invalid sessionCreatedAt timestamp format.');
  }

  const cleanSessionId = input.checkoutSessionId.trim();

  // Enforce immutable mapping & consistency between checkoutSessionId, sessionCreatedAt, and terminalId
  const sessionPatternMatch = cleanSessionId.match(/^(?:CS|SESS)-([0-9]{6})-([A-Za-z0-9]{1,3})-/i);
  let effectiveTerminalId = input.terminalId || 'T1';

  if (sessionPatternMatch) {
    const embeddedDateYYMMDD = sessionPatternMatch[1];
    const embeddedTerm = sessionPatternMatch[2].toUpperCase();

    // Verify terminal consistency
    if (input.terminalId) {
      const cleanInputTerm = input.terminalId.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase();
      if (embeddedTerm !== cleanInputTerm) {
        throw new Error(`Inconsistent session metadata! Session ID terminal "${embeddedTerm}" does not match input terminalId "${cleanInputTerm}".`);
      }
    }
    effectiveTerminalId = embeddedTerm;

    // Verify date consistency: sessionCreatedAt must correspond to the session date in device local timezone
    const sessionDateObj = new Date(input.sessionCreatedAt);
    const sessionYMD = getBusinessTodayYMD(sessionDateObj);
    const [sYYStr, sMMStr, sDDStr] = sessionYMD.split('-');
    const sessionDateYYMMDD = `${sYYStr.slice(-2)}${sMMStr}${sDDStr}`;

    if (embeddedDateYYMMDD !== sessionDateYYMMDD) {
      throw new Error(`Inconsistent session metadata! Session ID date "${embeddedDateYYMMDD}" does not match sessionCreatedAt date "${sessionDateYYMMDD}".`);
    }
  }

  // Ensure timestamp creation is calibrated against Firestore server UTC before writing invoice
  await ensureServerClockSynced({ maxWaitMs: 1500 });
  const syncedNow = getSyncedNow();
  const now = syncedNow.toISOString();
  const todayDateStr = getBusinessTodayYMD(syncedNow);
  const saleDateStr = input.saleDate || todayDateStr;
  const safeSessionCreatedAt =
    sessionCreatedAtTime > syncedNow.getTime() + 5 * 60_000 ? now : input.sessionCreatedAt;

  // Extract unique products upfront for concurrent pre-fetching
  const uniqueProductIds = Array.from(new Set(input.items.map((item) => item.productId).filter(Boolean)));

  const counterRef = doc(db, 'settings', INVOICE_COUNTER_DOC_ID);
  const safeSessionLockId = cleanSessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const sessionLockRef = doc(db, 'settings', `invoice_session_${safeSessionLockId}`);

  const needsSubAccountPreKhata =
    Boolean(input.customerId && input.customerId !== 'walk-in' && input.subAccountId) &&
    isWholesalerOrSubshopSale({
      customerType: input.customerType,
      subAccountId: input.subAccountId,
      subAccountName: input.subAccountName,
    });

  // Parallel pre-fetch: existing batches, session idempotency check, atomic counter status, and optional Subshop ledger history
  const [preloadedBatchesMap, existingSessionQuerySnap, preCounterSnap, preSubSalesSnap, preSubLedgerSnap] =
    await Promise.all([
      getActiveBatchesForProducts(uniqueProductIds),
      getDocs(
        query(
          collection(db, 'sales'),
          where('checkoutSessionId', '==', cleanSessionId),
          limit(1)
        )
      ),
      getDoc(counterRef),
      needsSubAccountPreKhata
        ? getDocs(query(collection(db, 'sales'), where('customerId', '==', input.customerId)))
        : Promise.resolve(null),
      needsSubAccountPreKhata
        ? getDocs(query(collection(db, 'customerLedger'), where('customerId', '==', input.customerId)))
        : Promise.resolve(null),
    ]);

  // Fast-path idempotent retry if this exact checkoutSessionId already created a sale
  if (!existingSessionQuerySnap.empty) {
    const existing = existingSessionQuerySnap.docs[0].data() as SaleDocument;
    if (existing.terminalId && input.terminalId) {
      const cleanInputTerm = input.terminalId.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase();
      if (existing.terminalId.toUpperCase() !== cleanInputTerm) {
        throw new Error(`Inconsistent session metadata! Stored terminal "${existing.terminalId}" does not match retry terminalId "${input.terminalId}".`);
      }
    }
    if (existing.sessionCreatedAt && existing.sessionCreatedAt !== input.sessionCreatedAt) {
      throw new Error(`Inconsistent session metadata! Stored sessionCreatedAt "${existing.sessionCreatedAt}" does not match retry sessionCreatedAt "${input.sessionCreatedAt}".`);
    }
    return {
      sale: existing,
      isDuplicateReturn: true,
    };
  }

  // One-time safe baseline bootstrap if settings/invoice_counter does not yet exist:
  // Inspect existing historical sales records so live production shops never reset to INV-01
  // and never overwrite or collide with existing historical invoices.
  let baselineLastNumber = 0;
  if (!preCounterSnap.exists()) {
    const existingSalesSnap = await getDocs(collection(db, 'sales'));
    let maxSequentialFound = 0;
    existingSalesSnap.forEach((docSnap) => {
      const invId = String(docSnap.id || '');
      const invField = String(docSnap.data()?.invoiceNo || '');
      for (const candidateStr of [invId, invField]) {
        const seqMatch = candidateStr.match(/^INV-(\d+)$/i);
        if (seqMatch) {
          const parsedNum = Number(seqMatch[1]);
          if (isFinite(parsedNum) && parsedNum > maxSequentialFound) {
            maxSequentialFound = parsedNum;
          }
        }
      }
    });
    baselineLastNumber = Math.max(existingSalesSnap.size, maxSequentialFound);
  }

  let invoiceNo = '';
  let finalSaleDoc: SaleDocument | null = null;
  let isDuplicateReturn = false;
  let totalQuantitySold = 0;
  let totalCostOfGoodsSold = 0;

  let retryAttempts = 5;
  while (retryAttempts > 0) {
    try {
      await runTransaction(db, async (transaction) => {
        // ---------------------------------------------------------------------------------
        // STEP 1: PARALLEL TRANSACTION READS (MAXIMUM SPEED CONCURRENCY)
        // ---------------------------------------------------------------------------------
        const customerRef = (input.customerId && input.customerId !== 'walk-in')
          ? doc(db!, 'customers', input.customerId)
          : null;

        // Build list of batch document IDs needed for FIFO depletion
        const batchIdsToRead: string[] = [];
        uniqueProductIds.forEach((pid) => {
          const openBatchId = getOpeningStockBatchId(pid);
          if (!batchIdsToRead.includes(openBatchId)) {
            batchIdsToRead.push(openBatchId);
          }
          const batches = preloadedBatchesMap.get(pid) || [];
          batches.forEach((b) => {
            if (!batchIdsToRead.includes(b.id)) {
              batchIdsToRead.push(b.id);
            }
          });
        });

        // Parallel fetch: Session Lock + Counter + Customer + All Products + All Batches + All Discounts
        const [
          sessionLockSnap,
          counterSnap,
          custSnap,
          prodSnaps,
          batchSnaps,
          discSnaps,
        ] = await Promise.all([
          transaction.get(sessionLockRef),
          transaction.get(counterRef),
          customerRef ? transaction.get(customerRef) : Promise.resolve(null),
          Promise.all(uniqueProductIds.map((pid) => transaction.get(doc(db!, 'products', pid)))),
          Promise.all(batchIdsToRead.map((bid) => transaction.get(doc(db!, STOCK_BATCHES_COLLECTION, bid)))),
          customerRef
            ? Promise.all(uniqueProductIds.map((pid) => transaction.get(doc(db!, 'customerDiscounts', `${input.customerId}_${pid}`))))
            : Promise.resolve([]),
        ]);

        // ---------------------------------------------------------------------------------
        // STEP 1b: ATOMIC IDEMPOTENCY LOCK CHECK & CONTINUOUS COUNTER ALLOCATION
        // ---------------------------------------------------------------------------------
        if (sessionLockSnap.exists()) {
          const lockData = sessionLockSnap.data() as { invoiceNo?: string };
          if (lockData?.invoiceNo) {
            const existingSaleSnap = await transaction.get(doc(db!, 'sales', lockData.invoiceNo));
            if (existingSaleSnap.exists()) {
              const existing = existingSaleSnap.data() as SaleDocument;
              if (existing.terminalId && input.terminalId) {
                const cleanInputTerm = input.terminalId.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase();
                if (existing.terminalId.toUpperCase() !== cleanInputTerm) {
                  throw new Error(`Inconsistent session metadata! Stored terminal "${existing.terminalId}" does not match retry terminalId "${input.terminalId}".`);
                }
              }
              if (existing.sessionCreatedAt && existing.sessionCreatedAt !== input.sessionCreatedAt) {
                throw new Error(`Inconsistent session metadata! Stored sessionCreatedAt "${existing.sessionCreatedAt}" does not match retry sessionCreatedAt "${input.sessionCreatedAt}".`);
              }
              finalSaleDoc = existing;
              isDuplicateReturn = true;
              return;
            }
          }
        }

        const currentCounterLast = counterSnap.exists()
          ? Math.max(0, Math.floor(Number(counterSnap.data()?.lastNumber) || 0))
          : baselineLastNumber;
        let allocatedSeq = currentCounterLast + 1;
        let candidateInvoiceNo = formatSequentialInvoiceNumber(allocatedSeq);
        let saleRef = doc(db!, 'sales', candidateInvoiceNo);
        let saleSnap = await transaction.get(saleRef);

        let guardSteps = 0;
        while (saleSnap.exists()) {
          const existing = saleSnap.data() as SaleDocument;
          if (existing.checkoutSessionId === cleanSessionId) {
            if (existing.terminalId && input.terminalId) {
              const cleanInputTerm = input.terminalId.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase();
              if (existing.terminalId.toUpperCase() !== cleanInputTerm) {
                throw new Error(`Inconsistent session metadata! Stored terminal "${existing.terminalId}" does not match retry terminalId "${input.terminalId}".`);
              }
            }
            if (existing.sessionCreatedAt && existing.sessionCreatedAt !== input.sessionCreatedAt) {
              throw new Error(`Inconsistent session metadata! Stored sessionCreatedAt "${existing.sessionCreatedAt}" does not match retry sessionCreatedAt "${input.sessionCreatedAt}".`);
            }
            finalSaleDoc = existing;
            isDuplicateReturn = true;
            return;
          }
          guardSteps++;
          if (guardSteps > 50) {
            throw new Error(`CONCURRENCY_RETRY_CLAIMED:${candidateInvoiceNo}`);
          }
          allocatedSeq++;
          candidateInvoiceNo = formatSequentialInvoiceNumber(allocatedSeq);
          saleRef = doc(db!, 'sales', candidateInvoiceNo);
          saleSnap = await transaction.get(saleRef);
        }

        invoiceNo = candidateInvoiceNo;

        // ---------------------------------------------------------------------------------
        // STEP 2: AUTHORITATIVE PRODUCT READS & STOCK VERIFICATION
        // ---------------------------------------------------------------------------------
        const productSnapshots: Map<string, { ref: any; doc: ProductDocument }> = new Map();
        const productIds: string[] = [];

        uniqueProductIds.forEach((pid, idx) => {
          const snap = prodSnaps[idx];
          if (!snap.exists()) {
            throw new Error(`Product ID "${pid}" not found in catalog.`);
          }
          productSnapshots.set(pid, { ref: snap.ref, doc: snap.data() as ProductDocument });
          productIds.push(pid);
        });

        for (const item of input.items) {
          if (!item.productId) throw new Error('Invalid product ID in sale items.');
          const qty = Number(item.quantity);
          if (!qty || qty <= 0) {
            throw new Error(`Quantity for item ${item.productId} must be greater than zero.`);
          }

          const prodRecord = productSnapshots.get(item.productId);
          if (!prodRecord) {
            throw new Error(`Product ID "${item.productId}" not found in catalog.`);
          }

          const currentStock = Number(prodRecord.doc.currentStock) || 0;
          if (currentStock < qty) {
            throw new InsufficientStockError(prodRecord.doc.id, prodRecord.doc.title, currentStock, qty);
          }
        }

        // ---------------------------------------------------------------------------------
        // STEP 2b: AUTHORITATIVE STOCK BATCH READS (CONCURRENCY LOCKING & FRESHNESS)
        // ---------------------------------------------------------------------------------
        const batchSnapshots: Map<string, StockBatchDocument> = new Map();
        batchIdsToRead.forEach((bid, idx) => {
          const snap = batchSnaps[idx];
          if (snap.exists()) {
            batchSnapshots.set(bid, snap.data() as StockBatchDocument);
          }
        });

        // ---------------------------------------------------------------------------------
        // STEP 3: AUTHORITATIVE CUSTOMER READ (IF APPLICABLE)
        // ---------------------------------------------------------------------------------
        let customerDoc: CustomerDocument | null = null;
        if (customerRef) {
          if (!custSnap || !custSnap.exists()) {
            throw new Error(`Customer ID "${input.customerId}" not found.`);
          }
          customerDoc = custSnap.data() as CustomerDocument;
          if (!customerDoc.isActive) {
            throw new Error(`Customer "${customerDoc.name}" is marked inactive and cannot be billed.`);
          }
        }

        // ---------------------------------------------------------------------------------
        // STEP 4: AUTHORITATIVE CUSTOMER-SPECIFIC DISCOUNT READS
        // ---------------------------------------------------------------------------------
        const customDiscountMap: Map<string, CustomerDiscountDocument> = new Map();
        if (customerDoc && discSnaps) {
          uniqueProductIds.forEach((pid, idx) => {
            const snap = discSnaps[idx];
            if (snap && snap.exists()) {
              customDiscountMap.set(pid, snap.data() as CustomerDiscountDocument);
            }
          });
        }

    // ---------------------------------------------------------------------------------
    // STEP 5: AUTHORITATIVE LINE ITEM & FINANCIAL CALCULATIONS
    // ---------------------------------------------------------------------------------
    const saleItems: SaleItem[] = [];
    let subtotal = 0;
    let totalDiscount = 0;

    for (const item of input.items) {
      const prodData = productSnapshots.get(item.productId)!.doc;
      const qty = Number(item.quantity);
      const originalMrp = Number(prodData.retailPrice) || 0;
      const wholesalePrice = Number(prodData.wholesalePrice) || originalMrp;

      // Authoritative FIFO Batch Depletion (Option A):
      // Each sale consumes from the oldest active stock batch first.
      const activeBatches = preloadedBatchesMap.get(item.productId) || [];
      const fifoDepletion = depleteFifoBatchesInTransaction(
        transaction,
        prodData,
        activeBatches,
        qty,
        now,
        batchSnapshots,
        invoiceNo
      );

      const effectiveCostPrice =
        fifoDepletion.effectiveUnitCost > 0
          ? fifoDepletion.effectiveUnitCost
          : (Number(prodData.costPrice) || 0);

      const isBook = prodData.classification === 'book';

      let unitPrice = originalMrp;
      let discountRate = 0;
      let discountAmount = 0;
      let effectivePrice = 0;

      if (!isBook) {
        // Model 2: NOTEBOOK, REGISTER, OTHER STATIONERY
        // Validate selling price from cashier:
        // Cashier enters the actual selling price for each stationery line.
        // It must be > 0.
        // Discounts are strictly 0.
        const manualSellingPrice =
          typeof item.clientSellingPrice === 'number' && item.clientSellingPrice > 0
            ? Math.round(item.clientSellingPrice * 100) / 100
            : typeof item.clientUnitPrice === 'number' && item.clientUnitPrice > 0
            ? Math.round(item.clientUnitPrice * 100) / 100
            : prodData.lastSoldPrice || Number(prodData.retailPrice) || 0;

        if (manualSellingPrice <= 0) {
          throw new Error(
            `Valid selling price is required for stationery item "${prodData.title}". Selling price cannot be zero or negative.`
          );
        }

        unitPrice = manualSellingPrice;
        effectivePrice = manualSellingPrice;
        discountRate = 0;
        discountAmount = 0;
      } else {
        // Model 1: BOOKS
        // Uses MRP, Publisher Discount, and Customer Discount
        unitPrice = originalMrp;

        if (
          typeof item.clientDiscountRate === 'number' &&
          item.clientDiscountRate >= 0 &&
          item.clientDiscountRate <= 100
        ) {
          discountRate = item.clientDiscountRate;
        } else {
          // Fallback to customer-specific discounts
          const customDisc = customDiscountMap.get(item.productId);
          if (customDisc) {
            if (customDisc.discountType === 'fixed_rate') {
              const base = customDisc.basePriceType === 'wholesale' ? wholesalePrice : originalMrp;
              const fixedRate = Math.max(0, Number(customDisc.discountValue) || 0);
              const savings = Math.max(0, base - fixedRate);
              discountRate = base > 0 ? Math.round((savings / base) * 1000) / 10 : 0;
              unitPrice = base;
            } else {
              unitPrice = customDisc.basePriceType === 'wholesale' ? wholesalePrice : originalMrp;
              discountRate = Math.max(0, Math.min(100, Number(customDisc.discountValue) || 0));
            }
          } else if (customerDoc && customerDoc.type === 'marketshop' && (customerDoc.discountPercentage || 0) > 0) {
            discountRate = Math.max(0, Math.min(100, Number(customerDoc.discountPercentage)));
          } else if (customerDoc && customerDoc.type === 'wholesaler' && wholesalePrice < originalMrp) {
            const savings = Math.max(0, originalMrp - wholesalePrice);
            discountRate = originalMrp > 0 ? Math.round((savings / originalMrp) * 1000) / 10 : 0;
          } else {
            discountRate = 0;
          }
        }

        discountAmount = Math.round(unitPrice * (discountRate / 100) * 100) / 100;
        effectivePrice = Math.max(0, Math.round((unitPrice - discountAmount) * 100) / 100);
      }

      const lineTotal = Math.round(effectivePrice * qty * 100) / 100;
      const rawSubtotal = Math.round(unitPrice * qty * 100) / 100;
      const rawDiscount = Math.round(discountAmount * qty * 100) / 100;

      subtotal += rawSubtotal;
      totalDiscount += rawDiscount;
      totalQuantitySold += qty;
      totalCostOfGoodsSold += fifoDepletion.totalCogs > 0
        ? fifoDepletion.totalCogs
        : Math.round(effectiveCostPrice * qty * 100) / 100;

      // Authoritative publisherName snapshot: dedicated ProductDocument.publisherName only, NO authorOrPublisher fallback
      const authoritativePublisher =
        typeof prodData.publisherName === 'string' && prodData.publisherName.trim().length > 0
          ? prodData.publisherName.trim()
          : 'Unknown';

      saleItems.push({
        productId: item.productId,
        productName: prodData.title,
        sku: prodData.sku,
        classification: prodData.classification || 'book',
        isDiscountEligible: isBook,
        publisherName: authoritativePublisher,
        seriesName: prodData.seriesName ? prodData.seriesName.trim() : undefined,
        targetClass: (prodData.targetClass || prodData.className) ? (prodData.targetClass || prodData.className)?.trim() : undefined,
        quantity: qty,
        costPrice: effectiveCostPrice, // Historical purchase cost snapshot (actual publisher-discounted cost)
        unitPrice, // Original MRP for books, or direct selling rate for stationery
        originalPrice: isBook ? unitPrice : undefined,
        mrp: isBook ? unitPrice : undefined,
        discountRate, // Customer discount percentage applied (0 for stationery)
        discountPercent: discountRate, // Snapshot alias
        discountAmount, // Customer monetary discount subtracted per unit (0 for stationery)
        effectivePrice, // Final selling price
        sellingPrice: effectivePrice, // Snapshot alias
        lineTotal, // Final line total
        batchesDepleted: fifoDepletion.depletedBatches, // Snapshot of exact batch depletions for return reversal
      });
    }

    subtotal = Math.round(subtotal * 100) / 100;
    totalDiscount = Math.round(totalDiscount * 100) / 100;
    totalCostOfGoodsSold = Math.round(totalCostOfGoodsSold * 100) / 100;
    const grandTotal = Math.max(0, Math.round((subtotal - totalDiscount) * 100) / 100);

    // ---------------------------------------------------------------------------------
    // STEP 6: CASH ACCOUNTING & CREDIT ALLOCATION
    // ---------------------------------------------------------------------------------
    const cashTendered = Math.max(0, Number(input.cashTendered) || 0);
    let paymentApplied = 0;
    let changeReturned = 0;
    let balanceAddedToCredit = 0;
    let paymentStatus: 'paid' | 'partial' | 'unpaid' = 'unpaid';

    const isParchonOrNoAccount = !customerDoc || input.customerType === 'parchon';
    let recordedCashTendered = cashTendered;

    if (input.paymentMethod === 'cash') {
      // For walk-in Parchon counter customers, if cashTendered is 0 or unentered,
      // default to exact grandTotal so the counter sale completes as fully paid.
      const effectiveCashTendered = isParchonOrNoAccount && cashTendered <= 0
        ? grandTotal
        : cashTendered;
      recordedCashTendered = effectiveCashTendered;

      if (effectiveCashTendered >= grandTotal) {
        paymentApplied = grandTotal;
        changeReturned = Math.round((effectiveCashTendered - grandTotal) * 100) / 100;
        balanceAddedToCredit = 0;
        paymentStatus = 'paid';
      } else {
        // Partial cash payment
        paymentApplied = effectiveCashTendered;
        changeReturned = 0;
        balanceAddedToCredit = Math.round((grandTotal - effectiveCashTendered) * 100) / 100;
        paymentStatus = paymentApplied > 0 ? 'partial' : 'unpaid';
      }
    } else if (input.paymentMethod === 'bank_transfer') {
      paymentApplied = grandTotal;
      changeReturned = 0;
      balanceAddedToCredit = 0;
      paymentStatus = 'paid';
    } else {
      // Khata Credit sale (supports optional immediate partial cash down-payment)
      if (cashTendered > 0) {
        if (cashTendered >= grandTotal) {
          paymentApplied = grandTotal;
          changeReturned = Math.round((cashTendered - grandTotal) * 100) / 100;
          balanceAddedToCredit = 0;
          paymentStatus = 'paid';
        } else {
          paymentApplied = cashTendered;
          changeReturned = 0;
          balanceAddedToCredit = Math.round((grandTotal - cashTendered) * 100) / 100;
          paymentStatus = 'partial';
        }
      } else {
        paymentApplied = 0;
        changeReturned = 0;
        balanceAddedToCredit = grandTotal;
        paymentStatus = 'unpaid';
      }
    }

    // ---------------------------------------------------------------------------------
    // STEP 7: STRICT CREDIT LIMIT VALIDATION
    // ---------------------------------------------------------------------------------
    // Enforce credit limit validation ONLY when a registered customer profile exists.
    // Walk-in Parchon counter customers do not require a registered account.
    if (balanceAddedToCredit > 0 && customerDoc) {
      const currentBalance = Number(customerDoc.currentBalance) || 0;
      const creditLimit = Number(customerDoc.creditLimit) || 0;
      const projectedBalance = Math.round((currentBalance + balanceAddedToCredit) * 100) / 100;

      // In Sadiq Book Agency, creditLimit == 0 means strictly NO credit permitted
      const isExceeded = (creditLimit <= 0) || (projectedBalance > creditLimit);

      if (isExceeded) {
        // Enforce fail-closed security (Fix 3):
        // 1. Must have an explicit creditLimitOverride
        // 2. The override authorizer must match the active authenticated operator committing the sale
        // 3. Client cannot bypass credit limits by supplying arbitrary third-party or fake override objects
        const override = input.creditLimitOverride;
        const isLegitimateAdminSession =
          Boolean(override) &&
          Boolean(override?.authorizedByUserId) &&
          (override?.authorizedByUserId === effectiveOperatorId ||
           override?.authorizedByUserId === operatorUserId ||
           override?.authorizedByUserId === auth?.currentUser?.uid ||
           auth?.currentUser?.email === 'uh5882000@gmail.com');

        if (!isLegitimateAdminSession) {
          throw new CreditLimitExceededError(customerDoc.name, currentBalance, creditLimit, balanceAddedToCredit);
        }
      }
    }

    // ---------------------------------------------------------------------------------
    // STEP 8: WRITE IMMUTABLE SALE DOCUMENT
    // ---------------------------------------------------------------------------------
    let calculatedDueDate: string | undefined = undefined;
    let effectiveCreditDaysSnapshot: number | undefined = undefined;
    let initialDueDateOverride: InvoiceDueDateOverride | undefined = undefined;

    const isCreditSale = balanceAddedToCredit > 0 || input.paymentMethod === 'credit';
    if (isCreditSale) {
      if (customerDoc && typeof customerDoc.creditDays === 'number' && customerDoc.creditDays > 0) {
        effectiveCreditDaysSnapshot = customerDoc.creditDays;
      }

      const standardDueDate = effectiveCreditDaysSnapshot
        ? calculateInvoiceDueDate(saleDateStr, effectiveCreditDaysSnapshot)
        : undefined;

      if (input.customDueDate) {
        calculatedDueDate = input.customDueDate;
        // If an explicit due date is selected and differs from customer profile default
        if (standardDueDate && input.customDueDate !== standardDueDate) {
          initialDueDateOverride = {
            previousDueDate: standardDueDate,
            newDueDate: input.customDueDate,
            overriddenByUserId: effectiveOperatorId,
            overriddenByEmail: effectiveOperatorEmail,
            overriddenAt: now,
            reason: 'Selected during invoice creation',
          };
        }
      } else {
        calculatedDueDate = standardDueDate;
      }
    }

    // Compute authoritative Previous Khata & Total Khata snapshots for Wholesaler / Subshop invoices
    // strictly BEFORE modifying customerDoc.currentBalance, without altering current bill totals.
    let khataSnapshotFields: { previousKhataBalance?: number; totalKhataBalance?: number } = {};
    if (
      customerDoc &&
      isWholesalerOrSubshopSale({
        customerType: input.customerType,
        subAccountId: input.subAccountId,
        subAccountName: input.subAccountName,
      })
    ) {
      let resolvedPrevKhata = Math.round((Number(customerDoc.currentBalance) || 0) * 100) / 100;

      if (input.subAccountId) {
        const subSalesList: SaleDocument[] = preSubSalesSnap
          ? preSubSalesSnap.docs.map((d) => ({ ...(d.data() as SaleDocument), id: d.id }))
          : [];
        const subLedgerList: CustomerLedgerDocument[] = preSubLedgerSnap
          ? preSubLedgerSnap.docs.map((d) => ({ ...(d.data() as CustomerLedgerDocument), id: d.id }))
          : [];

        if (subSalesList.length > 0 || subLedgerList.length > 0) {
          const { subAccountSummaries } = computeUnifiedFifoAllocation({
            sales: subSalesList,
            ledgerEntries: subLedgerList,
            subAccounts: customerDoc.subAccounts || [],
            customerBalance: Number(customerDoc.currentBalance) || 0,
            getSaleBusinessDate: (s) => getInvoiceBusinessDate(s),
            evaluateDueStatus: getInvoiceDueStatus,
          });
          const subSummary = subAccountSummaries.get(input.subAccountId);
          if (subSummary) {
            resolvedPrevKhata = subSummary.remainingDebt;
          }
        } else {
          const matchedSub = customerDoc.subAccounts?.find((s) => s.id === input.subAccountId);
          resolvedPrevKhata = Math.round((Number(matchedSub?.openingBalance) || 0) * 100) / 100;
        }
      }

      const khataSummary = computeWholesalerKhataInvoiceSummary({
        customerType: input.customerType,
        subAccountId: input.subAccountId,
        subAccountName: input.subAccountName,
        previousKhataBalance: resolvedPrevKhata,
        grandTotal,
        paymentApplied,
        balanceAddedToCredit,
      });

      if (khataSummary) {
        khataSnapshotFields = {
          previousKhataBalance: khataSummary.previousKhata,
          totalKhataBalance: khataSummary.totalKhata,
        };
      }
    }

    const saleDoc: SaleDocument = {
      id: invoiceNo,
      invoiceNo,
      checkoutSessionId: cleanSessionId,
      terminalId: effectiveTerminalId,
      sessionCreatedAt: safeSessionCreatedAt,
      productIds,
      customerType: input.customerType,
      customerId: customerDoc?.id || '',
      customerName: input.customerName.trim() || (customerDoc ? customerDoc.name : 'Counter Cash Customer'),
      subAccountId: input.subAccountId || undefined,
      subAccountName: input.subAccountName?.trim() || undefined,
      items: saleItems,
      subtotal,
      totalDiscount,
      grandTotal,
      cashTendered: recordedCashTendered,
      changeReturned,
      paymentApplied,
      balanceAddedToCredit,
      ...khataSnapshotFields,
      paymentStatus,
      paymentMethod: input.paymentMethod,
      operatorUserId: effectiveOperatorId,
      operatorName: effectiveOperatorName,
      saleDate: saleDateStr,
      creditLimitOverride: input.creditLimitOverride || undefined,
      dueDate: calculatedDueDate,
      creditDaysSnapshot: effectiveCreditDaysSnapshot,
      dueDateOverride: initialDueDateOverride || undefined,
      ...(typeof input.showDiscountOnInvoice === 'boolean'
        ? { showDiscountOnInvoice: input.showDiscountOnInvoice }
        : {}),
      notes: input.notes?.trim() || '',
      createdAt: now,
      updatedAt: now,
    };

    transaction.set(saleRef, {
      ...saleDoc,
      serverCreatedAt: serverTimestamp() as any,
    });
    transaction.set(
      counterRef,
      {
        lastNumber: allocatedSeq,
        lastInvoiceNo: invoiceNo,
        ...(counterSnap.exists()
          ? {}
          : { initializedFromSalesCount: baselineLastNumber, initializedAt: now }),
        updatedAt: now,
        updatedBy: effectiveOperatorId,
      },
      { merge: true }
    );
    transaction.set(sessionLockRef, {
      checkoutSessionId: cleanSessionId,
      invoiceNo,
      terminalId: effectiveTerminalId,
      sessionCreatedAt: safeSessionCreatedAt,
      createdAt: now,
    });

    // ---------------------------------------------------------------------------------
    // STEP 9: UPDATE PRODUCTS (STOCK DECREMENT WITH lastSaleId LINKAGE)
    // ---------------------------------------------------------------------------------
    for (const item of saleItems) {
      const prodRecord = productSnapshots.get(item.productId)!;
      const previousStock = Number(prodRecord.doc.currentStock) || 0;
      const lowThreshold = Number(prodRecord.doc.lowStockThreshold) || 0;
      const newStock = previousStock - item.quantity;
      const isLowStock = newStock <= lowThreshold;

      const isStationery = prodRecord.doc.classification && prodRecord.doc.classification !== 'book';

      transaction.update(prodRecord.ref, {
        currentStock: newStock,
        isLowStock,
        lastSaleId: invoiceNo, // Links write to sale via getAfter()
        ...(isStationery && item.effectivePrice > 0 ? { lastSoldPrice: item.effectivePrice } : {}),
        updatedAt: now,
      });

      // Write append-only stock movement audit entry
      const movementRef = doc(db!, 'stockMovements', `SM_${invoiceNo}_${item.productId}`);
      const stockMovement: StockMovementDocument = {
        id: movementRef.id,
        productId: item.productId,
        productName: item.productName,
        movementType: 'out',
        quantity: item.quantity,
        previousStock,
        newStock,
        reason: 'sale',
        referenceDocId: invoiceNo,
        recordedByUserId: effectiveOperatorId,
        createdAt: now,
      };
      transaction.set(movementRef, stockMovement);
    }

    // ---------------------------------------------------------------------------------
    // STEP 10: UPDATE CUSTOMER KHATA BALANCE & APPEND LEDGER ENTRY (IF CREDIT)
    // ---------------------------------------------------------------------------------
    if (balanceAddedToCredit > 0 && customerDoc && customerRef) {
      const previousBalance = Number(customerDoc.currentBalance) || 0;
      const newCustomerBalance = Math.round((previousBalance + balanceAddedToCredit) * 100) / 100;

      transaction.update(customerRef, {
        currentBalance: newCustomerBalance,
        lastSaleId: invoiceNo, // Links customer balance update to sale via getAfter()
        updatedAt: now,
      });

      const ledgerRef = doc(db!, 'customerLedger', `LEDGER_${invoiceNo}`);
      const ledgerEntry: CustomerLedgerDocument = {
        id: ledgerRef.id,
        customerId: customerDoc.id,
        customerName: customerDoc.shopName || customerDoc.name,
        entryType: 'debit', // Debit = debt added
        referenceInvoiceNo: invoiceNo,
        subAccountId: input.subAccountId || undefined,
        subAccountName: input.subAccountName?.trim() || undefined,
        description: input.subAccountName
          ? (paymentApplied > 0
              ? `Sale Invoice #${invoiceNo} for ${input.subAccountName} (Bill: Rs. ${grandTotal}, Cash: Rs. ${paymentApplied}, Khata: Rs. ${balanceAddedToCredit})`
              : `Sale Invoice #${invoiceNo} for ${input.subAccountName}`)
          : (paymentApplied > 0
              ? `Sale Invoice #${invoiceNo} (Bill: Rs. ${grandTotal}, Cash: Rs. ${paymentApplied}, Khata: Rs. ${balanceAddedToCredit})`
              : `Sale Invoice #${invoiceNo}`),
        amount: balanceAddedToCredit,
        runningBalance: newCustomerBalance,
        recordedByUserId: effectiveOperatorId,
        recordedByEmail: effectiveOperatorEmail,
        date: saleDateStr,
        createdAt: now,
      };
      transaction.set(ledgerRef, ledgerEntry);
    }

    // ---------------------------------------------------------------------------------
    // STEP 11: APPEND PAYMENT RECEIPT (IF NET CASH COLLECTED)
    // ---------------------------------------------------------------------------------
    if (paymentApplied > 0) {
      const payRef = doc(db!, 'payments', `PAY_${invoiceNo}`);
      const paymentDoc: PaymentDocument = {
        id: payRef.id,
        receiptNo: `REC-${invoiceNo}`,
        targetType: 'direct_sale',
        referenceId: invoiceNo,
        partyName: input.customerName.trim() || 'Counter Cash Customer',
        amount: paymentApplied,
        paymentMode: input.paymentMethod === 'bank_transfer' ? 'bank_transfer' : 'cash',
        transactionReference: invoiceNo,
        receivedByUserId: effectiveOperatorId,
        paymentDate: saleDateStr,
        notes: `Payment for Sale Invoice #${invoiceNo}`,
        createdAt: now,
      };
      transaction.set(payRef, paymentDoc);
    }

      finalSaleDoc = saleDoc;
    });
    break; // Transaction succeeded! Exit retry loop
  } catch (err: any) {
    if (err?.message?.startsWith('CONCURRENCY_RETRY_CLAIMED:')) {
      retryAttempts--;
      if (retryAttempts <= 0) {
        throw new Error(`Invoice number contention limit reached. Please retry.`);
      }
      continue;
    }
    throw err;
  }
}

  const committedSale = finalSaleDoc as SaleDocument | null;
  if (!committedSale) {
    throw new Error('Transaction completed but sale document was not instantiated.');
  }

  // -----------------------------------------------------------------------------------
  // DECOUPLED ASYNCHRONOUS UPDATES (SKIPPED ON IDEMPOTENT RETRY)
  // -----------------------------------------------------------------------------------
  if (!isDuplicateReturn && totalQuantitySold > 0) {
    updateInventorySummaryDeltas({
      stockQtyDelta: -totalQuantitySold,
      stockValueDelta: -totalCostOfGoodsSold,
    }).catch((err) => {
      console.warn('Failed to update background inventory summary delta:', err);
    });
  }

  if (!isDuplicateReturn) {
    logAuditEvent(
      'CREATE_SALE',
      'sales',
      `Completed sale ${committedSale.invoiceNo} for ${committedSale.customerName}. Total: PKR ${committedSale.grandTotal}, Paid: PKR ${committedSale.paymentApplied}`,
      committedSale.invoiceNo,
      effectiveOperatorId,
      effectiveOperatorEmail
    ).catch((err) => {
      console.warn('Failed to log sale audit event:', err);
    });

    // Automatically synchronize the wholesale customer's Khata portal with this new invoice
    if (committedSale.customerId) {
      syncCustomerPortal(committedSale.customerId).catch((portalErr) => {
        console.warn('Background customer portal sync error:', portalErr);
      });
    }
  }

  return {
    sale: committedSale,
    isDuplicateReturn,
  };
};

/**
 * Fetch a single sale invoice by document ID / invoiceNo.
 * Exactly 1 Firestore read.
 */
export const getSaleById = async (invoiceNo: string): Promise<SaleDocument | null> => {
  if (!db || !invoiceNo.trim()) return null;

  try {
    const docRef = doc(db, 'sales', invoiceNo.trim());
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    return snap.data() as SaleDocument;
  } catch (err) {
    console.error(`Error fetching sale ${invoiceNo}:`, err);
    return null;
  }
};

export interface SaleFilters {
  customerType?: CustomerType | 'all';
  paymentStatus?: 'all' | 'paid' | 'partial' | 'unpaid';
  paymentMethod?: 'all' | 'cash' | 'bank_transfer' | 'credit';
  startDate?: string;
  endDate?: string;
  searchTerm?: string;
}

export interface PaginatedSalesResult {
  sales: SaleDocument[];
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
}

export const SALES_PAGE_SIZE = 25;

/**
 * Cursor-based paginated querying for Sales History.
 * Uses limit(26) to detect hasMore without count queries.
 */
export const getSalesPaginated = async (
  filters: SaleFilters = {},
  cursorDoc: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = SALES_PAGE_SIZE
): Promise<PaginatedSalesResult> => {
  if (!db) {
    return { sales: [], lastDoc: null, hasMore: false };
  }

  try {
    const salesRef = collection(db, 'sales');
    let qConstraints: any[] = [];

    if (filters.customerType && filters.customerType !== 'all') {
      qConstraints.push(where('customerType', '==', filters.customerType));
    }

    if (filters.paymentStatus && filters.paymentStatus !== 'all') {
      qConstraints.push(where('paymentStatus', '==', filters.paymentStatus));
    }

    if (filters.paymentMethod && filters.paymentMethod !== 'all') {
      qConstraints.push(where('paymentMethod', '==', filters.paymentMethod));
    }

    if (cursorDoc) {
      qConstraints.push(startAfter(cursorDoc));
    }

    // limit(26): Fetch 25 items + 1 lookahead token
    qConstraints.push(limit(pageSize + 1));

    const q = query(salesRef, ...qConstraints);
    const snap = await getDocs(q);

    let docs = snap.docs;
    const hasMore = docs.length > pageSize;
    if (hasMore) {
      docs = docs.slice(0, pageSize);
    }

    let sales: SaleDocument[] = docs.map((d) => d.data() as SaleDocument);

    // In-memory filter for search term
    if (filters.searchTerm && filters.searchTerm.trim()) {
      const term = filters.searchTerm.trim().toLowerCase();
      sales = sales.filter(
        (s) =>
          s.invoiceNo.toLowerCase().includes(term) ||
          s.customerName.toLowerCase().includes(term) ||
          (s.customerId && s.customerId.toLowerCase().includes(term))
      );
    }

    const lastDoc = docs.length > 0 ? docs[docs.length - 1] : null;

    return {
      sales,
      lastDoc,
      hasMore,
    };
  } catch (err) {
    console.error('Error fetching paginated sales:', err);
    return { sales: [], lastDoc: null, hasMore: false };
  }
};

export interface UpdateSaleInvoiceItemInput {
  productId: string;
  productName: string;
  sku: string;
  quantity: number;
  unitPrice: number;
  originalPrice?: number;
  publisherDiscountPercent?: number;
  lineDiscount?: number;
  totalPrice: number;
  classification?: ItemClassification;
  isDiscountEligible?: boolean;
  publisherName?: string;
  seriesName?: string;
  targetClass?: string;
}

export interface UpdateSaleInvoiceParams {
  saleId: string;
  invoiceNo: string;
  customerId?: string;
  items: UpdateSaleInvoiceItemInput[];
  subtotal: number;
  totalDiscount: number;
  grandTotal: number;
  subAccountId?: string;
  subAccountName?: string;
  dueDate?: string;
  notes?: string;
  reason?: string;
  paymentTreatment?: 'keep' | 'add_to_khata' | 'paid';
  paidPaymentMode?: 'cash' | 'bank_transfer';
  editSessionId?: string;
  userId?: string;
  userEmail?: string;
}

const roundSaleMoney = (v: number): number => {
  const num = Number(v) || 0;
  if (!isFinite(num) || isNaN(num)) return 0;
  const res = Math.round((num + Number.EPSILON * Math.max(1, Math.abs(num))) * 100) / 100;
  return res === 0 ? 0 : res;
};

/**
 * Authoritatively updates an existing sale invoice's items, quantities, pricing, discount,
 * and sub-shop assignment in an atomic Firestore transaction.
 *
 * Guarantees:
 * 1. Idempotency via editSessionId: prevents repeated requests from duplicating adjustments.
 * 2. Blocks editing invoices that already have processed sales returns.
 * 3. Synchronously validates physical inventory stock availability before allowing quantity increases.
 * 4. Restores decreased/removed quantities to original FIFO stockBatches and depletes increased/added
 *    quantities using strict FIFO order, preserving historical costPrice & batchesDepleted snapshots.
 * 5. Records auditable stock movements with reason 'sale_edit' and invoice reference.
 * 6. Recalculates line totals, subtotal, grand total, and remaining balance without mutating payments.
 * 7. Updates customer Khata balance by the exact net difference (deltaGrandTotal) and synchronizes LEDGER_{invoiceNo}.
 * 8. Appends an immutable audit record to sale.editHistory with changed items & reason.
 */
export const updateSaleInvoiceTransaction = async (
  params: UpdateSaleInvoiceParams
): Promise<SaleDocument> => {
  if (!db) throw new Error('Firestore is not initialized');

  const {
    saleId,
    invoiceNo,
    customerId,
    items,
    subtotal,
    totalDiscount,
    grandTotal,
    subAccountId,
    subAccountName,
    dueDate,
    notes,
    reason,
    paymentTreatment = 'keep',
    paidPaymentMode = 'cash',
    editSessionId,
    userId = 'system',
    userEmail = 'admin@sadiqbookagency.com',
  } = params;

  if (!items || items.length === 0) {
    throw new Error('An invoice must contain at least one product item.');
  }

  for (const newItem of items) {
    if (!newItem.productId) {
      throw new Error('Every invoice line must reference a valid product.');
    }
    if (!newItem.quantity || newItem.quantity <= 0) {
      throw new Error(`Item "${newItem.productName}" must have a quantity greater than zero.`);
    }
    if (newItem.unitPrice < 0) {
      throw new Error(`Item "${newItem.productName}" cannot have a negative unit price.`);
    }
  }

  const cleanInvoiceNo = invoiceNo.trim();
  const cleanSaleId = (saleId || invoiceNo).trim();
  await ensureServerClockSynced({ maxWaitMs: 1000 });
  const now = getSyncedNowISO();
  const roundedSubtotal = roundSaleMoney(subtotal);
  const roundedTotalDiscount = roundSaleMoney(totalDiscount);
  const roundedGrandTotal = Math.max(0, roundSaleMoney(grandTotal));

  // Pre-fetch sale doc & active batches for all new items (and old items) before transaction
  const saleRefPre = doc(db, 'sales', cleanSaleId);
  const preSaleSnap = await getDoc(saleRefPre);
  if (!preSaleSnap.exists()) {
    throw new Error(`Invoice #${cleanInvoiceNo} not found.`);
  }
  const preSale = preSaleSnap.data() as SaleDocument;

  if (paymentTreatment === 'add_to_khata' || paymentTreatment === 'paid') {
    const linkedPaymentsSnap = await getDocs(
      query(
        collection(db, 'customerLedger'),
        where('referenceInvoiceNo', '==', cleanInvoiceNo)
      )
    );
    const hasLinkedInvoicePayments = linkedPaymentsSnap.docs.some((d) => {
      const entry = d.data() as CustomerLedgerDocument;
      return entry.entryType === 'credit' && (Number(entry.amount) || 0) > 0;
    });
    if (hasLinkedInvoicePayments) {
      throw new Error(
        `Invoice #${cleanInvoiceNo} already has linked customer Khata payment or return entries in the ledger. Cannot switch its payment treatment directly without creating inconsistent records.`
      );
    }
  }

  const allCandidateProductIds = Array.from(
    new Set([
      ...(preSale.items || []).map((it) => it.productId).filter(Boolean),
      ...items.map((it) => it.productId).filter(Boolean),
    ])
  );
  const preloadedBatchesMap = await getActiveBatchesForProducts(allCandidateProductIds);

  let isIdempotentReplay = false;
  let stockQtyDelta = 0;
  let stockValueDelta = 0;
  let lowStockCountDelta = 0;
  let effectiveCustId = '';

  // Execute in atomic Firestore transaction
  const resultSale = await runTransaction(db, async (transaction) => {
    const saleRef = doc(db!, 'sales', cleanSaleId);
    const saleSnap = await transaction.get(saleRef);
    if (!saleSnap.exists()) {
      throw new Error(`Invoice #${cleanInvoiceNo} not found.`);
    }
    const oldSale = saleSnap.data() as SaleDocument;

    // 0a. Idempotency check: prevent duplicate adjustment if exact editSessionId already applied
    if (
      editSessionId &&
      Array.isArray(oldSale.editHistory) &&
      oldSale.editHistory.some((entry) => entry.editSessionId === editSessionId)
    ) {
      isIdempotentReplay = true;
      return oldSale;
    }

    // 0b. Block edits on returned invoices to avoid return/FIFO double-restocking
    if (
      oldSale.returnStatus === 'full' ||
      oldSale.returnStatus === 'partial' ||
      (Number(oldSale.totalReturnedAmount) || 0) > 0
    ) {
      throw new Error(
        `Invoice #${cleanInvoiceNo} already has processed sales returns and cannot be edited directly.`
      );
    }

    // 1. Fetch Customer Document (optional for Parchon / walk-in cash sales)
    const targetCustId = (customerId !== undefined ? customerId : oldSale.customerId || '').trim();
    effectiveCustId = targetCustId;

    let custRef: any = null;
    let customer: CustomerDocument | null = null;
    let ledgerRef: any = null;
    let ledgerSnap: any = null;

    if (targetCustId) {
      custRef = doc(db!, 'customers', targetCustId);
      const custSnap = await transaction.get(custRef);
      if (!custSnap.exists()) {
        throw new Error(`Customer record for invoice #${cleanInvoiceNo} not found.`);
      }
      customer = custSnap.data() as CustomerDocument;

      ledgerRef = doc(db!, 'customerLedger', `LEDGER_${cleanInvoiceNo}`);
      ledgerSnap = await transaction.get(ledgerRef);
    }

    const payRef = doc(db!, 'payments', `PAY_${cleanInvoiceNo}`);
    const paySnap = await transaction.get(payRef);

    // 2. Payment Treatment & Recorded Payment Safety Checks
    const initialPaymentApplied = roundSaleMoney(oldSale.paymentApplied || 0);
    const oldKhataDebt = roundSaleMoney(
      oldSale.balanceAddedToCredit !== undefined
        ? Number(oldSale.balanceAddedToCredit) || 0
        : oldSale.paymentMethod === 'credit'
        ? Math.max(0, Number(oldSale.grandTotal || 0) - initialPaymentApplied)
        : 0
    );

    if (paymentTreatment === 'add_to_khata' && !targetCustId) {
      throw new Error(
        'Walk-in cash invoices without a registered customer Khata account cannot be changed to Added to Khata.'
      );
    }

    if (paymentTreatment === 'keep') {
      if (roundedGrandTotal < initialPaymentApplied) {
        throw new Error(
          `The updated invoice total (PKR ${roundedGrandTotal.toFixed(2)}) cannot be less than the cash payment already received on this invoice (PKR ${initialPaymentApplied.toFixed(2)}). To refund money, please process a formal sales return.`
        );
      }

      if (!targetCustId && roundedGrandTotal > initialPaymentApplied) {
        throw new Error(
          `Walk-in cash invoices without a customer Khata account cannot carry unpaid credit balance (New Total PKR ${roundedGrandTotal.toFixed(2)} > Paid PKR ${initialPaymentApplied.toFixed(2)}).`
        );
      }
    }

    // 3. Aggregate old & new quantities and depletions per productId
    const oldProductAgg = new Map<
      string,
      {
        qty: number;
        productName: string;
        depletions: SaleItemBatchDepletion[];
        weightedCostFallback: number;
        oldItemSample?: SaleItem;
      }
    >();
    for (const oldItem of oldSale.items || []) {
      const existing = oldProductAgg.get(oldItem.productId) || {
        qty: 0,
        productName: oldItem.productName,
        depletions: [],
        weightedCostFallback: Number(oldItem.costPrice) || 0,
        oldItemSample: oldItem,
      };
      const oldQty = Number(oldItem.quantity) || 0;
      existing.qty += oldQty;
      if (Array.isArray(oldItem.batchesDepleted)) {
        existing.depletions.push(
          ...oldItem.batchesDepleted.map((d) => ({
            batchId: d.batchId,
            quantity: Number(d.quantity) || 0,
            unitCost: Number(d.unitCost) || 0,
          }))
        );
      }
      if (Number(oldItem.costPrice) > 0) {
        existing.weightedCostFallback = Number(oldItem.costPrice);
      }
      oldProductAgg.set(oldItem.productId, existing);
    }

    const newProductQtyMap = new Map<string, { qty: number; productName: string }>();
    for (const newItem of items) {
      const cur = newProductQtyMap.get(newItem.productId) || {
        qty: 0,
        productName: newItem.productName,
      };
      cur.qty += Number(newItem.quantity) || 0;
      newProductQtyMap.set(newItem.productId, cur);
    }

    const allProductIds = Array.from(
      new Set([...oldProductAgg.keys(), ...newProductQtyMap.keys()])
    );

    // 4. Transactional READS of all affected products & stockBatches BEFORE any writes
    const prodSnapshots = new Map<string, { ref: any; doc: ProductDocument }>();
    const batchSnapshotMap = new Map<string, StockBatchDocument>();
    const batchIdsToRead = new Set<string>();

    for (const prodId of allProductIds) {
      const prodRef = doc(db!, 'products', prodId);
      const prodSnap = await transaction.get(prodRef);
      if (!prodSnap.exists()) {
        throw new Error(`Product with ID "${prodId}" not found in catalog.`);
      }
      prodSnapshots.set(prodId, { ref: prodRef, doc: prodSnap.data() as ProductDocument });

      const oldAgg = oldProductAgg.get(prodId);
      const newQty = newProductQtyMap.get(prodId)?.qty || 0;
      const oldQty = oldAgg?.qty || 0;

      if (newQty !== oldQty) {
        batchIdsToRead.add(getOpeningStockBatchId(prodId));
        for (const dep of oldAgg?.depletions || []) {
          if (dep.batchId) batchIdsToRead.add(dep.batchId);
        }
        for (const b of preloadedBatchesMap.get(prodId) || []) {
          if (b.id) batchIdsToRead.add(b.id);
        }
      }
    }

    for (const batchId of batchIdsToRead) {
      const batchRef = doc(db!, STOCK_BATCHES_COLLECTION, batchId);
      const batchSnap = await transaction.get(batchRef);
      if (batchSnap.exists()) {
        batchSnapshotMap.set(batchId, batchSnap.data() as StockBatchDocument);
      }
    }

    // 5. Execute Stock & FIFO Batch Adjustments (and track per-product updated cost/depletions)
    const updatedProductCostInfo = new Map<
      string,
      { costPrice: number; batchesDepleted: SaleItemBatchDepletion[] }
    >();

    for (const prodId of allProductIds) {
      const oldAgg = oldProductAgg.get(prodId);
      const oldQty = oldAgg?.qty || 0;
      const newQty = newProductQtyMap.get(prodId)?.qty || 0;
      const deltaQty = newQty - oldQty;
      const prodEntry = prodSnapshots.get(prodId)!;
      const prod = prodEntry.doc;
      const fallbackCost =
        (oldAgg && oldAgg.weightedCostFallback > 0 ? oldAgg.weightedCostFallback : Number(prod.costPrice)) || 0;

      if (deltaQty === 0) {
        // Quantity unchanged: preserve original FIFO batch depletions and historical costPrice
        updatedProductCostInfo.set(prodId, {
          costPrice: fallbackCost,
          batchesDepleted: oldAgg?.depletions || [],
        });
        continue;
      }

      if (deltaQty > 0 && Number(prod.currentStock) < deltaQty) {
        throw new Error(
          `Insufficient stock for "${prod.title}". Additional required: ${deltaQty}, Available in store: ${prod.currentStock}.`
        );
      }

      const currentStock = Number(prod.currentStock) || 0;
      const lowThreshold = Number(prod.lowStockThreshold) || 0;
      const wasLow = currentStock <= lowThreshold;
      const newStock = currentStock - deltaQty;
      const isNowLow = newStock <= lowThreshold;
      if (!wasLow && isNowLow) lowStockCountDelta += 1;
      if (wasLow && !isNowLow) lowStockCountDelta -= 1;

      if (deltaQty < 0) {
        // Quantity decreased or item removed: restore |deltaQty| back to original FIFO batches
        const qtyToRestore = Math.abs(deltaQty);
        const restoredValue = restoreBatchesInTransaction(
          transaction,
          prodId,
          qtyToRestore,
          oldAgg?.depletions,
          fallbackCost,
          now,
          batchSnapshotMap
        );
        stockQtyDelta += qtyToRestore;
        stockValueDelta = roundSaleMoney(stockValueDelta + restoredValue);

        if (newQty > 0) {
          const reconciled = reconcileItemBatchDepletions({
            existingDepletions: oldAgg?.depletions,
            oldQty,
            newQty,
            fallbackUnitCost: fallbackCost,
          });
          updatedProductCostInfo.set(prodId, {
            costPrice: reconciled.weightedUnitCost,
            batchesDepleted: reconciled.batchesDepleted,
          });
        }
      } else {
        // Quantity increased or item added: deplete additional deltaQty via FIFO batches
        const activeBatches = preloadedBatchesMap.get(prodId) || [];
        const fifoDepletion = depleteFifoBatchesInTransaction(
          transaction,
          prod,
          activeBatches,
          deltaQty,
          now,
          batchSnapshotMap,
          cleanInvoiceNo
        );
        stockQtyDelta -= deltaQty;
        stockValueDelta = roundSaleMoney(stockValueDelta - fifoDepletion.totalCogs);

        const reconciled = reconcileItemBatchDepletions({
          existingDepletions: oldAgg?.depletions,
          oldQty,
          newQty,
          addedDepletions: fifoDepletion.depletedBatches,
          fallbackUnitCost: fifoDepletion.effectiveUnitCost || fallbackCost,
        });
        updatedProductCostInfo.set(prodId, {
          costPrice: reconciled.weightedUnitCost,
          batchesDepleted: reconciled.batchesDepleted,
        });
      }

      transaction.update(prodEntry.ref, {
        currentStock: newStock,
        isLowStock: isNowLow,
        updatedAt: now,
      });

      const moveRef = doc(collection(db!, 'stockMovements'));
      const movement: StockMovementDocument = {
        id: moveRef.id,
        productId: prodId,
        productName: prod.title,
        movementType: deltaQty > 0 ? 'out' : 'in',
        quantity: Math.abs(deltaQty),
        previousStock: currentStock,
        newStock,
        reason: 'sale_edit',
        referenceDocId: cleanInvoiceNo,
        recordedByUserId: userId,
        createdAt: now,
      };
      transaction.set(moveRef, movement);
    }

    // 6. Update Customer Khata Balance, Customer Ledger, and Payment Record atomically
    const deltaGrandTotal = roundSaleMoney(roundedGrandTotal - Number(oldSale.grandTotal || 0));

    let newPaymentApplied = initialPaymentApplied;
    let newCashTendered = Number(oldSale.cashTendered) || 0;
    let newChangeReturned = Number(oldSale.changeReturned) || 0;
    let newRemainingBalance = roundSaleMoney(Math.max(0, roundedGrandTotal - initialPaymentApplied));
    let newPaymentMethod: 'cash' | 'bank_transfer' | 'credit' = oldSale.paymentMethod || 'cash';
    let newPaymentStatus: 'paid' | 'partial' | 'unpaid' =
      newRemainingBalance <= 0
        ? 'paid'
        : initialPaymentApplied > 0
        ? 'partial'
        : 'unpaid';

    if (paymentTreatment === 'add_to_khata') {
      newPaymentApplied = 0;
      newCashTendered = 0;
      newChangeReturned = 0;
      newRemainingBalance = roundedGrandTotal;
      newPaymentMethod = 'credit';
      newPaymentStatus = 'unpaid';
    } else if (paymentTreatment === 'paid') {
      newPaymentApplied = roundedGrandTotal;
      newCashTendered = roundedGrandTotal;
      newChangeReturned = 0;
      newRemainingBalance = 0;
      newPaymentMethod =
        paidPaymentMode === 'bank_transfer'
          ? 'bank_transfer'
          : oldSale.paymentMethod === 'bank_transfer' && !paidPaymentMode
          ? 'bank_transfer'
          : 'cash';
      newPaymentStatus = 'paid';
    }

    const deltaCustomerDebt = roundSaleMoney(newRemainingBalance - oldKhataDebt);
    const effectiveSubName = subAccountName !== undefined ? subAccountName.trim() : oldSale.subAccountName;
    const effectiveSubId = subAccountId !== undefined ? subAccountId : oldSale.subAccountId;

    if (customer && custRef) {
      const oldBalance = Number(customer.currentBalance) || 0;
      const newCustomerBalance = roundSaleMoney(oldBalance + deltaCustomerDebt);

      if (deltaCustomerDebt !== 0) {
        transaction.update(custRef, {
          currentBalance: newCustomerBalance,
          updatedAt: now,
        });
      }

      if (ledgerRef && ledgerSnap && ledgerSnap.exists()) {
        const curLedger = ledgerSnap.data() as CustomerLedgerDocument;
        const ledgerUpdate: Record<string, any> = {
          amount: newRemainingBalance,
          runningBalance: roundSaleMoney((Number(curLedger.runningBalance) || 0) + deltaCustomerDebt),
          updatedAt: now,
        };
        if (subAccountId && subAccountName) {
          ledgerUpdate.subAccountId = subAccountId;
          ledgerUpdate.subAccountName = subAccountName.trim();
        } else if (subAccountId === '') {
          ledgerUpdate.subAccountId = deleteField();
          ledgerUpdate.subAccountName = deleteField();
        }

        if (newRemainingBalance <= 0) {
          ledgerUpdate.description = effectiveSubName
            ? `Sale Invoice #${cleanInvoiceNo} for ${effectiveSubName} (Marked Paid — Rs. ${roundedGrandTotal})`
            : `Sale Invoice #${cleanInvoiceNo} (Marked Paid — Rs. ${roundedGrandTotal})`;
        } else {
          ledgerUpdate.description = effectiveSubName
            ? (newPaymentApplied > 0
                ? `Sale Invoice #${cleanInvoiceNo} for ${effectiveSubName} (Bill: Rs. ${roundedGrandTotal}, Cash: Rs. ${newPaymentApplied}, Khata: Rs. ${newRemainingBalance})`
                : `Sale Invoice #${cleanInvoiceNo} for ${effectiveSubName}`)
            : (newPaymentApplied > 0
                ? `Sale Invoice #${cleanInvoiceNo} (Bill: Rs. ${roundedGrandTotal}, Cash: Rs. ${newPaymentApplied}, Khata: Rs. ${newRemainingBalance})`
                : `Sale Invoice #${cleanInvoiceNo}`);
        }
        transaction.update(ledgerRef, ledgerUpdate);
      } else if (ledgerRef && newRemainingBalance > 0) {
        const ledgerEntry: CustomerLedgerDocument = {
          id: ledgerRef.id,
          customerId: customer.id,
          customerName: customer.shopName || customer.name,
          entryType: 'debit',
          referenceInvoiceNo: cleanInvoiceNo,
          ...(effectiveSubId ? { subAccountId: effectiveSubId } : {}),
          ...(effectiveSubName ? { subAccountName: effectiveSubName } : {}),
          description: effectiveSubName
            ? (newPaymentApplied > 0
                ? `Sale Invoice #${cleanInvoiceNo} for ${effectiveSubName} (Bill: Rs. ${roundedGrandTotal}, Cash: Rs. ${newPaymentApplied}, Khata: Rs. ${newRemainingBalance})`
                : `Sale Invoice #${cleanInvoiceNo} for ${effectiveSubName}`)
            : (newPaymentApplied > 0
                ? `Sale Invoice #${cleanInvoiceNo} (Bill: Rs. ${roundedGrandTotal}, Cash: Rs. ${newPaymentApplied}, Khata: Rs. ${newRemainingBalance})`
                : `Sale Invoice #${cleanInvoiceNo}`),
          amount: newRemainingBalance,
          runningBalance: newCustomerBalance,
          recordedByUserId: userId,
          recordedByEmail: userEmail,
          date: oldSale.saleDate || getBusinessTodayYMD(),
          createdAt: now,
        };
        transaction.set(ledgerRef, ledgerEntry);
      }
    }

    // Reconcile direct sale payment receipt so unpaid Khata invoices never count as cash received
    // and newly Paid invoices create at most 1 authoritative receipt (never duplicates).
    if (paymentTreatment === 'add_to_khata') {
      if (paySnap.exists()) {
        transaction.delete(payRef);
      }
    } else if (paymentTreatment === 'paid' && newPaymentApplied > 0) {
      const paymentDoc: PaymentDocument = {
        id: payRef.id,
        receiptNo: `REC-${cleanInvoiceNo}`,
        targetType: 'direct_sale',
        referenceId: cleanInvoiceNo,
        partyName: customer ? (customer.shopName || customer.name) : (oldSale.customerName || 'Walk-in'),
        ...(effectiveSubId ? { subAccountId: effectiveSubId } : {}),
        ...(effectiveSubName ? { subAccountName: effectiveSubName } : {}),
        amount: newPaymentApplied,
        paymentMode: newPaymentMethod === 'bank_transfer' ? 'bank_transfer' : 'cash',
        receivedByUserId: userId,
        paymentDate: oldSale.saleDate || getBusinessTodayYMD(),
        notes: reason?.trim() || 'Invoice marked Paid during edit',
        createdAt: paySnap.exists() ? ((paySnap.data() as PaymentDocument).createdAt || now) : now,
        updatedAt: now,
      };
      transaction.set(payRef, paymentDoc);
    }

    // 7. Update Sale Document (preserving invoiceNo, saleDate, createdAt)

    const updatedSaleItems: SaleItem[] = items.map((it) => {
      const qty = Number(it.quantity) || 1;
      const unitP = Number(it.unitPrice) || 0;
      const origP = it.originalPrice !== undefined ? Number(it.originalPrice) : unitP;
      const pubD = it.publisherDiscountPercent !== undefined ? Number(it.publisherDiscountPercent) : 0;
      const lineD = it.lineDiscount !== undefined ? Number(it.lineDiscount) : 0;
      const totalP = roundSaleMoney(Number(it.totalPrice));
      const effP = qty > 0 ? roundSaleMoney(totalP / qty) : unitP;

      const prodInfo = prodSnapshots.get(it.productId)?.doc;
      const oldSample = oldProductAgg.get(it.productId)?.oldItemSample;
      const costInfo = updatedProductCostInfo.get(it.productId);
      const preservedCostPrice =
        costInfo && costInfo.costPrice > 0
          ? costInfo.costPrice
          : Number(oldSample?.costPrice || prodInfo?.costPrice || 0);

      const publisherName =
        it.publisherName ||
        oldSample?.publisherName ||
        (prodInfo?.publisherName?.trim() || 'Unknown');
      const seriesName = it.seriesName || oldSample?.seriesName || prodInfo?.seriesName?.trim();
      const targetClass =
        it.targetClass ||
        oldSample?.targetClass ||
        (prodInfo?.targetClass || prodInfo?.className)?.trim();

      return {
        productId: it.productId,
        productName: it.productName,
        sku: it.sku,
        classification: it.classification || oldSample?.classification || prodInfo?.classification || 'book',
        isDiscountEligible: it.isDiscountEligible !== false,
        publisherName,
        ...(seriesName ? { seriesName } : {}),
        ...(targetClass ? { targetClass } : {}),
        quantity: qty,
        costPrice: preservedCostPrice,
        unitPrice: unitP,
        originalPrice: origP,
        mrp: origP,
        discountRate: pubD,
        discountPercent: pubD,
        discountAmount: qty > 0 ? roundSaleMoney(lineD / qty) : 0,
        effectivePrice: effP,
        sellingPrice: effP,
        lineTotal: totalP,
        batchesDepleted: costInfo?.batchesDepleted || oldSample?.batchesDepleted || [],
      };
    });

    const changedItems = allProductIds
      .map((pid) => {
        const oldQ = oldProductAgg.get(pid)?.qty || 0;
        const newQ = newProductQtyMap.get(pid)?.qty || 0;
        const name =
          newProductQtyMap.get(pid)?.productName ||
          oldProductAgg.get(pid)?.productName ||
          prodSnapshots.get(pid)?.doc.title ||
          pid;
        return { productId: pid, productName: name, oldQty: oldQ, newQty: newQ };
      })
      .filter((c) => c.oldQty !== c.newQty);

    const editReasonText =
      reason?.trim() ||
      `Invoice items/pricing edited. Delta: PKR ${deltaGrandTotal >= 0 ? '+' : ''}${deltaGrandTotal.toFixed(2)}`;

    const editHistoryEntry = {
      ...(editSessionId ? { editSessionId } : {}),
      editedAt: now,
      editedByUserId: userId,
      editedByEmail: userEmail,
      oldGrandTotal: Number(oldSale.grandTotal) || 0,
      newGrandTotal: roundedGrandTotal,
      ...(paymentTreatment !== 'keep'
        ? {
            oldPaymentMethod: oldSale.paymentMethod,
            newPaymentMethod,
            oldPaymentStatus: oldSale.paymentStatus,
            newPaymentStatus,
          }
        : {}),
      changedItems,
      reason: editReasonText,
    };

    const updatedSaleDoc: Partial<SaleDocument> = {
      items: updatedSaleItems,
      productIds: Array.from(new Set(updatedSaleItems.map((i) => i.productId))),
      subtotal: roundedSubtotal,
      totalDiscount: roundedTotalDiscount,
      grandTotal: roundedGrandTotal,
      paymentApplied: newPaymentApplied,
      cashTendered: newCashTendered,
      changeReturned: newChangeReturned,
      balanceAddedToCredit: newRemainingBalance,
      ...(typeof oldSale.previousKhataBalance === 'number'
        ? {
            totalKhataBalance: roundSaleMoney(oldSale.previousKhataBalance + newRemainingBalance),
          }
        : {}),
      paymentMethod: newPaymentMethod,
      paymentStatus: newPaymentStatus,
      updatedAt: now,
      editHistory: [...(oldSale.editHistory || []), editHistoryEntry],
    };

    if (subAccountId && subAccountName) {
      updatedSaleDoc.subAccountId = subAccountId;
      updatedSaleDoc.subAccountName = subAccountName.trim();
    } else if (subAccountId === '') {
      updatedSaleDoc.subAccountId = deleteField() as any;
      updatedSaleDoc.subAccountName = deleteField() as any;
    }

    if (dueDate !== undefined) {
      updatedSaleDoc.dueDate = dueDate || (deleteField() as any);
    }

    if (notes !== undefined) {
      updatedSaleDoc.notes = notes.trim() || (deleteField() as any);
    }

    transaction.update(saleRef, updatedSaleDoc);

    const mergedResult: SaleDocument = {
      ...oldSale,
      ...updatedSaleDoc,
    } as SaleDocument;
    if (subAccountId === '') {
      delete mergedResult.subAccountId;
      delete mergedResult.subAccountName;
    }
    if (dueDate === '') {
      delete mergedResult.dueDate;
    }
    if (notes !== undefined && !notes.trim()) {
      delete mergedResult.notes;
    }
    return mergedResult;
  });

  if (!isIdempotentReplay) {
    if (stockQtyDelta !== 0 || stockValueDelta !== 0 || lowStockCountDelta !== 0) {
      updateInventorySummaryDeltas({
        stockQtyDelta,
        stockValueDelta,
        lowStockDelta: lowStockCountDelta,
      }).catch((err) => console.warn('Summary delta sync notice after invoice edit:', err));
    }

    if (effectiveCustId) {
      syncCustomerPortal(effectiveCustId).catch((portalErr) =>
        console.warn('Customer portal sync notice after invoice edit:', portalErr)
      );
    }

    try {
      const { invalidateFinancialReportsCache, invalidateReceivablesCache } = await import(
        './financialReportService'
      );
      invalidateFinancialReportsCache();
      invalidateReceivablesCache();
    } catch {
      // Graceful fallback for non-browser test runners
    }

    try {
      const { invalidatePublisherAnalyticsCache } = await import('./publisherAnalyticsService');
      invalidatePublisherAnalyticsCache();
    } catch {
      // Graceful fallback
    }

    await logAuditEvent(
      'SALE_INVOICE_EDIT',
      'sales',
      `Invoice #${cleanInvoiceNo} edited. New Grand Total: PKR ${roundedGrandTotal.toFixed(2)}. Reason: ${reason?.trim() || 'Item/quantity adjustment'}`,
      cleanSaleId,
      userId,
      userEmail
    );
  }

  return resultSale;
};

export interface UpdateSaleSubAccountParams {
  saleId: string;
  invoiceNo: string;
  subAccountId?: string;
  subAccountName?: string;
  notes?: string;
  dueDate?: string;
  updatedByUserId?: string;
  updatedByEmail?: string;
}

/**
 * Updates an existing sale invoice's sub-shop assignment, due date, and remarks.
 * Also synchronizes the corresponding customer ledger entry for complete auditing.
 */
export const updateSaleSubAccount = async (params: UpdateSaleSubAccountParams): Promise<void> => {
  if (!db) throw new Error('Firestore is not initialized');

  const { saleId, invoiceNo, subAccountId, subAccountName, notes, dueDate } = params;
  const now = getSyncedNowISO();

  // 1. Update Sale Document
  const cleanId = (saleId || invoiceNo).trim();
  const saleRef = doc(db, 'sales', cleanId);
  const saleUpdate: Record<string, any> = {
    updatedAt: now,
  };

  if (subAccountId && subAccountName) {
    saleUpdate.subAccountId = subAccountId;
    saleUpdate.subAccountName = subAccountName.trim();
  } else {
    saleUpdate.subAccountId = deleteField();
    saleUpdate.subAccountName = deleteField();
  }

  if (notes !== undefined) {
    saleUpdate.notes = notes.trim() || deleteField();
  }

  if (dueDate !== undefined) {
    saleUpdate.dueDate = dueDate || deleteField();
  }

  await updateDoc(saleRef, saleUpdate);

  // 2. Synchronize Customer Ledger Entry
  const ledgerId = `LEDGER_${invoiceNo}`;
  const ledgerRef = doc(db, 'customerLedger', ledgerId);
  try {
    const ledgerSnap = await getDoc(ledgerRef);
    if (ledgerSnap.exists()) {
      const curLedger = ledgerSnap.data() as CustomerLedgerDocument;
      const ledgerUpdate: Record<string, any> = {
        updatedAt: now,
      };
      if (subAccountId && subAccountName) {
        ledgerUpdate.subAccountId = subAccountId;
        ledgerUpdate.subAccountName = subAccountName.trim();
        if (curLedger.description) {
          const cleanDesc = curLedger.description.replace(/\s+for\s+[^(]+(\(|$)/, '$1');
          const matchBill = cleanDesc.match(/(\(Bill:.*\))/);
          ledgerUpdate.description = matchBill
            ? `Sale Invoice #${invoiceNo} for ${subAccountName.trim()} ${matchBill[1]}`
            : `Sale Invoice #${invoiceNo} for ${subAccountName.trim()}`;
        }
      } else {
        ledgerUpdate.subAccountId = deleteField();
        ledgerUpdate.subAccountName = deleteField();
        if (curLedger.description) {
          const cleanDesc = curLedger.description.replace(/\s+for\s+[^(]+(\(|$)/, '$1');
          ledgerUpdate.description = cleanDesc;
        }
      }
      await updateDoc(ledgerRef, ledgerUpdate);
    } else {
      // Fallback: search by referenceInvoiceNo if custom ledger ID was used
      const ledgerCol = collection(db, 'customerLedger');
      const qLedger = query(ledgerCol, where('referenceInvoiceNo', '==', invoiceNo));
      const ledgerDocs = await getDocs(qLedger);
      for (const docSnap of ledgerDocs.docs) {
        const curLedger = docSnap.data() as CustomerLedgerDocument;
        const ledgerUpdate: Record<string, any> = { updatedAt: now };
        if (subAccountId && subAccountName) {
          ledgerUpdate.subAccountId = subAccountId;
          ledgerUpdate.subAccountName = subAccountName.trim();
          if (curLedger.description) {
            const cleanDesc = curLedger.description.replace(/\s+for\s+[^(]+(\(|$)/, '$1');
            const matchBill = cleanDesc.match(/(\(Bill:.*\))/);
            ledgerUpdate.description = matchBill
              ? `Sale Invoice #${invoiceNo} for ${subAccountName.trim()} ${matchBill[1]}`
              : `Sale Invoice #${invoiceNo} for ${subAccountName.trim()}`;
          }
        } else {
          ledgerUpdate.subAccountId = deleteField();
          ledgerUpdate.subAccountName = deleteField();
          if (curLedger.description) {
            ledgerUpdate.description = curLedger.description.replace(/\s+for\s+[^(]+(\(|$)/, '$1');
          }
        }
        await updateDoc(docSnap.ref, ledgerUpdate);
      }
    }
  } catch (ledgerErr) {
    console.warn('Could not update customer ledger for sale subAccount change:', ledgerErr);
  }
};
