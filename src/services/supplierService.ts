import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  limit,
  startAfter,
  runTransaction,
  type QueryDocumentSnapshot,
  type DocumentData,
} from 'firebase/firestore';
import { db } from '../config/firebase';
import type { SupplierDocument, PurchaseDocument, PaymentDocument } from '../types/database';
import type { RecordSupplierPaymentInput } from '../types/reports';
import { logAuditEvent } from './auditService';
import { updateInventorySummaryDeltas } from './summaryService';
import { getBusinessTodayYMD } from '../utils/formatters';
import { normalizePurchaseSearchText } from '../utils/purchaseFormHelpers';

export interface SupplierFilters {
  status?: 'all' | 'active' | 'inactive';
  searchTerm?: string;
}

export interface PaginatedSuppliersResult {
  suppliers: SupplierDocument[];
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
}

export const SUPPLIER_PAGE_SIZE = 25;

let cachedActiveSuppliers: SupplierDocument[] | null = null;
let lastSuppliersCacheTime = 0;
const SUPPLIERS_CACHE_TTL = 3 * 60 * 1000; // 3 mins

export const invalidateSuppliersCache = () => {
  cachedActiveSuppliers = null;
  lastSuppliersCacheTime = 0;
};

export const getActiveSuppliersForDropdown = async (forceRefresh = false): Promise<SupplierDocument[]> => {
  const now = Date.now();
  if (!forceRefresh && cachedActiveSuppliers && now - lastSuppliersCacheTime < SUPPLIERS_CACHE_TTL) {
    return cachedActiveSuppliers;
  }

  if (!db) return [];

  try {
    const q = query(collection(db, 'suppliers'), where('isActive', '==', true), limit(50));
    const snap = await getDocs(q);

    const suppliers: SupplierDocument[] = snap.docs.map((d) => ({
      ...(d.data() as SupplierDocument),
      id: d.id,
    }));

    suppliers.sort((a, b) => a.companyName.localeCompare(b.companyName));

    cachedActiveSuppliers = suppliers;
    lastSuppliersCacheTime = now;
    return suppliers;
  } catch (err) {
    console.error('Error fetching suppliers for dropdown:', err);
    return cachedActiveSuppliers || [];
  }
};

export const getSuppliersPaginated = async (
  filters: SupplierFilters = {},
  cursorDoc: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = SUPPLIER_PAGE_SIZE
): Promise<PaginatedSuppliersResult> => {
  if (!db) {
    return { suppliers: [], lastDoc: null, hasMore: false };
  }

  try {
    const suppliersRef = collection(db, 'suppliers');
    let qConstraints: any[] = [];

    if (filters.status === 'active') {
      qConstraints.push(where('isActive', '==', true));
    } else if (filters.status === 'inactive') {
      qConstraints.push(where('isActive', '==', false));
    }

    if (cursorDoc) {
      qConstraints.push(startAfter(cursorDoc));
    }

    qConstraints.push(limit(pageSize + 1));

    const q = query(suppliersRef, ...qConstraints);
    const snap = await getDocs(q);

    let docs = snap.docs;
    const hasMore = docs.length > pageSize;
    if (hasMore) {
      docs = docs.slice(0, pageSize);
    }

    let suppliers: SupplierDocument[] = docs.map((d) => ({
      ...(d.data() as SupplierDocument),
      id: d.id,
    }));

    if (filters.searchTerm && filters.searchTerm.trim()) {
      const term = normalizePurchaseSearchText(filters.searchTerm);
      const compactTerm = term.replace(/\s+/g, '');
      suppliers = suppliers.filter((s) =>
        [s.companyName, s.contactPerson, s.phone, s.email || ''].some((val) => {
          const norm = normalizePurchaseSearchText(val);
          return norm.includes(term) || norm.replace(/\s+/g, '').includes(compactTerm);
        })
      );
    }

    const lastDoc = docs.length > 0 ? docs[docs.length - 1] : null;

    return {
      suppliers,
      lastDoc,
      hasMore,
    };
  } catch (err) {
    console.error('Error fetching paginated suppliers:', err);
    return { suppliers: [], lastDoc: null, hasMore: false };
  }
};

