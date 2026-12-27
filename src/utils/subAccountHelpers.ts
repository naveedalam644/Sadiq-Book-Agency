import type {
  CustomerLedgerDocument,
  CustomerSubAccount,
  InvoiceDueStatus,
  SaleDocument,
} from '../types/database';

export interface SettledInvoiceHistoryEntry {
  sale: SaleDocument;
  originalCredit: number;
  allocatedPayments: number;
  remainingBalance: number;
  dueStatus: InvoiceDueStatus;
  daysOverdue: number;
  daysUntilDue: number;
  statusLabel: string;
  badgeColor: string;
}

export interface SubAccountAccountingSummary {
  subAccountId: string;
  subAccountName: string;
  totalInvoicesCount: number;
  totalBilled: number;
  openingBalanceOriginal: number;
  openingBalancePaid: number;
  openingBalanceRemaining: number;
  invoicePendingDebt: number;
  totalPaymentsReceived: number;
  excessAdvanceCredit: number;
  remainingDebt: number;
}

const roundMoney2 = (val: number): number =>
  Math.round((val + Number.EPSILON) * 100) / 100;

/**
 * Normalizes a sub-shop/sub-account name for resilient case-insensitive matching.
 */
export const normalizeSubAccountName = (name?: string | null): string =>
  (name || '').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Determines whether a sale (or ledger entry) belongs to a given CustomerSubAccount within
 * the parent customer's sub-account list.
 *
 * Rules:
 * 1. Exact `record.subAccountId === targetSub.id` always matches that specific sub-account.
 * 2. If `record.subAccountId` is missing or no longer exists in `allSubAccounts` (e.g., a sub-shop
 *    was re-added under the same parent customer with a new ID), fall back to normalized
 *    `record.subAccountName === targetSub.name` so linked records under the same customer stay visible.
 */
export const doesSaleBelongToSubAccount = (
  sale: Pick<SaleDocument, 'subAccountId' | 'subAccountName'>,
  targetSub: Pick<CustomerSubAccount, 'id' | 'name'>,
  allSubAccounts: Array<Pick<CustomerSubAccount, 'id' | 'name'>> = []
): boolean => {
  if (!targetSub?.id) return false;

  if (sale.subAccountId && sale.subAccountId === targetSub.id) {
    return true;
  }

  // If sale.subAccountId is already claimed by another active sub-account on this customer, do not cross-match
  if (
    sale.subAccountId &&
    allSubAccounts.some((sub) => sub.id === sale.subAccountId && sub.id !== targetSub.id)
  ) {
    return false;
  }

  const saleSubName = normalizeSubAccountName(sale.subAccountName);
  const targetSubName = normalizeSubAccountName(targetSub.name);
  return Boolean(saleSubName && targetSubName && saleSubName === targetSubName);
};

/**
 * Checks whether a sale (or ledger entry) belongs to ANY sub-account of the customer.
 */
export const isSaleAssignedToAnySubAccount = (
  sale: Pick<SaleDocument, 'subAccountId' | 'subAccountName'>,
  allSubAccounts: Array<Pick<CustomerSubAccount, 'id' | 'name'>> = []
): boolean => {
  if (sale.subAccountId && sale.subAccountId.trim().length > 0) {
    return true;
  }
  return allSubAccounts.some((sub) => doesSaleBelongToSubAccount(sale, sub, allSubAccounts));
};

/**
 * Resolves the canonical Sub-Account ID (from `allSubAccounts` or raw `record.subAccountId`)
 * for a sale or customerLedger record, returning undefined for general/direct main-shop records.
 */
export const resolveRecordSubAccountId = (
  record: Pick<SaleDocument, 'subAccountId' | 'subAccountName'>,
  allSubAccounts: Array<Pick<CustomerSubAccount, 'id' | 'name'>> = []
): string | undefined => {
  const matched = allSubAccounts.find((sub) => doesSaleBelongToSubAccount(record, sub, allSubAccounts));
  if (matched) return matched.id;
  return record.subAccountId && record.subAccountId.trim() ? record.subAccountId.trim() : undefined;
};

