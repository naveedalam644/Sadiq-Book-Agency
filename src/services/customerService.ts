import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  runTransaction,
  query,
  where,
  limit,
  startAfter,
  type QueryDocumentSnapshot,
  type DocumentData,
} from 'firebase/firestore';
import { db } from '../config/firebase';
import type {
  CustomerDocument,
  CustomerType,
  CustomerSubAccount,
  CustomerLedgerDocument,
} from '../types/database';
import { logAuditEvent } from './auditService';
import {
  setCustomerOpeningBalanceTransaction,
  upsertCustomerOpeningBalanceTransaction,
} from './ledgerService';
import { getBusinessTodayYMD } from '../utils/formatters';
import {
  generatePortalCode,
  generateDefaultPortalPin,
  syncCustomerPortal,
} from './customerPortalService';

export interface CustomerFilters {
  type?: CustomerType | 'all';
  status?: 'all' | 'active' | 'inactive';
  balanceStatus?: 'all' | 'has_balance' | 'zero_balance' | 'advance';
  searchTerm?: string;
}

export interface PaginatedCustomersResult {
  customers: CustomerDocument[];
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
  isSearchMode?: boolean;
  totalMatches?: number;
}

export const CUSTOMER_PAGE_SIZE = 25;

// In-memory cache for POS customer selection dropdowns and unified customer search index
let cachedActiveCustomers: CustomerDocument[] | null = null;
let lastCustomerCacheTime = 0;
let customerSearchIndexCache: { data: CustomerDocument[]; timestamp: number } | null = null;
let inflightCustomerIndexPromise: Promise<CustomerDocument[]> | null = null;
const CUSTOMER_CACHE_TTL = 3 * 60 * 1000; // 3 minutes TTL

export const invalidateCustomerCache = () => {
  cachedActiveCustomers = null;
  lastCustomerCacheTime = 0;
  customerSearchIndexCache = null;
};

/**
 * Normalizes customer search tokens so spaces/hyphens/case variations match cleanly.
 */
export const normalizeCustomerSearchText = (value?: string): string => {
  if (!value) return '';
  return String(value)
    .toLowerCase()
    .replace(/[-_\s]+/g, ' ')
    .trim();
};

/**
 * Evaluates whether a Customer matches all active search and filter criteria.
 */
export const matchesCustomerFilters = (
  c: CustomerDocument,
  filters: CustomerFilters = {}
): boolean => {
  if (filters.status === 'active' && !c.isActive) return false;
  if (filters.status === 'inactive' && c.isActive) return false;

  if (filters.type && filters.type !== 'all' && c.type !== filters.type) {
    return false;
  }

  if (filters.balanceStatus && filters.balanceStatus !== 'all') {
    const bal = c.currentBalance || 0;
    if (filters.balanceStatus === 'has_balance' && !(bal > 0)) return false;
    if (filters.balanceStatus === 'zero_balance' && bal !== 0) return false;
    if (filters.balanceStatus === 'advance' && !(bal < 0)) return false;
  }

  if (filters.searchTerm && filters.searchTerm.trim()) {
    const term = normalizeCustomerSearchText(filters.searchTerm);
    const compactTerm = term.replace(/\s+/g, '');

    const fields: Array<string | undefined> = [
      c.name,
      c.shopName,
      c.phone,
      c.secondaryPhone,
      c.city,
      c.address,
      c.id,
      c.portalCode,
    ];

    if (Array.isArray(c.subAccounts)) {
      for (const sub of c.subAccounts) {
        fields.push(sub.name, sub.contactPerson, sub.phone, sub.city, sub.address);
      }
    }

    const matched = fields.some((raw) => {
      if (!raw) return false;
      const norm = normalizeCustomerSearchText(raw);
      if (!norm) return false;
      return norm.includes(term) || norm.replace(/\s+/g, '').includes(compactTerm);
    });
    if (!matched) return false;
  }

  return true;
};

/**
 * Deduplicates customer records by ID, filters across all matching criteria,
 * and sorts deterministically without creating duplicates.
 */