export const getSupplierById = async (id: string): Promise<SupplierDocument | null> => {
  if (!db || !id) return null;

  try {
    const docRef = doc(db, 'suppliers', id);
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    return { ...(snap.data() as SupplierDocument), id: snap.id };
  } catch (err) {
    console.error(`Error fetching supplier ${id}:`, err);
    return null;
  }
};

export const getSupplierPurchases = async (
  supplierId: string,
  limitCount = 500
): Promise<PurchaseDocument[]> => {
  if (!db || !supplierId) return [];

  try {
    const q = query(
      collection(db, 'purchases'),
      where('supplierId', '==', supplierId),
      limit(limitCount)
    );
    const snap = await getDocs(q);

    const list: PurchaseDocument[] = snap.docs.map((d) => ({
      ...(d.data() as PurchaseDocument),
      id: d.id,
    }));

    list.sort((a, b) => {
      const dateDiff = new Date(b.purchaseDate).getTime() - new Date(a.purchaseDate).getTime();
      if (dateDiff !== 0) return dateDiff;
      const createdDiff =
        new Date(b.createdAt || b.purchaseDate).getTime() -
        new Date(a.createdAt || a.purchaseDate).getTime();
      if (createdDiff !== 0) return createdDiff;
      return b.id.localeCompare(a.id);
    });
    return list;
  } catch (err) {
    console.error('Error fetching supplier purchases:', err);
    return [];
  }
};

/**
 * Fetches recorded settlement payments made to a specific supplier (newest-first).
 */
export const getSupplierPayments = async (
  supplierId: string,
  limitCount = 500
): Promise<PaymentDocument[]> => {
  if (!db || !supplierId) return [];

  try {
    const q = query(
      collection(db, 'payments'),
      where('referenceId', '==', supplierId),
      limit(limitCount)
    );
    const snap = await getDocs(q);

    const list: PaymentDocument[] = snap.docs
      .map((d) => ({ ...(d.data() as PaymentDocument), id: d.id }))
      .filter((p) => p.targetType === 'supplier_payable');

    list.sort((a, b) => {
      const dateDiff =
        new Date(b.paymentDate || b.createdAt).getTime() -
        new Date(a.paymentDate || a.createdAt).getTime();
      if (dateDiff !== 0) return dateDiff;
      const createdDiff =
        new Date(b.createdAt || b.paymentDate).getTime() -
        new Date(a.createdAt || a.paymentDate).getTime();
      if (createdDiff !== 0) return createdDiff;
      return b.id.localeCompare(a.id);
    });

    return list;
  } catch (err) {
    console.error('Error fetching supplier payments:', err);
    return [];
  }
};

export const validateAndComputeSupplierPayment = (
  previousBalance: number,
  rawAmount: number
): {
  isValid: boolean;
  error?: string;
  paymentAmount: number;
  remainingBalance: number;
} => {
  const prevBal = Math.round((Number(previousBalance) || 0) * 100) / 100;
  const paymentAmount = Math.round((Number(rawAmount) || 0) * 100) / 100;

  if (!isFinite(paymentAmount) || isNaN(paymentAmount) || paymentAmount <= 0) {
    return {
      isValid: false,
      error: 'Payment amount must be a positive number greater than zero.',
      paymentAmount: 0,
      remainingBalance: prevBal,
    };
  }

  if (prevBal <= 0) {
    return {
      isValid: false,
      error: 'This supplier has no outstanding payable balance to settle.',
      paymentAmount,
      remainingBalance: prevBal,
    };
  }

  if (paymentAmount - prevBal > 0.005) {
    return {
      isValid: false,
      error: `Payment amount (PKR ${paymentAmount.toLocaleString()}) cannot exceed current payable balance (PKR ${prevBal.toLocaleString()}).`,
      paymentAmount,
      remainingBalance: prevBal,
    };
  }

  const remainingBalance = Math.max(
    0,
    Math.round((prevBal - paymentAmount) * 100) / 100
  );
  return {
    isValid: true,
    paymentAmount,
    remainingBalance,
  };
};

export interface CreateSupplierInput {
  companyName: string;
  contactPerson: string;
  phone: string;
  email?: string;
  address?: string;
  currentBalance?: number;
  isActive?: boolean;
}