/**
 * Unified, non-double-counting FIFO debt allocator for Main Wholesaler + Sub-Shop accounts:
 * 1. Isolates Sub-Shop-scoped payments strictly within that Sub-Shop's own opening balance and invoices.
 * 2. Allocates unscoped general payments chronologically across ALL debits (including non-invoice
 *    Opening Paper Khata & manual adjustment debits BEFORE newer POS credit invoices) so older
 *    general receipts never falsely wipe out new Sub-Shop invoices as "Paid".
 */
export const computeUnifiedFifoAllocation = (params: {
  sales: SaleDocument[];
  ledgerEntries?: CustomerLedgerDocument[];
  subAccounts?: CustomerSubAccount[];
  customerBalance: number;
  getSaleBusinessDate: (sale: SaleDocument) => string;
  evaluateDueStatus: (input: {
    saleDate: string;
    dueDate?: string;
    grandTotal: number;
    remainingBalance: number;
  }) => {
    status: InvoiceDueStatus;
    daysOverdue: number;
    daysUntilDue: number;
    label: string;
    badgeColor: string;
  };
}): {
  creditItems: SettledInvoiceHistoryEntry[];
  subAccountSummaries: Map<string, SubAccountAccountingSummary>;
} => {
  const {
    sales,
    ledgerEntries = [],
    subAccounts = [],
    customerBalance,
    getSaleBusinessDate,
    evaluateDueStatus,
  } = params;

  const creditSales = sales.filter(
    (s) => s.balanceAddedToCredit > 0 || s.paymentMethod === 'credit'
  );

  // Classify ledger entries into invoice-targeted credits, sub-shop payment pools,
  // general unallocated payment pool, and non-invoice debits (e.g. Opening Paper Khata).
  const returnCreditsMap = new Map<string, number>();
  const specificInvoicePaymentMap = new Map<string, number>();
  const specificInvoicePaymentsBySub = new Map<string, number>();
  const subAccountPaymentPools = new Map<string, number>();
  const subAccountCashPayments = new Map<string, number>();
  let generalPaymentsPool = 0;

  const isNonCashCreditAdjustment = (entry: CustomerLedgerDocument): boolean => {
    const id = entry.id || '';
    const rec = entry.referenceReceiptNo || '';
    const desc = (entry.description || '').toLowerCase();
    return (
      id.startsWith('LEDGER_EXD_') ||
      rec.startsWith('EXD-') ||
      desc.includes('extra discount')
    );
  };

  interface NonInvoiceDebitRow {
    id: string;
    subAccountId?: string;
    isOpeningEntry: boolean;
    date: string;
    createdAt: string;
    originalAmount: number;
    paidBySubAccount: number;
    remainingAmount: number;
  }

  const nonInvoiceDebits: NonInvoiceDebitRow[] = [];
  const ledgerCoveredSubOpeningIds = new Set<string>();

  for (const entry of ledgerEntries || []) {
    const amount = roundMoney2(Number(entry.amount) || 0);
    if (amount <= 0) continue;

    const resolvedSubId = resolveRecordSubAccountId(entry, subAccounts);

    if (entry.entryType === 'debit') {
      if (!entry.referenceInvoiceNo) {
        const isOpening =
          (entry.id || '').startsWith('OPENING_') ||
          (entry.description || '').toLowerCase().includes('opening balance');
        if (isOpening && resolvedSubId) {
          ledgerCoveredSubOpeningIds.add(resolvedSubId);
        }
        nonInvoiceDebits.push({
          id: entry.id || `deb_${nonInvoiceDebits.length}`,
          subAccountId: resolvedSubId,
          isOpeningEntry: isOpening,
          date: (entry.date || entry.createdAt || '1970-01-01').split('T')[0],
          createdAt: entry.createdAt || `${(entry.date || '1970-01-01').split('T')[0]}T00:00:00.000Z`,
          originalAmount: amount,
          paidBySubAccount: 0,
          remainingAmount: amount,
        });
      }
      continue;
    }

    // Credit entries
    const isDiscountAdj = isNonCashCreditAdjustment(entry);
    if (entry.referenceInvoiceNo) {
      const isReturn = Boolean(entry.description && entry.description.toLowerCase().includes('return'));
      if (isReturn || isDiscountAdj) {
        const cur = returnCreditsMap.get(entry.referenceInvoiceNo) || 0;
        returnCreditsMap.set(entry.referenceInvoiceNo, roundMoney2(cur + amount));
      } else {
        const cur = specificInvoicePaymentMap.get(entry.referenceInvoiceNo) || 0;
        specificInvoicePaymentMap.set(entry.referenceInvoiceNo, roundMoney2(cur + amount));
        if (resolvedSubId) {
          specificInvoicePaymentsBySub.set(
            resolvedSubId,
            roundMoney2((specificInvoicePaymentsBySub.get(resolvedSubId) || 0) + amount)
          );
        }
      }
    } else if (resolvedSubId) {
      subAccountPaymentPools.set(
        resolvedSubId,
        roundMoney2((subAccountPaymentPools.get(resolvedSubId) || 0) + amount)
      );
      if (!isDiscountAdj) {
        subAccountCashPayments.set(
          resolvedSubId,
          roundMoney2((subAccountCashPayments.get(resolvedSubId) || 0) + amount)
        );
      }
    } else {
      generalPaymentsPool = roundMoney2(generalPaymentsPool + amount);
    }
  }

  // Synthesize virtual opening debt items only for sub-accounts with positive openingBalance
  // when their OPENING_SUB_ ledger doc is absent (e.g. legacy records or unit tests without ledger rows).
  for (const sub of subAccounts) {
    const opening = roundMoney2(Number(sub.openingBalance) || 0);
    if (opening > 0 && !ledgerCoveredSubOpeningIds.has(sub.id)) {
      const openingDate = (sub.createdAt || '1970-01-01').split('T')[0];
      nonInvoiceDebits.push({
        id: `VIRTUAL_OPENING_SUB_${sub.id}`,
        subAccountId: sub.id,
        isOpeningEntry: true,
        date: openingDate,
        createdAt: sub.createdAt || `${openingDate}T00:00:00.000Z`,
        originalAmount: opening,
        paidBySubAccount: 0,
        remainingAmount: opening,
      });
    }
  }

  // Compatibility fallback ONLY when ledgerEntries were completely omitted
  if ((!ledgerEntries || ledgerEntries.length === 0) && customerBalance !== undefined && customerBalance >= 0) {
    const totalSaleDebt = creditSales.reduce((sum, s) => {
      const debt = s.balanceAddedToCredit > 0 ? s.balanceAddedToCredit : s.grandTotal;
      return roundMoney2(sum + debt);
    }, 0);
    const totalSubOpeningDebt = nonInvoiceDebits.reduce((sum, d) => roundMoney2(sum + d.originalAmount), 0);
    const activeDebt = Math.max(0, roundMoney2(customerBalance));
    generalPaymentsPool = Math.max(0, roundMoney2(totalSaleDebt + totalSubOpeningDebt - activeDebt));
  }

  // Prepare credit sale nodes
  interface CreditSaleNode {
    sale: SaleDocument;
    subAccountId?: string;
    effectiveSaleDate: string;
    createdAt: string;
    isFullReturn: boolean;
    originalCredit: number;
    allocatedTotal: number;
    netRemainingDebt: number;
  }

  const saleNodes: CreditSaleNode[] = creditSales
    .slice()
    .sort((a, b) => {
      const dateA = getSaleBusinessDate(a);
      const dateB = getSaleBusinessDate(b);
      const dateComp = dateA.localeCompare(dateB);
      if (dateComp !== 0) return dateComp;
      return a.invoiceNo.localeCompare(b.invoiceNo);
    })
    .map((sale) => {
      const effectiveSaleDate = getSaleBusinessDate(sale);
      const isFullReturn = sale.returnStatus === 'full' || (sale as any).isFullReturn === true;
      const originalCredit =
        sale.balanceAddedToCredit > 0
          ? sale.balanceAddedToCredit
          : Math.max(0, roundMoney2(sale.grandTotal - (sale.paymentApplied || 0)));

      if (isFullReturn) {
        return {
          sale,
          subAccountId: resolveRecordSubAccountId(sale, subAccounts),
          effectiveSaleDate,
          createdAt: sale.createdAt || `${effectiveSaleDate}T00:00:00.000Z`,
          isFullReturn: true,
          originalCredit,
          allocatedTotal: originalCredit,
          netRemainingDebt: 0,
        };
      }

      const returnCredit = returnCreditsMap.get(sale.invoiceNo) || (sale.totalReturnedAmount || 0);
      const specificPayment = specificInvoicePaymentMap.get(sale.invoiceNo) || 0;
      const netRemainingDebt = Math.max(0, roundMoney2(originalCredit - returnCredit - specificPayment));
      const allocatedTotal = roundMoney2(specificPayment + returnCredit);

      return {
        sale,
        subAccountId: resolveRecordSubAccountId(sale, subAccounts),
        effectiveSaleDate,
        createdAt: sale.createdAt || `${effectiveSaleDate}T00:00:00.000Z`,
        isFullReturn: false,
        originalCredit,
        allocatedTotal,
        netRemainingDebt,
      };
    });

  // Unified chronological timeline for FIFO consumption:
  // Order by date ASC, createdAt ASC, and non-invoice opening debits before same-timestamp invoices.
  type QueueEntry =
    | { kind: 'debit'; sortDate: string; sortCreatedAt: string; subAccountId?: string; row: NonInvoiceDebitRow }
    | { kind: 'sale'; sortDate: string; sortCreatedAt: string; subAccountId?: string; node: CreditSaleNode };

  const unifiedQueue: QueueEntry[] = [
    ...nonInvoiceDebits.map((row) => ({
      kind: 'debit' as const,
      sortDate: row.date,
      sortCreatedAt: row.createdAt,
      subAccountId: row.subAccountId,
      row,
    })),
    ...saleNodes
      .filter((node) => !node.isFullReturn)
      .map((node) => ({
        kind: 'sale' as const,
        sortDate: node.effectiveSaleDate,
        sortCreatedAt: node.createdAt,
        subAccountId: node.subAccountId,
        node,
      })),
  ].sort((a, b) => {
    const dComp = a.sortDate.localeCompare(b.sortDate);
    if (dComp !== 0) return dComp;
    if (a.kind !== b.kind && a.sortCreatedAt === b.sortCreatedAt) {
      return a.kind === 'debit' ? -1 : 1;
    }
    const cComp = a.sortCreatedAt.localeCompare(b.sortCreatedAt);
    if (cComp !== 0) return cComp;
    return a.kind === 'debit' ? -1 : 1;
  });

  // Step 4: Apply Sub-Shop-scoped payments strictly within each Sub-Shop's own FIFO items
  for (const qItem of unifiedQueue) {
    if (!qItem.subAccountId) continue;
    const pool = subAccountPaymentPools.get(qItem.subAccountId) || 0;
    if (pool <= 0) continue;

    if (qItem.kind === 'debit') {
      if (qItem.row.remainingAmount <= 0) continue;
      const alloc = Math.min(qItem.row.remainingAmount, pool);
      qItem.row.paidBySubAccount = roundMoney2(qItem.row.paidBySubAccount + alloc);
      qItem.row.remainingAmount = roundMoney2(qItem.row.remainingAmount - alloc);
      subAccountPaymentPools.set(qItem.subAccountId, roundMoney2(pool - alloc));
    } else {
      if (qItem.node.netRemainingDebt <= 0) continue;
      const alloc = Math.min(qItem.node.netRemainingDebt, pool);
      qItem.node.allocatedTotal = roundMoney2(qItem.node.allocatedTotal + alloc);
      qItem.node.netRemainingDebt = roundMoney2(qItem.node.netRemainingDebt - alloc);
      subAccountPaymentPools.set(qItem.subAccountId, roundMoney2(pool - alloc));
    }
  }

  // Step 5: Apply unscoped general payments chronologically across remaining debts
  for (const qItem of unifiedQueue) {
    if (generalPaymentsPool <= 0) break;

    if (qItem.kind === 'debit') {
      if (qItem.row.remainingAmount <= 0) continue;
      const alloc = Math.min(qItem.row.remainingAmount, generalPaymentsPool);
      qItem.row.remainingAmount = roundMoney2(qItem.row.remainingAmount - alloc);
      generalPaymentsPool = roundMoney2(generalPaymentsPool - alloc);
    } else {
      if (qItem.node.netRemainingDebt <= 0) continue;
      const alloc = Math.min(qItem.node.netRemainingDebt, generalPaymentsPool);
      qItem.node.allocatedTotal = roundMoney2(qItem.node.allocatedTotal + alloc);
      qItem.node.netRemainingDebt = roundMoney2(qItem.node.netRemainingDebt - alloc);
      generalPaymentsPool = roundMoney2(generalPaymentsPool - alloc);
    }
  }

  // Finalize invoice FIFO items
  const creditItems: SettledInvoiceHistoryEntry[] = saleNodes.map((node) => {
    if (node.isFullReturn) {
      return {
        sale: node.sale,
        originalCredit: node.originalCredit,
        allocatedPayments: node.originalCredit,
        remainingBalance: 0,
        dueStatus: 'paid',
        daysOverdue: 0,
        daysUntilDue: 0,
        statusLabel: 'Full Return',
        badgeColor: 'bg-rose-100 text-rose-800 border-rose-200',
      };
    }

    const dueInfo = evaluateDueStatus({
      saleDate: node.effectiveSaleDate,
      dueDate: node.sale.dueDate,
      grandTotal: node.sale.grandTotal,
      remainingBalance: node.netRemainingDebt,
    });

    return {
      sale: node.sale,
      originalCredit: node.originalCredit,
      allocatedPayments: node.allocatedTotal,
      remainingBalance: node.netRemainingDebt,
      dueStatus: dueInfo.status,
      daysOverdue: dueInfo.daysOverdue,
      daysUntilDue: dueInfo.daysUntilDue,
      statusLabel: dueInfo.label,
      badgeColor: dueInfo.badgeColor,
    };
  });

  // Build per-SubAccount reconciliation summaries (no double-counting, zero cross-subshop leakage!)
  const subAccountSummaries = new Map<string, SubAccountAccountingSummary>();
  for (const sub of subAccounts) {
    const subSales = sales.filter((s) => doesSaleBelongToSubAccount(s, sub, subAccounts));
    const totalBilled = roundMoney2(
      subSales.reduce((sum, s) => sum + (Number(s.grandTotal) || 0), 0)
    );
    const subCreditItems = creditItems.filter((item) =>
      doesSaleBelongToSubAccount(item.sale, sub, subAccounts)
    );
    const invoicePendingDebt = roundMoney2(
      subCreditItems.reduce((sum, item) => sum + (item.remainingBalance || 0), 0)
    );

    const openingOriginal = roundMoney2(Number(sub.openingBalance) || 0);
    // Track opening balance reduction strictly from payments linked to THIS sub-account
    const openingDebitRow = nonInvoiceDebits.find(
      (d) => d.subAccountId === sub.id && d.isOpeningEntry
    );
    const openingBalancePaid = openingDebitRow ? openingDebitRow.paidBySubAccount : 0;
    const openingBalanceRemaining =
      openingOriginal >= 0
        ? Math.max(0, roundMoney2(openingOriginal - openingBalancePaid))
        : openingOriginal;

    const excessAdvanceCredit = roundMoney2(subAccountPaymentPools.get(sub.id) || 0);
    const totalPaymentsReceived = roundMoney2(
      (subAccountCashPayments.get(sub.id) || 0) +
        (specificInvoicePaymentsBySub.get(sub.id) || 0)
    );

    const remainingDebt = roundMoney2(
      Math.max(0, openingBalanceRemaining) +
        (openingOriginal < 0 ? openingOriginal : 0) +
        invoicePendingDebt -
        excessAdvanceCredit
    );

    subAccountSummaries.set(sub.id, {
      subAccountId: sub.id,
      subAccountName: sub.name,
      totalInvoicesCount: subSales.length,
      totalBilled,
      openingBalanceOriginal: openingOriginal,
      openingBalancePaid,
      openingBalanceRemaining,
      invoicePendingDebt,
      totalPaymentsReceived,
      excessAdvanceCredit,
      remainingDebt,
    });
  }

  return { creditItems, subAccountSummaries };
};