export const filterAndSortCustomers = (
  customers: CustomerDocument[],
  filters: CustomerFilters = {}
): CustomerDocument[] => {
  const uniqueById = new Map<string, CustomerDocument>();
  for (const c of customers) {
    if (c && c.id && !uniqueById.has(c.id)) {
      uniqueById.set(c.id, c);
    }
  }

  const matched = Array.from(uniqueById.values()).filter((c) =>
    matchesCustomerFilters(c, filters)
  );

  matched.sort((a, b) => {
    const nameA = (a.shopName || a.name || '').toLowerCase();
    const nameB = (b.shopName || b.name || '').toLowerCase();
    const nameCmp = nameA.localeCompare(nameB);
    if (nameCmp !== 0) return nameCmp;
    return (b.createdAt || '').localeCompare(a.createdAt || '');
  });

  return matched;
};

const getCachedAllCustomersIndex = async (): Promise<CustomerDocument[]> => {
  if (!db) return [];

  if (
    customerSearchIndexCache &&
    Date.now() - customerSearchIndexCache.timestamp < CUSTOMER_CACHE_TTL
  ) {
    return customerSearchIndexCache.data;
  }

  if (inflightCustomerIndexPromise) {
    return inflightCustomerIndexPromise;
  }

  inflightCustomerIndexPromise = (async () => {
    const allCustomers: CustomerDocument[] = [];
    const seenIds = new Set<string>();
    const customersRef = collection(db!, 'customers');
    const BATCH_SIZE = 500;
    let scanCursor: QueryDocumentSnapshot<DocumentData> | null = null;
    let hasMore = true;

    while (hasMore) {
      const constraints: any[] = [];
      if (scanCursor) constraints.push(startAfter(scanCursor));
      constraints.push(limit(BATCH_SIZE));

      const snap = await getDocs(query(customersRef, ...constraints));
      if (snap.empty) break;

      for (const d of snap.docs) {
        if (!seenIds.has(d.id)) {
          seenIds.add(d.id);
          allCustomers.push({ ...(d.data() as CustomerDocument), id: d.id });
        }
      }

      if (snap.docs.length < BATCH_SIZE) {
        hasMore = false;
      } else {
        scanCursor = snap.docs[snap.docs.length - 1];
      }
    }

    customerSearchIndexCache = { data: allCustomers, timestamp: Date.now() };
    return allCustomers;
  })().finally(() => {
    inflightCustomerIndexPromise = null;
  });

  return inflightCustomerIndexPromise;
};

export const getActiveCustomersForDropdown = async (
  forceRefresh = false,
  type?: CustomerType
): Promise<CustomerDocument[]> => {
  const now = Date.now();
  if (!forceRefresh && cachedActiveCustomers && now - lastCustomerCacheTime < CUSTOMER_CACHE_TTL) {
    if (type) {
      return cachedActiveCustomers.filter((c) => c.type === type);
    }
    return cachedActiveCustomers;
  }

  if (!db) return [];

  try {
    const q = query(
      collection(db, 'customers'),
      where('isActive', '==', true),
      limit(100)
    );
    const snap = await getDocs(q);

    const customers: CustomerDocument[] = snap.docs.map((d) => ({
      ...(d.data() as CustomerDocument),
      id: d.id,
    }));

    customers.sort((a, b) => (a.shopName || a.name).localeCompare(b.shopName || b.name));

    cachedActiveCustomers = customers;
    lastCustomerCacheTime = now;

    if (type) {
      return customers.filter((c) => c.type === type);
    }
    return customers;
  } catch (err) {
    console.error('Error fetching customers for dropdown:', err);
    return cachedActiveCustomers || [];
  }
};

export const checkCustomerPhoneUnique = async (
  phone: string,
  excludeCustomerId?: string
): Promise<boolean> => {
  if (!db || !phone.trim()) return true;

  try {
    const q = query(
      collection(db, 'customers'),
      where('phone', '==', phone.trim()),
      limit(2)
    );
    const snap = await getDocs(q);

    if (snap.empty) return true;
    if (excludeCustomerId && snap.docs.length === 1 && snap.docs[0].id === excludeCustomerId) {
      return true;
    }
    return false;
  } catch (err) {
    console.error('Error checking customer phone uniqueness:', err);
    return true;
  }
};

