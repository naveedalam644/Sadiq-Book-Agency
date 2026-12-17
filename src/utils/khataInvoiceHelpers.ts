import type { CustomerType } from '../types/database';

export interface WholesalerKhataInvoiceSummary {
  shouldDisplay: boolean;
  previousKhata: number;
  currentBill: number;
  paidAmount: number;
  balanceAdded: number;
  totalKhata: number;
}

const roundMoney = (v: number): number => {
  const num = Number(v) || 0;
  if (!Number.isFinite(num)) return 0;
  const r = Math.round((num + Number.EPSILON * Math.max(1, Math.abs(num))) * 100) / 100;
  return r === 0 ? 0 : r;
};

/**
 * Determines whether an invoice belongs to a Wholesaler or Subshop account
 * (never Parchon / Walk-in).
 */
export const isWholesalerOrSubshopSale = (sale: {
  customerType?: CustomerType | string;
  subAccountId?: string;
  subAccountName?: string;
}): boolean => {
  const typeNorm = String(sale.customerType || '').trim().toLowerCase();
  const hasSubAccount = Boolean(
    (sale.subAccountId && sale.subAccountId.trim()) ||
      (sale.subAccountName && sale.subAccountName.trim())
  );
  if (typeNorm === 'parchon' && !hasSubAccount) {
    return false;
  }
  return typeNorm === 'wholesaler' || typeNorm === 'wholesale' || hasSubAccount;
};

/**
 * Computes Previous Khata, Current Bill, and Total Khata for Wholesaler & Subshop invoices
 * without modifying the invoice's actual sale amount or duplicating ledger debits.
 *
 * - Full Credit (Paid = 0): Total Khata = Previous Khata + Current Bill
 * - Partial / Paid (Paid > 0): Total Khata = Previous Khata + Current Bill - Paid Amount
 *   (= Previous Khata + balanceAddedToCredit)
 */
export const computeWholesalerKhataInvoiceSummary = (params: {
  customerType?: CustomerType | string;
  subAccountId?: string;
  subAccountName?: string;
  previousKhataBalance?: number;
  fallbackCurrentCustomerBalance?: number;
  grandTotal: number;
  paymentApplied?: number;
  balanceAddedToCredit?: number;
}): WholesalerKhataInvoiceSummary | null => {
  if (!isWholesalerOrSubshopSale(params)) {
    return null;
  }

  const currentBill = Math.max(0, roundMoney(params.grandTotal));
  const paidAmount = Math.max(0, roundMoney(params.paymentApplied ?? 0));
  const balanceAdded =
    typeof params.balanceAddedToCredit === 'number' && Number.isFinite(params.balanceAddedToCredit)
      ? Math.max(0, roundMoney(params.balanceAddedToCredit))
      : Math.max(0, roundMoney(currentBill - paidAmount));

  let previousKhata = 0;
  if (
    typeof params.previousKhataBalance === 'number' &&
    Number.isFinite(params.previousKhataBalance)
  ) {
    previousKhata = roundMoney(params.previousKhataBalance);
  } else if (
    typeof params.fallbackCurrentCustomerBalance === 'number' &&
    Number.isFinite(params.fallbackCurrentCustomerBalance)
  ) {
    // Legacy invoices without snapshot: derive pre-invoice balance from current balance minus invoice debit
    previousKhata = roundMoney(params.fallbackCurrentCustomerBalance - balanceAdded);
  } else {
    return null;
  }

  const totalKhata = roundMoney(previousKhata + currentBill - Math.min(currentBill, paidAmount));

  return {
    shouldDisplay: true,
    previousKhata,
    currentBill,
    paidAmount,
    balanceAdded,
    totalKhata,
  };
};