/**
 * Converts settled non-credit invoices (Cash / Bank Transfer) into display items with remainingBalance = 0
 * so Sub-Shop invoice counts and Total Billed remain complete without altering Khata debt calculations.
 */
export const buildSettledNonCreditInvoiceItems = (
  sales: SaleDocument[],
  excludedCreditSaleKeys: Set<string>
): SettledInvoiceHistoryEntry[] => {
  return sales
    .filter((s) => !excludedCreditSaleKeys.has(s.id || s.invoiceNo))
    .map((sale) => {
      const isFullReturn = sale.returnStatus === 'full' || (sale as any).isFullReturn === true;
      const paidAmt = isFullReturn
        ? roundMoney2(sale.grandTotal || 0)
        : roundMoney2(sale.paymentApplied || sale.grandTotal || 0);

      return {
        sale,
        originalCredit: 0,
        allocatedPayments: paidAmt,
        remainingBalance: 0,
        dueStatus: 'paid' as const,
        daysOverdue: 0,
        daysUntilDue: 0,
        statusLabel: isFullReturn ? 'Full Return' : 'Paid',
        badgeColor: isFullReturn
          ? 'bg-rose-100 text-rose-800 border-rose-200'
          : 'bg-emerald-100 text-emerald-800 border-emerald-200',
      };
    });
};

