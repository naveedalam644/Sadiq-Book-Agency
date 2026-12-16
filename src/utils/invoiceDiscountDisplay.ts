import type { SaleDocument, SaleItem } from '../types/database';

const formatPercentNumber = (value: number): string => {
  const rounded = Math.round((Number(value) || 0) * 100) / 100;
  return Number(rounded.toFixed(2)).toString();
};

/**
 * Determines whether per-product Discount % must be displayed on an invoice.
 *
 * Rules:
 * - Wholesaler (`customerType === 'wholesaler'`) and Subshop (`subAccountId` / `subAccountName`,
 *   when not Parchoon) invoices MUST display per-product Discount %.
 * - Parchoon (`customerType === 'parchon'`) invoices MUST NEVER display Discount %.
 */
export const shouldShowItemDiscountPercentage = (
  sale:
    | Pick<SaleDocument, 'customerType' | 'subAccountId' | 'subAccountName' | 'showDiscountOnInvoice'>
    | null
    | undefined
): boolean => {
  if (!sale) return false;
  if (typeof sale.showDiscountOnInvoice === 'boolean') {
    return sale.showDiscountOnInvoice;
  }
  if (sale.customerType === 'parchon') return false;

  const hasSubAccount = Boolean(
    (sale.subAccountId && sale.subAccountId.trim()) ||
      (sale.subAccountName && sale.subAccountName.trim())
  );
  return sale.customerType === 'wholesaler' || hasSubAccount;
};

/**
 * Extracts the actual applied Discount % stored on an individual SaleItem.
 * Preserves fractional percentages (e.g. 42.5%) and returns 0 if no discount was applied to that line.
 * Never computes or shares an invoice-wide common discount percentage across products.
 */
export const getSaleItemDiscountPercent = (
  item: Pick<
    SaleItem,
    'discountRate' | 'discountPercent' | 'unitPrice' | 'mrp' | 'effectivePrice' | 'quantity' | 'lineTotal' | 'isDiscountEligible'
  >
): number => {
  let rawRate: number | undefined =
    typeof item.discountRate === 'number' && !isNaN(item.discountRate)
      ? item.discountRate
      : typeof item.discountPercent === 'number' && !isNaN(item.discountPercent)
      ? item.discountPercent
      : undefined;

  const unitPrice = Number(item.unitPrice ?? item.mrp ?? 0) || 0;
  const qty = Number(item.quantity) || 0;
  const effectivePrice =
    typeof item.effectivePrice === 'number' && !isNaN(item.effectivePrice)
      ? item.effectivePrice
      : qty > 0
      ? (Number(item.lineTotal) || 0) / qty
      : unitPrice;

  // Fallback for legacy records that may lack an explicit discountRate field despite discounted effectivePrice
  if (
    rawRate === undefined &&
    unitPrice > 0 &&
    effectivePrice >= 0 &&
    unitPrice > effectivePrice + 0.001
  ) {
    rawRate = Math.round(((unitPrice - effectivePrice) / unitPrice) * 10000) / 100;
  }

  const clamped = Math.max(0, Math.min(100, Number(rawRate) || 0));
  return Math.round(clamped * 100) / 100;
};

/**
 * Formats an individual item's applied discount percentage (e.g. "20%", "42.5%", "0%").
 */
export const formatSaleItemDiscountPercent = (
  item: Pick<
    SaleItem,
    'discountRate' | 'discountPercent' | 'unitPrice' | 'mrp' | 'effectivePrice' | 'quantity' | 'lineTotal' | 'isDiscountEligible'
  >
): string => {
  return `${formatPercentNumber(getSaleItemDiscountPercent(item))}%`;
};
