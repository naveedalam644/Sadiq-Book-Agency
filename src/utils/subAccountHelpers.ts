import type { CustomerSubAccount, InvoiceDueStatus, SaleDocument } from '../types/database';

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

/**
 * Normalizes a sub-shop/sub-account name for resilient case-insensitive matching.
 */
export const normalizeSubAccountName = (name?: string | null): string =>
  (name || '').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Determines whether a sale belongs to a given CustomerSubAccount within the parent customer's sub-account list.
 *
 * Rules:
 * 1. Exact `sale.subAccountId === targetSub.id` always matches that specific sub-account.
 * 2. If `sale.subAccountId` is missing or no longer exists in `allSubAccounts` (e.g., a sub-shop
 *    was re-added under the same parent customer with a new ID), fall back to normalized
 *    `sale.subAccountName === targetSub.name` so linked bills under the same customer stay visible.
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
 * Checks whether a sale belongs to ANY sub-account of the customer (including orphaned name matches
 * or explicit `subAccountId` tags) rather than being a Direct (Main Shop) invoice.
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
 * Converts settled non-credit invoices (Cash / Bank Transfer) into display items with remainingBalance = 0
 * so Sub-Shop invoice counts and Total Billed remain complete without altering Khata debt calculations.
 */
export const buildSettledNonCreditInvoiceItems = (
  sales: SaleDocument[],
  excludedCreditSaleKeys: Set<string>
): SettledInvoiceHistoryEntry[] => {
  const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
  return sales
    .filter((s) => !excludedCreditSaleKeys.has(s.id || s.invoiceNo))
    .map((sale) => {
      const isFullReturn = sale.returnStatus === 'full' || (sale as any).isFullReturn === true;
      const paidAmt = isFullReturn
        ? round2(sale.grandTotal || 0)
        : round2(sale.paymentApplied || sale.grandTotal || 0);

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
