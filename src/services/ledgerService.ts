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
  type QueryDocumentSnapshot,
  type DocumentData,
} from 'firebase/firestore';
import { db } from '../config/firebase';
import type {
  CustomerDocument,
  CustomerLedgerDocument,
  PaymentDocument,
} from '../types/database';
import { logAuditEvent } from './auditService';
import { getBusinessTodayYMD } from '../utils/formatters';

export interface PaginatedLedgerResult {
  entries: CustomerLedgerDocument[];
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
}

export const LEDGER_PAGE_SIZE = 25;

export interface RecordCustomerPaymentInput {
  customerId: string;
  amount: number;
  paymentMode: 'cash' | 'bank_transfer' | 'cheque';
  transactionReference?: string;
  notes?: string;
  paymentDate?: string;
  receiptNo?: string;
  subAccountId?: string;
  subAccountName?: string;
  paymentSessionId?: string;
}

/**
 * ---------------------------------------------------------------------------------
 * FIRESTORE COST ACCOUNTING:
 * Operation: Record Customer / Sub-Shop Khata Payment
 * Transaction Reads: 2 reads (payments idempotency doc + customers/{customerId})
 * Transaction Writes: Exactly 3 writes (customers update + linked customerLedger + single cash payment)
 * Audit Logs: 1 write (asynchronous outside transaction)
 * ---------------------------------------------------------------------------------
 */
