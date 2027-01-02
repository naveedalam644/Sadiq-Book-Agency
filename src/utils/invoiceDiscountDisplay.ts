import type { SaleDocument, SaleItem } from '../types/database';

const formatPercentNumber = (value: number): string => {
  const rounded = Math.round((Number(value) || 0) * 100) / 100;
  return Number(rounded.toFixed(2)).toString();
};

const hasRecordedDiscountData = (
  sale: Pick<SaleDocument, 'totalDiscount' | 'items'> | Partial<Pick<SaleDocument, 'totalDiscount' | 'items'>>
): boolean => {
  if ((Number(sale.totalDiscount) || 0) > 0) {
    return true;
  }
  if (!Array.isArray(sale.items) || sale.items.length === 0) {
    return false;
  }
  return sale.items.some((item) => {
    const rate = Number(item.discountRate ?? item.discountPercent ?? 0) || 0;
    const amt = Number(item.discountAmount) || 0;
    const unitPrice = Number(item.unitPrice ?? item.mrp ?? 0) || 0;
    const qty = Number(item.quantity) || 0;
    const eff =
      typeof item.effectivePrice === 'number' && !isNaN(item.effectivePrice)
        ? item.effectivePrice
        : qty > 0
        ? (Number(item.lineTotal) || 0) / qty
        : unitPrice;
    return rate > 0 || amt > 0 || (unitPrice > 0 && eff >= 0 && unitPrice > eff + 0.001);
  });
};

/**
 * Determines whether per-product Discount % must be displayed on an invoice.
 *
 * Rules:
 * - Wholesaler (`customerType === 'wholesaler'`) and Subshop (`subAccountId` / `subAccountName`,
 *   when not Parchoon) invoices MUST display per-product Discount %.
 * - Marketshop (`customerType === 'marketshop'`) invoices display per-product Discount % when
 *   explicitly enabled OR when the saved invoice has recorded discount data on its items/totals
 *   (ensuring historical Marketshop invoices with real discounts display them without inventing
 *   fake discounts where none were recorded).
 * - Parchoon (`customerType === 'parchon'`) invoices MUST NEVER display Discount %.
 */
export const shouldShowItemDiscountPercentage = (
  sale:
    | (Pick<SaleDocument, 'customerType' | 'subAccountId' | 'subAccountName' | 'showDiscountOnInvoice'> &
        Partial<Pick<SaleDocument, 'totalDiscount' | 'items'>>)
    | null
    | undefined
): boolean => {
  if (!sale) return false;
  if (sale.customerType === 'parchon') {
    return typeof sale.showDiscountOnInvoice === 'boolean' ? sale.showDiscountOnInvoice : false;
  }

  if (sale.customerType === 'marketshop') {
    if (sale.showDiscountOnInvoice === true) {
      return true;
    }
    return hasRecordedDiscountData(sale);
  }

  if (typeof sale.showDiscountOnInvoice === 'boolean') {
    return sale.showDiscountOnInvoice;
  }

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

  // Fallback for legacy records that may lack an explicit discountRate (or stored 0 despite discounted rate)
  if (
    (rawRate === undefined || rawRate === 0) &&
    unitPrice > 0 &&
    effectivePrice >= 0 &&
    unitPrice > effectivePrice + 0.01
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