export const createSupplier = async (
  input: CreateSupplierInput,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<SupplierDocument> => {
  if (!db) throw new Error('Firestore not initialized');

  const supRef = doc(collection(db, 'suppliers'));
  const now = new Date().toISOString();

  const newSupplier: SupplierDocument = {
    id: supRef.id,
    companyName: input.companyName.trim(),
    contactPerson: input.contactPerson.trim(),
    phone: input.phone.trim(),
    email: input.email?.trim() || '',
    address: input.address?.trim() || '',
    currentBalance: Number(input.currentBalance) || 0,
    isActive: input.isActive !== false,
    createdAt: now,
  };

  await setDoc(supRef, newSupplier);
  invalidateSuppliersCache();

  if (newSupplier.isActive) {
    await updateInventorySummaryDeltas({ suppliersDelta: 1 });
  }

  await logAuditEvent(
    'CREATE_SUPPLIER',
    'suppliers',
    `Created supplier: ${newSupplier.companyName} (${newSupplier.contactPerson})`,
    newSupplier.id,
    userId,
    userEmail
  );

  return newSupplier;
};

export const updateSupplier = async (
  id: string,
  updates: Partial<CreateSupplierInput>,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<SupplierDocument> => {
  if (!db) throw new Error('Firestore not initialized');

  const existing = await getSupplierById(id);
  if (!existing) throw new Error('Supplier not found');

  const supRef = doc(db, 'suppliers', id);
  const updatedData: Partial<SupplierDocument> = {
    ...updates,
    ...(updates.companyName && { companyName: updates.companyName.trim() }),
    ...(updates.contactPerson && { contactPerson: updates.contactPerson.trim() }),
    ...(updates.phone && { phone: updates.phone.trim() }),
    ...(updates.email !== undefined && { email: updates.email.trim() }),
    ...(updates.address !== undefined && { address: updates.address.trim() }),
    ...(updates.currentBalance !== undefined && { currentBalance: Number(updates.currentBalance) }),
  };

  await updateDoc(supRef, updatedData);
  invalidateSuppliersCache();

  await logAuditEvent(
    'UPDATE_SUPPLIER',
    'suppliers',
    `Updated supplier: ${updates.companyName || existing.companyName}`,
    id,
    userId,
    userEmail
  );

  return { ...existing, ...updatedData } as SupplierDocument;
};

export const toggleSupplierStatus = async (
  id: string,
  isActive: boolean,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<void> => {
  if (!db) return;

  const supRef = doc(db, 'suppliers', id);
  await updateDoc(supRef, { isActive });
  invalidateSuppliersCache();

  await updateInventorySummaryDeltas({
    suppliersDelta: isActive ? 1 : -1,
  });

  await logAuditEvent(
    'TOGGLE_SUPPLIER_STATUS',
    'suppliers',
    `Supplier ${id} marked as ${isActive ? 'Active' : 'Inactive'}`,
    id,
    userId,
    userEmail
  );
};

export const deleteSupplier = async (
  id: string,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<void> => {
  if (!db || !id) throw new Error('Firestore not initialized');

  const existing = await getSupplierById(id);
  if (!existing) return;

  const supRef = doc(db, 'suppliers', id);
  await deleteDoc(supRef);
  invalidateSuppliersCache();

  if (existing.isActive) {
    await updateInventorySummaryDeltas({ suppliersDelta: -1 });
  }

  await logAuditEvent(
    'DELETE_SUPPLIER',
    'suppliers',
    `Deleted supplier: ${existing.companyName} (${existing.contactPerson || id})`,
    id,
    userId,
    userEmail
  );
};

/**
 * ---------------------------------------------------------------------------------
 * FIRESTORE COST ACCOUNTING:
 * Operation: Record Supplier Khata / Settlement Payment
 * Transaction Reads: Exactly 1 document read (suppliers/{supplierId})
 * Transaction Writes: Exactly 2 writes (suppliers update + payments create)
 * Audit Logs: 1 write (asynchronous outside transaction)
 * Total Reads: 1 | Total Writes: 3
 * ---------------------------------------------------------------------------------
 */
export const recordSupplierPaymentTransaction = async (
  input: RecordSupplierPaymentInput,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<{
  newBalance: number;
  receiptNo: string;
  paymentId: string;
  wasDuplicateReplay?: boolean;
}> => {
  if (!db) throw new Error('Firestore not initialized');
  if (!input.supplierId) throw new Error('Supplier ID is required');

  const paymentAmount = Math.round((Number(input.amount) || 0) * 100) / 100;
  if (isNaN(paymentAmount) || paymentAmount <= 0) {
    throw new Error('Payment amount must be a positive number');
  }

  const cleanSessionId = input.paymentSessionId?.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  const supplierRef = doc(db, 'suppliers', input.supplierId);
  const paymentRef = cleanSessionId
    ? doc(db, 'payments', cleanSessionId)
    : doc(collection(db, 'payments'));
  const now = new Date().toISOString();
  const paymentDate = input.paymentDate || getBusinessTodayYMD();

  const receiptNo =
    input.receiptNo?.trim() ||
    `SUP-PAY-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

  let finalBalance = 0;
  let finalReceiptNo = receiptNo;
  let supplierName = 'Supplier';
  let wasDuplicateReplay = false;

  await runTransaction(db, async (transaction) => {
    const [existingPaySnap, supplierSnap] = await Promise.all([
      cleanSessionId ? transaction.get(paymentRef) : Promise.resolve(null),
      transaction.get(supplierRef),
    ]);

    if (!supplierSnap.exists()) {
      throw new Error(`Supplier with ID ${input.supplierId} not found.`);
    }

    const supplierData = supplierSnap.data() as SupplierDocument;
    supplierName = supplierData.companyName;
    const previousBalance = Number(supplierData.currentBalance) || 0;

    if (existingPaySnap && existingPaySnap.exists()) {
      const existingPay = existingPaySnap.data() as PaymentDocument;
      finalBalance = previousBalance;
      finalReceiptNo = existingPay.receiptNo;
      wasDuplicateReplay = true;
      return;
    }

    const check = validateAndComputeSupplierPayment(previousBalance, paymentAmount);
    if (!check.isValid) {
      throw new Error(check.error || 'Invalid payment amount.');
    }

    // Supplier settlement payment decreases the debt owed to supplier
    finalBalance = check.remainingBalance;

    // 1. Transaction Write: Decrement supplier payable balance
    transaction.update(supplierRef, {
      currentBalance: finalBalance,
      updatedAt: now,
    });

    // 2. Transaction Write: Append-only payment document
    const paymentDoc: PaymentDocument = {
      id: paymentRef.id,
      receiptNo: finalReceiptNo,
      targetType: 'supplier_payable',
      referenceId: input.supplierId,
      partyName: supplierName,
      amount: check.paymentAmount,
      paymentMode: input.paymentMode,
      transactionReference: input.transactionReference?.trim() || '',
      receivedByUserId: userId,
      paymentDate,
      notes: input.notes?.trim() || '',
      createdAt: now,
    };
    transaction.set(paymentRef, paymentDoc);
  });

  if (wasDuplicateReplay) {
    return {
      newBalance: finalBalance,
      receiptNo: finalReceiptNo,
      paymentId: paymentRef.id,
      wasDuplicateReplay: true,
    };
  }

  invalidateSuppliersCache();

  try {
    const { invalidateFinancialReportsCache } = await import('./financialReportService');
    invalidateFinancialReportsCache();
  } catch {
    // Graceful fallback for non-browser or test runner environments
  }

  try {
    const { invalidateClosingCache } = await import('./dailyCashClosingService');
    invalidateClosingCache();
  } catch {
    // Graceful fallback
  }

  await logAuditEvent(
    'SUPPLIER_PAYMENT',
    'suppliers',
    `Recorded payment of PKR ${paymentAmount} to ${supplierName} (Receipt: ${finalReceiptNo}, Mode: ${input.paymentMode})`,
    input.supplierId,
    userId,
    userEmail
  );

  return {
    newBalance: finalBalance,
    receiptNo: finalReceiptNo,
    paymentId: paymentRef.id,
    wasDuplicateReplay: false,
  };
};