export const getCustomersPaginated = async (
  filters: CustomerFilters = {},
  cursorDoc: QueryDocumentSnapshot<DocumentData> | null = null,
  pageSize = CUSTOMER_PAGE_SIZE
): Promise<PaginatedCustomersResult> => {
  if (!db) {
    return { customers: [], lastDoc: null, hasMore: false, isSearchMode: false };
  }

  try {
    const customersRef = collection(db, 'customers');
    const hasSearchTerm = Boolean(filters.searchTerm && filters.searchTerm.trim());
    const hasBalanceFilter = Boolean(filters.balanceStatus && filters.balanceStatus !== 'all');

    // Global Search / Balance Filter Mode: search complete customer dataset once via 3-minute cache
    // and show ALL matching customers together without requiring Next Page navigation.
    if (hasSearchTerm || hasBalanceFilter) {
      const allCustomers = await getCachedAllCustomersIndex();
      const matched = filterAndSortCustomers(allCustomers, filters);

      return {
        customers: matched,
        lastDoc: null,
        hasMore: false,
        isSearchMode: true,
        totalMatches: matched.length,
      };
    }

    // Standard Paginated Listing Mode (when search & balance filters are cleared)
    const qConstraints: any[] = [];

    if (filters.status === 'active') {
      qConstraints.push(where('isActive', '==', true));
    } else if (filters.status === 'inactive') {
      qConstraints.push(where('isActive', '==', false));
    }

    if (filters.type && filters.type !== 'all') {
      qConstraints.push(where('type', '==', filters.type));
    }

    if (cursorDoc) {
      qConstraints.push(startAfter(cursorDoc));
    }

    qConstraints.push(limit(pageSize + 1));

    const q = query(customersRef, ...qConstraints);
    const snap = await getDocs(q);

    let docs = snap.docs;
    const hasMore = docs.length > pageSize;
    if (hasMore) {
      docs = docs.slice(0, pageSize);
    }

    const customers: CustomerDocument[] = docs.map((docSnap) => ({
      ...(docSnap.data() as CustomerDocument),
      id: docSnap.id,
    }));

    const lastDoc = docs.length > 0 ? docs[docs.length - 1] : null;

    return {
      customers,
      lastDoc,
      hasMore,
      isSearchMode: false,
    };
  } catch (err) {
    console.error('Error fetching paginated customers:', err);
    return { customers: [], lastDoc: null, hasMore: false, isSearchMode: false };
  }
};

export const getCustomerById = async (id: string): Promise<CustomerDocument | null> => {
  if (!db || !id) return null;

  try {
    const docRef = doc(db, 'customers', id);
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    return { ...(snap.data() as CustomerDocument), id: snap.id };
  } catch (err) {
    console.error(`Error fetching customer ${id}:`, err);
    return null;
  }
};

export interface CreateCustomerInput {
  name: string;
  type: CustomerType;
  phone: string;
  secondaryPhone?: string;
  shopName?: string;
  address?: string;
  city?: string;
  discountPercentage?: number;
  creditLimit?: number;
  creditDays?: number;
  initialBalance?: number; // Opening balance from paper registers
  notes?: string;
  portalCode?: string;
  portalPassword?: string;
  portalEnabled?: boolean;
  subAccounts?: CustomerSubAccount[];
}