export interface SubAccountProfileUpdateInput {
  name?: string;
  contactPerson?: string;
  phone?: string;
  address?: string;
  city?: string;
}

/**
 * Safely applies profile-only edits to an existing CustomerSubAccount entry
 * while preserving its unique ID, openingBalance, createdAt timestamp, and
 * without altering any customer Khata balances or financial records.
 */
export const applySubAccountProfileUpdate = (
  existingSubAccounts: readonly CustomerSubAccount[],
  subAccountId: string,
  updates: SubAccountProfileUpdateInput
): { updatedSubAccounts: CustomerSubAccount[]; updatedSubAccount: CustomerSubAccount } => {
  if (!subAccountId || !subAccountId.trim()) {
    throw new Error('Sub-Shop ID is required');
  }
  if (updates.name !== undefined && !updates.name.trim()) {
    throw new Error('Sub-Shop name is required');
  }

  let matched: CustomerSubAccount | null = null;
  const updatedSubAccounts = existingSubAccounts.map((sub) => {
    if (sub.id !== subAccountId) return sub;
    const next: CustomerSubAccount = {
      ...sub,
      ...(updates.name !== undefined && { name: updates.name.trim() }),
      ...(updates.contactPerson !== undefined && {
        contactPerson: updates.contactPerson.trim() || undefined,
      }),
      ...(updates.phone !== undefined && { phone: updates.phone.trim() || undefined }),
      ...(updates.address !== undefined && { address: updates.address.trim() || undefined }),
      ...(updates.city !== undefined && { city: updates.city.trim() || undefined }),
    };
    matched = next;
    return next;
  });

  if (!matched) {
    throw new Error('Sub-Shop account not found');
  }

  return { updatedSubAccounts, updatedSubAccount: matched };
};