export const recordCustomerPaymentTransaction = async (
  input: RecordCustomerPaymentInput,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<{
  newBalance: number;
  subAccountNewBalance?: number;
  receiptNo: string;
  ledgerEntryId: string;
  paymentId: string;
  wasDuplicateReplay?: boolean;
}> => {
  if (!db) throw new Error('Firestore not initialized');
  if (!input.customerId) throw new Error('Customer ID is required');

  const paymentAmount = Math.round(Number(input.amount) * 100) / 100;
  if (isNaN(paymentAmount) || paymentAmount <= 0) {
    throw new Error('Payment amount must be a positive number');
  }

  const cleanSubId = input.subAccountId?.trim() || undefined;
  const cleanSessionId = input.paymentSessionId?.trim().replace(/[^a-zA-Z0-9_-]/g, '');

  const customerRef = doc(db, 'customers', input.customerId);
  const paymentRef = cleanSessionId
    ? doc(db, 'payments', cleanSessionId)
    : doc(collection(db, 'payments'));
  const ledgerRef = cleanSessionId
    ? doc(db, 'customerLedger', `LEDGER_${cleanSessionId}`)
    : doc(collection(db, 'customerLedger'));

  const now = new Date().toISOString();
  const paymentDate = input.paymentDate || getBusinessTodayYMD();

  const receiptNo =
    input.receiptNo?.trim() ||
    `RCP-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

  // Pre-compute current sub-shop pending balance (if sub-shop payment) so linked ledger snapshot
  // records exact post-payment sub-shop remaining balance without duplicating queries inside runTransaction
  let subPriorDebt: number | undefined = undefined;
  let preResolvedSubName = input.subAccountName?.trim() || undefined;
  if (cleanSubId) {
    try {
      const custPreSnap = await getDoc(customerRef);
      if (custPreSnap.exists()) {
        const custPre = custPreSnap.data() as CustomerDocument;
        const matchedSub = custPre.subAccounts?.find((s) => s.id === cleanSubId);
        if (matchedSub) {
          preResolvedSubName = matchedSub.name;
        }
        const { getCustomerAccountingDetails } = await import('./dueDateService');
        const accounting = await getCustomerAccountingDetails(
          input.customerId,
          Number(custPre.currentBalance) || 0,
          custPre.subAccounts || []
        );
        const subSummary = accounting.subAccountSummaries.get(cleanSubId);
        if (subSummary) {
          subPriorDebt = subSummary.remainingDebt;
        }
      }
    } catch (preErr) {
      console.warn('Pre-computation of sub-shop balance notice:', preErr);
    }
  }

  let finalBalance = 0;
  let finalReceiptNo = receiptNo;
  let subAccountNewBalance: number | undefined =
    subPriorDebt !== undefined ? Math.round((subPriorDebt - paymentAmount) * 100) / 100 : undefined;
  let customerName = 'Customer';
  let resolvedSubName = preResolvedSubName;
  let wasDuplicateReplay = false;

  await runTransaction(db, async (transaction) => {
    // 1. Transaction Reads (strictly before writes): idempotency check + customer profile
    const [existingPaySnap, customerSnap] = await Promise.all([
      transaction.get(paymentRef),
      transaction.get(customerRef),
    ]);

    if (!customerSnap.exists()) {
      throw new Error(`Customer with ID ${input.customerId} not found.`);
    }

    const customerData = customerSnap.data() as CustomerDocument;
    customerName = customerData.shopName || customerData.name;

    if (existingPaySnap.exists()) {
      const existingPay = existingPaySnap.data() as PaymentDocument;
      finalBalance = Number(customerData.currentBalance) || 0;
      finalReceiptNo = existingPay.receiptNo;
      wasDuplicateReplay = true;
      return;
    }

    if (cleanSubId && Array.isArray(customerData.subAccounts)) {
      const matchedSub = customerData.subAccounts.find((s) => s.id === cleanSubId);
      if (matchedSub) {
        resolvedSubName = matchedSub.name;
      }
    }

    const previousBalance = Number(customerData.currentBalance) || 0;

    // Credit payment decreases Main Wholesaler's Udhaar debt ONCE
    finalBalance = Math.round((previousBalance - paymentAmount) * 100) / 100;

    // 2. Transaction Write 1: Update Main Wholesaler running balance atomically
    transaction.update(customerRef, {
      currentBalance: finalBalance,
      updatedAt: now,
    });

    // 3. Transaction Write 2: Create single authoritative payment receipt
    const paymentDoc: PaymentDocument = {
      id: paymentRef.id,
      receiptNo: finalReceiptNo,
      targetType: 'customer_credit',
      referenceId: input.customerId,
      partyName: customerName,
      ...(cleanSubId ? { subAccountId: cleanSubId } : {}),
      ...(resolvedSubName ? { subAccountName: resolvedSubName } : {}),
      ...(cleanSessionId ? { paymentSessionId: cleanSessionId } : {}),
      amount: paymentAmount,
      paymentMode: input.paymentMode,
      transactionReference: input.transactionReference?.trim() || '',
      receivedByUserId: userId,
      paymentDate,
      notes: input.notes?.trim() || '',
      createdAt: now,
    };
    transaction.set(paymentRef, paymentDoc);

    // 4. Transaction Write 3: Create single linked ledger entry visible in both Main Wholesaler & Sub-Shop Khata
    const modeLabel = input.paymentMode.replace('_', ' ').toUpperCase();
    const notesSuffix = input.notes?.trim() ? ` — ${input.notes.trim()}` : '';
    const description = resolvedSubName
      ? `Payment Received through ${resolvedSubName} (${modeLabel})${notesSuffix}`
      : input.notes?.trim()
      ? `Payment Received: ${input.notes.trim()}`
      : `Khata Payment Received (${modeLabel})`;

    const ledgerEntry: CustomerLedgerDocument = {
      id: ledgerRef.id,
      customerId: input.customerId,
      customerName,
      entryType: 'credit', // Credit = Payment received, decreases debt
      referenceReceiptNo: finalReceiptNo,
      paymentId: paymentRef.id,
      ...(cleanSubId ? { subAccountId: cleanSubId } : {}),
      ...(resolvedSubName ? { subAccountName: resolvedSubName } : {}),
      ...(subAccountNewBalance !== undefined ? { subAccountRunningBalance: subAccountNewBalance } : {}),
      description,
      amount: paymentAmount,
      runningBalance: finalBalance,
      recordedByUserId: userId,
      recordedByEmail: userEmail,
      date: paymentDate,
      createdAt: now,
    };
    transaction.set(ledgerRef, ledgerEntry);
  });

  if (wasDuplicateReplay) {
    return {
      newBalance: finalBalance,
      subAccountNewBalance,
      receiptNo: finalReceiptNo,
      ledgerEntryId: ledgerRef.id,
      paymentId: paymentRef.id,
      wasDuplicateReplay: true,
    };
  }

  // Asynchronous Audit Log
  await logAuditEvent(
    'RECORD_CUSTOMER_PAYMENT',
    'customerLedger',
    resolvedSubName
      ? `Recorded payment of PKR ${paymentAmount} via sub-shop "${resolvedSubName}" for ${customerName}. Ref: ${finalReceiptNo}. New balance: PKR ${finalBalance}`
      : `Recorded payment of PKR ${paymentAmount} for ${customerName}. Ref: ${finalReceiptNo}. New balance: PKR ${finalBalance}`,
    finalReceiptNo,
    userId,
    userEmail
  );

  try {
    const { invalidateFinancialReportsCache } = await import('./financialReportService');
    invalidateFinancialReportsCache();
  } catch {
    // Graceful fallback for non-browser or test runner environments
  }

  try {
    const { invalidateCustomerCache } = await import('./customerService');
    invalidateCustomerCache();
  } catch {
    // Graceful fallback
  }

  try {
    const { syncCustomerPortal } = await import('./customerPortalService');
    syncCustomerPortal(input.customerId).catch((portalErr) =>
      console.warn('Customer portal sync notice after payment:', portalErr)
    );
  } catch {
    // Graceful fallback
  }

  return {
    newBalance: finalBalance,
    subAccountNewBalance,
    receiptNo: finalReceiptNo,
    ledgerEntryId: ledgerRef.id,
    paymentId: paymentRef.id,
    wasDuplicateReplay: false,
  };
};

/**
 * Pure helper to compute differential delta when setting or updating a customer's
 * Previous Paper Khata opening balance without overwriting existing invoice/payment activity.
 */
export const computeCustomerOpeningBalanceDelta = (params: {
  currentBalance: number;
  previousOpeningBalance: number;
  nextOpeningBalance: number;
}): {
  oldOpening: number;
  newOpening: number;
  delta: number;
  nextCurrentBalance: number;
} => {
  const oldOpening = Math.round((Number(params.previousOpeningBalance) || 0) * 100) / 100;
  const newOpening = Math.round((Number(params.nextOpeningBalance) || 0) * 100) / 100;
  const delta = Math.round((newOpening - oldOpening) * 100) / 100;
  const curBal = Math.round((Number(params.currentBalance) || 0) * 100) / 100;
  const nextCurrentBalance = Math.round((curBal + delta) * 100) / 100;
  return { oldOpening, newOpening, delta, nextCurrentBalance };
};

export interface CustomerOpeningBalanceInfo {
  openingBalance: number;
  ledgerDocId: string;
  exists: boolean;
  entry?: CustomerLedgerDocument;
}

export const getCanonicalCustomerOpeningLedgerId = (customerId: string): string =>
  `OPENING_CUST_${customerId}`;

/**
 * Retrieves a customer's existing customer-level Previous Paper Khata opening balance entry (if any).
 * Checks deterministic canonical doc ID first, then falls back to legacy non-sub-account opening rows.
 */
export const getCustomerOpeningBalanceInfo = async (
  customerId: string
): Promise<CustomerOpeningBalanceInfo> => {
  const canonicalId = getCanonicalCustomerOpeningLedgerId(customerId);
  if (!db || !customerId) {
    return { openingBalance: 0, ledgerDocId: canonicalId, exists: false };
  }

  try {
    const canonicalSnap = await getDoc(doc(db, 'customerLedger', canonicalId));
    if (canonicalSnap.exists()) {
      const data = canonicalSnap.data() as CustomerLedgerDocument;
      const amt = Math.round((Number(data.amount) || 0) * 100) / 100;
      const signed = data.entryType === 'credit' ? -amt : amt;
      return {
        openingBalance: signed,
        ledgerDocId: canonicalId,
        exists: true,
        entry: { ...data, id: canonicalSnap.id },
      };
    }

    // Fallback: inspect customerLedger docs for legacy random-ID opening entry
    const snap = await getDocs(
      query(collection(db, 'customerLedger'), where('customerId', '==', customerId), limit(200))
    );
    const matches: CustomerLedgerDocument[] = [];
    snap.forEach((d) => {
      const row = { ...(d.data() as CustomerLedgerDocument), id: d.id };
      const desc = (row.description || '').toLowerCase();
      const isSubOpening = row.id.startsWith('OPENING_SUB_') || Boolean(row.subAccountId);
      if (
        !isSubOpening &&
        !row.referenceInvoiceNo &&
        (row.id.startsWith('OPENING_CUST_') || desc.includes('opening balance'))
      ) {
        matches.push(row);
      }
    });

    if (matches.length > 0) {
      matches.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      const latest = matches[0];
      const amt = Math.round((Number(latest.amount) || 0) * 100) / 100;
      const signed = latest.entryType === 'credit' ? -amt : amt;
      return {
        openingBalance: signed,
        ledgerDocId: latest.id,
        exists: true,
        entry: latest,
      };
    }
  } catch (err) {
    console.warn(`Failed to load opening balance info for ${customerId}:`, err);
  }

  return { openingBalance: 0, ledgerDocId: canonicalId, exists: false };
};

/**
 * ---------------------------------------------------------------------------------
 * FIRESTORE COST ACCOUNTING:
 * Operation: Add or Update Customer Previous Paper Khata / Opening Balance
 * Transaction Reads: 2 reads (customers/{customerId} + existing opening ledger doc)
 * Transaction Writes: 2 writes (customers update + single idempotent opening ledger upsert/delete)
 * - Never overwrites existing invoices or payments; applies exact differential delta.
 * - Never creates duplicate opening-balance ledger entries on repeat edits.
 * ---------------------------------------------------------------------------------
 */
export const upsertCustomerOpeningBalanceTransaction = async (
  customerId: string,
  openingBalance: number,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<{
  newBalance: number;
  openingBalance: number;
  delta: number;
  ledgerDocId: string;
}> => {
  if (!db || !customerId) {
    throw new Error('Firestore not initialized or invalid customer ID');
  }

  const info = await getCustomerOpeningBalanceInfo(customerId);
  const targetLedgerId = info.ledgerDocId || getCanonicalCustomerOpeningLedgerId(customerId);
  const customerRef = doc(db, 'customers', customerId);
  const ledgerRef = doc(db, 'customerLedger', targetLedgerId);
  const now = new Date().toISOString();
  const dateStr = getBusinessTodayYMD();

  let finalBalance = 0;
  let finalDelta = 0;
  const cleanTargetOpening = Math.round((Number(openingBalance) || 0) * 100) / 100;
  let didModify = false;

  await runTransaction(db, async (transaction) => {
    const [customerSnap, existingLedgerSnap] = await Promise.all([
      transaction.get(customerRef),
      transaction.get(ledgerRef),
    ]);

    if (!customerSnap.exists()) {
      throw new Error(`Customer ${customerId} does not exist.`);
    }

    const customerData = customerSnap.data() as CustomerDocument;
    const prevCurrentBal = Number(customerData.currentBalance) || 0;

    let oldOpening = 0;
    let existingEntryData: CustomerLedgerDocument | undefined;
    if (existingLedgerSnap.exists()) {
      existingEntryData = existingLedgerSnap.data() as CustomerLedgerDocument;
      const amt = Math.round((Number(existingEntryData.amount) || 0) * 100) / 100;
      oldOpening = existingEntryData.entryType === 'credit' ? -amt : amt;
    }

    const { delta, nextCurrentBalance } = computeCustomerOpeningBalanceDelta({
      currentBalance: prevCurrentBal,
      previousOpeningBalance: oldOpening,
      nextOpeningBalance: cleanTargetOpening,
    });

    finalBalance = nextCurrentBalance;
    finalDelta = delta;

    // No-op guard if value is unchanged
    if (delta === 0 && existingLedgerSnap.exists() === (cleanTargetOpening !== 0)) {
      return;
    }

    didModify = true;

    transaction.update(customerRef, {
      currentBalance: nextCurrentBalance,
      updatedAt: now,
    });

    if (cleanTargetOpening === 0) {
      if (existingLedgerSnap.exists()) {
        transaction.delete(ledgerRef);
      }
    } else {
      const entry: CustomerLedgerDocument = {
        id: ledgerRef.id,
        customerId,
        customerName: customerData.shopName || customerData.name,
        entryType: cleanTargetOpening >= 0 ? 'debit' : 'credit',
        description: 'Opening Balance (Paper Khata Transfer)',
        amount: Math.abs(cleanTargetOpening),
        runningBalance: nextCurrentBalance,
        recordedByUserId: userId,
        recordedByEmail: userEmail,
        date: existingEntryData?.date || dateStr,
        createdAt: existingEntryData?.createdAt || now,
      };
      transaction.set(ledgerRef, entry);
    }
  });

  if (didModify) {
    try {
      const { invalidateFinancialReportsCache } = await import('./financialReportService');
      invalidateFinancialReportsCache();
    } catch {
      // non-fatal
    }
    try {
      const { invalidateCustomerCache } = await import('./customerService');
      invalidateCustomerCache();
    } catch {
      // non-fatal
    }
    try {
      const { syncCustomerPortal } = await import('./customerPortalService');
      syncCustomerPortal(customerId).catch((portalErr) =>
        console.warn('Customer portal sync notice after opening balance:', portalErr)
      );
    } catch {
      // non-fatal
    }

    await logAuditEvent(
      info.exists ? 'UPDATE_OPENING_BALANCE' : 'SET_OPENING_BALANCE',
      'customerLedger',
      `Set Previous Paper Khata opening balance of PKR ${cleanTargetOpening} (adjustment delta: PKR ${finalDelta}) for customer ${customerId}. New balance: PKR ${finalBalance}`,
      customerId,
      userId,
      userEmail
    );
  }

  return {
    newBalance: finalBalance,
    openingBalance: cleanTargetOpening,
    delta: finalDelta,
    ledgerDocId: targetLedgerId,
  };
};

/**
 * ---------------------------------------------------------------------------------
 * FIRESTORE COST ACCOUNTING:
 * Operation: Set Customer Opening Balance from Paper Registers
 * Delegates to deterministic idempotent upsertCustomerOpeningBalanceTransaction.
 * ---------------------------------------------------------------------------------
 */
export const setCustomerOpeningBalanceTransaction = async (
  customerId: string,
  openingBalance: number,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<void> => {
  if (!db || !customerId || openingBalance === 0) return;
  await upsertCustomerOpeningBalanceTransaction(
    customerId,
    openingBalance,
    userId,
    userEmail
  );
};

/**
 * ---------------------------------------------------------------------------------
 * FIRESTORE COST ACCOUNTING:
 * Operation: Manual Khata Balance Adjustment / Reconciliation
 * Transaction Reads: Exactly 1 document read (customers/{customerId})
 * Transaction Writes: Exactly 2 writes (customers update + customerLedger adjustment entry)
 * Audit Logs: 1 write (asynchronous outside transaction)
 * Total Reads: 1 | Total Writes: 3
 * ---------------------------------------------------------------------------------
 */
export const adjustCustomerBalanceTransaction = async (
  customerId: string,
  type: 'debit' | 'credit',
  amount: number,
  reason: string,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<number> => {
  if (!db || !customerId) throw new Error('Customer ID is required');

  const adjAmount = Math.abs(Number(amount));
  if (isNaN(adjAmount) || adjAmount <= 0) {
    throw new Error('Adjustment amount must be a positive number');
  }

  const customerRef = doc(db, 'customers', customerId);
  const ledgerRef = doc(collection(db, 'customerLedger'));
  const now = new Date().toISOString();
  let updatedBalance = 0;

  await runTransaction(db, async (transaction) => {
    const customerSnap = await transaction.get(customerRef);
    if (!customerSnap.exists()) {
      throw new Error(`Customer ${customerId} not found.`);
    }

    const customerData = customerSnap.data() as CustomerDocument;
    const currentBal = Number(customerData.currentBalance) || 0;

    updatedBalance =
      type === 'debit'
        ? Math.round((currentBal + adjAmount) * 100) / 100
        : Math.round((currentBal - adjAmount) * 100) / 100;

    transaction.update(customerRef, {
      currentBalance: updatedBalance,
      updatedAt: now,
    });

    const entry: CustomerLedgerDocument = {
      id: ledgerRef.id,
      customerId,
      customerName: customerData.shopName || customerData.name,
      entryType: type,
      description: `Manual Adjustment: ${reason.trim()}`,
      amount: adjAmount,
      runningBalance: updatedBalance,
      recordedByUserId: userId,
      recordedByEmail: userEmail,
      date: getBusinessTodayYMD(),
      createdAt: now,
    };
    transaction.set(ledgerRef, entry);
  });

  await logAuditEvent(
    'ADJUST_CUSTOMER_BALANCE',
    'customerLedger',
    `Adjusted balance for customer ${customerId} by ${type} ${adjAmount}. New balance: PKR ${updatedBalance}`,
    ledgerRef.id,
    userId,
    userEmail
  );

  return updatedBalance;
};

/**
 * Fetch paginated customer ledger entries.
 * Read cost: Exactly pageSize records (e.g. 25 reads).
 */
export const getCustomerLedgerPaginated = async (
  customerId: string,
  cursorDoc: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = LEDGER_PAGE_SIZE
): Promise<PaginatedLedgerResult> => {
  if (!db || !customerId) {
    return { entries: [], lastDoc: null, hasMore: false };
  }

  try {
    const ledgerRef = collection(db, 'customerLedger');
    let qConstraints: any[] = [
      where('customerId', '==', customerId),
      limit(pageSize + 1),
    ];

    if (cursorDoc) {
      qConstraints.push(startAfter(cursorDoc));
    }

    const q = query(ledgerRef, ...qConstraints);
    const snap = await getDocs(q);

    let docs = snap.docs;
    const hasMore = docs.length > pageSize;
    if (hasMore) {
      docs = docs.slice(0, pageSize);
    }

    const entries: CustomerLedgerDocument[] = docs.map((d) => ({
      ...(d.data() as CustomerLedgerDocument),
      id: d.id,
    }));

    // In-memory sort by date descending
    entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const lastDoc = docs.length > 0 ? docs[docs.length - 1] : null;

    return {
      entries,
      lastDoc,
      hasMore,
    };
  } catch (err) {
    console.error(`Error fetching customer ledger for ${customerId}:`, err);
    return { entries: [], lastDoc: null, hasMore: false };
  }
};