export const createCustomer = async (
  input: CreateCustomerInput,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<CustomerDocument> => {
  if (!db) throw new Error('Firestore not initialized');

  // Contact phone number can be shared across multiple shops/accounts (e.g. same wholesaler owner)

  const custRef = doc(collection(db, 'customers'));
  const now = new Date().toISOString();
  const initBal = Number(input.initialBalance) || 0;

  const portalCode = input.portalCode?.trim().toLowerCase() || generatePortalCode();
  const portalPassword = input.portalPassword?.trim() || generateDefaultPortalPin();
  const portalEnabled = input.portalEnabled !== false;

  const newCustomer: CustomerDocument = {
    id: custRef.id,
    name: input.name.trim() || (input.type === 'parchon' ? 'Walk-in Retail Customer' : 'Customer'),
    type: input.type,
    phone: input.phone.trim(),
    secondaryPhone: input.secondaryPhone?.trim() || '',
    shopName: input.shopName?.trim() || '',
    address: input.address?.trim() || '',
    city: input.city?.trim() || '',
    discountPercentage:
      input.type === 'marketshop' ? Math.max(0, Math.min(100, Number(input.discountPercentage) || 0)) : 0,
    creditLimit:
      input.type === 'parchon' ? Math.max(0, Number(input.creditLimit) || 0) : Math.max(0, Number(input.creditLimit) || 50000),
    creditDays: input.creditDays ? Math.max(0, Number(input.creditDays)) : 0,
    currentBalance: 0, // Initialized to 0; opening balance set via transaction below
    isActive: true,
    notes: input.notes?.trim() || '',
    portalCode,
    portalPassword,
    portalEnabled,
    subAccounts: input.subAccounts || [],
    createdAt: now,
    updatedAt: now,
  };

  // Standard non-transactional write for customer record
  await setDoc(custRef, newCustomer);
  invalidateCustomerCache();

  // If opening balance > 0 or < 0, record opening balance via double-entry transaction
  if (initBal !== 0) {
    try {
      await setCustomerOpeningBalanceTransaction(newCustomer.id, initBal, userId, userEmail);
      newCustomer.currentBalance = initBal;
    } catch (ledgerErr) {
      console.warn('Customer created but opening balance ledger record failed:', ledgerErr);
    }
  }

  // Asynchronously initialize the public Khata portal in the background
  syncCustomerPortal(newCustomer.id).catch((portalErr) =>
    console.warn('Initial portal sync notice:', portalErr)
  );

  await logAuditEvent(
    'CREATE_CUSTOMER',
    'customers',
    `Created customer: ${newCustomer.name} (${newCustomer.shopName || newCustomer.type}) with balance ${newCustomer.currentBalance}`,
    newCustomer.id,
    userId,
    userEmail
  );

  return newCustomer;
};

export const updateCustomer = async (
  id: string,
  updates: Partial<CreateCustomerInput>,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<CustomerDocument> => {
  if (!db) throw new Error('Firestore not initialized');

  const existing = await getCustomerById(id);
  if (!existing) throw new Error('Customer not found');

  // Contact phone number can be shared across multiple shops/accounts (e.g. same wholesaler owner)

  const payload: Partial<CustomerDocument> = {
    updatedAt: new Date().toISOString(),
  };

  if (updates.name !== undefined) payload.name = updates.name.trim();
  if (updates.type !== undefined) payload.type = updates.type;
  if (updates.phone !== undefined) payload.phone = updates.phone.trim();
  if (updates.secondaryPhone !== undefined) payload.secondaryPhone = updates.secondaryPhone.trim() || '';
  if (updates.shopName !== undefined) payload.shopName = updates.shopName.trim() || '';
  if (updates.address !== undefined) payload.address = updates.address.trim() || '';
  if (updates.city !== undefined) payload.city = updates.city.trim() || '';
  if (updates.discountPercentage !== undefined) {
    payload.discountPercentage = Math.max(0, Math.min(100, Number(updates.discountPercentage) || 0));
  }
  if (updates.creditLimit !== undefined) {
    payload.creditLimit = Math.max(0, Number(updates.creditLimit) || 0);
  }
  if (updates.creditDays !== undefined) {
    payload.creditDays = updates.creditDays ? Math.max(0, Number(updates.creditDays)) : 0;
  }
  if (updates.notes !== undefined) payload.notes = updates.notes.trim() || '';
  if (updates.portalCode !== undefined) payload.portalCode = updates.portalCode.trim().toLowerCase();
  if (updates.portalPassword !== undefined) payload.portalPassword = updates.portalPassword.trim();
  if (updates.portalEnabled !== undefined) payload.portalEnabled = updates.portalEnabled;
  if (updates.subAccounts !== undefined) payload.subAccounts = updates.subAccounts;

  const docRef = doc(db, 'customers', id);
  await updateDoc(docRef, payload);

  let updatedBalance = existing.currentBalance;
  if (updates.initialBalance !== undefined) {
    const res = await upsertCustomerOpeningBalanceTransaction(
      id,
      Number(updates.initialBalance) || 0,
      userId,
      userEmail
    );
    updatedBalance = res.newBalance;
  }

  invalidateCustomerCache();

  // Asynchronously synchronize Khata portal
  syncCustomerPortal(id).catch((portalErr) =>
    console.warn('Customer update portal sync notice:', portalErr)
  );

  await logAuditEvent(
    'UPDATE_CUSTOMER',
    'customers',
    `Updated customer: ${existing.name} (${existing.shopName || id})`,
    id,
    userId,
    userEmail
  );

  return { ...existing, ...payload, currentBalance: updatedBalance };
};

export const toggleCustomerStatus = async (
  id: string,
  isActive: boolean,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<void> => {
  if (!db) throw new Error('Firestore not initialized');

  const docRef = doc(db, 'customers', id);
  const now = new Date().toISOString();

  await updateDoc(docRef, {
    isActive,
    updatedAt: now,
  });
  invalidateCustomerCache();

  await logAuditEvent(
    isActive ? 'ACTIVATE_CUSTOMER' : 'DEACTIVATE_CUSTOMER',
    'customers',
    `${isActive ? 'Activated' : 'Deactivated'} customer ${id}`,
    id,
    userId,
    userEmail
  );
};

export const deleteCustomer = async (
  id: string,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<void> => {
  if (!db || !id) throw new Error('Firestore not initialized');

  const existing = await getCustomerById(id);
  if (!existing) return;

  // Prevent orphaning historical invoices or Khata ledger records
  const [linkedSalesSnap, linkedLedgerSnap] = await Promise.all([
    getDocs(query(collection(db, 'sales'), where('customerId', '==', id), limit(1))),
    getDocs(query(collection(db, 'customerLedger'), where('customerId', '==', id), limit(1))),
  ]);

  if (!linkedSalesSnap.empty || !linkedLedgerSnap.empty || (Number(existing.currentBalance) || 0) !== 0) {
    throw new Error(
      `Cannot delete "${existing.shopName || existing.name}": historical invoices, Khata ledger entries, or an active balance exist on this account. Deactivate the customer instead so Sub-Shop & invoice history stays intact.`
    );
  }

  const docRef = doc(db, 'customers', id);
  await deleteDoc(docRef);
  invalidateCustomerCache();

  await logAuditEvent(
    'DELETE_CUSTOMER',
    'customers',
    `Deleted customer: ${existing.name} (${existing.shopName || id})`,
    id,
    userId,
    userEmail
  );
};

export const addCustomerSubAccount = async (
  customerId: string,
  subAccount: {
    name: string;
    contactPerson?: string;
    phone?: string;
    address?: string;
    city?: string;
    openingBalance?: number;
  },
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<CustomerSubAccount> => {
  if (!db || !customerId) throw new Error('Firestore not initialized or invalid customer ID');

  const cleanName = subAccount.name.trim();
  if (!cleanName) throw new Error('Sub-Shop name is required');

  const openingBal = Math.round((Number(subAccount.openingBalance) || 0) * 100) / 100;
  const now = new Date().toISOString();
  const dateStr = getBusinessTodayYMD();

  const newSubAccount: CustomerSubAccount = {
    id: `sub_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    name: cleanName,
    contactPerson: subAccount.contactPerson?.trim() || undefined,
    phone: subAccount.phone?.trim() || undefined,
    address: subAccount.address?.trim() || undefined,
    city: subAccount.city?.trim() || undefined,
    ...(openingBal !== 0 ? { openingBalance: openingBal } : {}),
    createdAt: now,
  };

  let customerNameForLog = customerId;
  let updatedParentBalance: number | undefined;

  if (openingBal !== 0) {
    const custRef = doc(db, 'customers', customerId);
    const ledgerRef = doc(db, 'customerLedger', `OPENING_SUB_${newSubAccount.id}`);

    await runTransaction(db, async (transaction) => {
      const custSnap = await transaction.get(custRef);
      if (!custSnap.exists()) throw new Error('Customer not found');

      const existingLedgerSnap = await transaction.get(ledgerRef);
      if (existingLedgerSnap.exists()) {
        throw new Error(`Opening Paper Khata entry for sub-shop "${cleanName}" already exists.`);
      }

      const customerData = custSnap.data() as CustomerDocument;
      customerNameForLog = customerData.name;
      const existingSubAccounts = Array.isArray(customerData.subAccounts) ? customerData.subAccounts : [];
      const updatedSubAccounts = [...existingSubAccounts, newSubAccount];

      const prevBalance = Number(customerData.currentBalance) || 0;
      const newBalance = Math.round((prevBalance + openingBal) * 100) / 100;
      updatedParentBalance = newBalance;

      transaction.update(custRef, {
        subAccounts: updatedSubAccounts,
        currentBalance: newBalance,
        updatedAt: now,
      });

      const openingLedgerEntry: CustomerLedgerDocument = {
        id: ledgerRef.id,
        customerId,
        customerName: customerData.shopName || customerData.name,
        entryType: openingBal >= 0 ? 'debit' : 'credit',
        subAccountId: newSubAccount.id,
        subAccountName: newSubAccount.name,
        description: `Opening Balance (Paper Khata Transfer) — ${newSubAccount.name}`,
        amount: Math.abs(openingBal),
        runningBalance: newBalance,
        recordedByUserId: userId,
        recordedByEmail: userEmail,
        date: dateStr,
        createdAt: now,
      };
      transaction.set(ledgerRef, openingLedgerEntry);
    });
  } else {
    const customer = await getCustomerById(customerId);
    if (!customer) throw new Error('Customer not found');
    customerNameForLog = customer.name;

    const existingSubAccounts = Array.isArray(customer.subAccounts) ? customer.subAccounts : [];
    const updatedSubAccounts = [...existingSubAccounts, newSubAccount];

    const docRef = doc(db, 'customers', customerId);
    await updateDoc(docRef, {
      subAccounts: updatedSubAccounts,
      updatedAt: now,
    });
  }

  invalidateCustomerCache();

  if (openingBal !== 0) {
    try {
      const { invalidateFinancialReportsCache } = await import('./financialReportService');
      invalidateFinancialReportsCache();
    } catch {
      // Non-blocking fallback for non-browser test runners
    }
    syncCustomerPortal(customerId).catch((portalErr) =>
      console.warn('Sub-account opening balance portal sync notice:', portalErr)
    );
  }

  await logAuditEvent(
    'ADD_SUB_ACCOUNT',
    'customers',
    openingBal !== 0
      ? `Added sub-account "${newSubAccount.name}" with Paper Khata opening balance PKR ${openingBal} (new wholesaler balance: PKR ${updatedParentBalance}) for customer: ${customerNameForLog}`
      : `Added sub-account "${newSubAccount.name}" for customer: ${customerNameForLog}`,
    customerId,
    userId,
    userEmail
  );

  return newSubAccount;
};

export const updateCustomerSubAccount = async (
  customerId: string,
  subAccountId: string,
  updates: Partial<Omit<CustomerSubAccount, 'id' | 'createdAt'>>,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<void> => {
  if (!db || !customerId) throw new Error('Firestore not initialized or invalid customer ID');

  const customer = await getCustomerById(customerId);
  if (!customer) throw new Error('Customer not found');

  const existingSubAccounts = Array.isArray(customer.subAccounts) ? customer.subAccounts : [];
  const updatedSubAccounts = existingSubAccounts.map((sub) => {
    if (sub.id !== subAccountId) return sub;
    return {
      ...sub,
      ...(updates.name !== undefined && { name: updates.name.trim() }),
      ...(updates.contactPerson !== undefined && { contactPerson: updates.contactPerson.trim() || undefined }),
      ...(updates.phone !== undefined && { phone: updates.phone.trim() || undefined }),
      ...(updates.address !== undefined && { address: updates.address.trim() || undefined }),
      ...(updates.city !== undefined && { city: updates.city.trim() || undefined }),
    };
  });

  const docRef = doc(db, 'customers', customerId);
  await updateDoc(docRef, {
    subAccounts: updatedSubAccounts,
    updatedAt: new Date().toISOString(),
  });
  invalidateCustomerCache();

  await logAuditEvent(
    'UPDATE_SUB_ACCOUNT',
    'customers',
    `Updated sub-account "${subAccountId}" for customer: ${customer.name}`,
    customerId,
    userId,
    userEmail
  );
};

export const deleteCustomerSubAccount = async (
  customerId: string,
  subAccountId: string,
  userId = 'system',
  userEmail = 'admin@sadiqbookagency.com'
): Promise<void> => {
  if (!db || !customerId) throw new Error('Firestore not initialized or invalid customer ID');

  const customer = await getCustomerById(customerId);
  if (!customer) throw new Error('Customer not found');

  const existingSubAccounts = Array.isArray(customer.subAccounts) ? customer.subAccounts : [];
  const updatedSubAccounts = existingSubAccounts.filter((sub) => sub.id !== subAccountId);

  const docRef = doc(db, 'customers', customerId);
  await updateDoc(docRef, {
    subAccounts: updatedSubAccounts,
    updatedAt: new Date().toISOString(),
  });
  invalidateCustomerCache();

  await logAuditEvent(
    'DELETE_SUB_ACCOUNT',
    'customers',
    `Deleted sub-account "${subAccountId}" from customer: ${customer.name}`,
    customerId,
    userId,
    userEmail
  );
};


