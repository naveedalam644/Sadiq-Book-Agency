/**
 * Sale History specific helpers for Asia/Karachi display & filtering,
 * Paid/Unpaid classification, and AND-filter matching.
 *
 * Intentionally isolated from global formatters.ts so POS and other modules
 * continue using device-local timezone behavior unchanged.
 */

import { formatInvoiceDisplay } from './formatters';

export const SALE_HISTORY_TIMEZONE = 'Asia/Karachi';

export interface SaleHistoryFilterCriteria {
  searchTerm?: string;
  startDate?: string;
  endDate?: string;
  customerId?: string;
  customerType?: string;
  paymentStatus?: string;
}

export interface SaleHistoryLikeRecord {
  invoiceNo?: string;
  customerId?: string;
  customerName?: string;
  subAccountName?: string;
  customerType?: string;
  terminalId?: string;
  saleDate?: unknown;
  createdAt?: unknown;
  sessionCreatedAt?: unknown;
  paymentStatus?: string;
  paymentMethod?: string;
  balanceAddedToCredit?: number;
  grandTotal?: number;
  paidAmount?: number;
  paymentApplied?: number;
}

const YYYY_MM_DD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isDateOnlyString(val: unknown): boolean {
  return typeof val === 'string' && YYYY_MM_DD_RE.test(val.trim());
}

/**
 * Safely converts Firestore Timestamp, ISO string, Date, or epoch number
 * into a JS Date when it represents an actual instant in time.
 * Date-only strings (`YYYY-MM-DD`) return null so they aren't shifted across UTC.
 */
export function resolveSaleHistoryTimestampDate(val: unknown): Date | null {
  if (val === null || val === undefined || val === '') return null;
  if (isDateOnlyString(val)) return null;

  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? null : val;
  }
  if (typeof val === 'number') {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof val === 'object') {
    const obj = val as {
      toDate?: () => Date;
      seconds?: number;
      _seconds?: number;
    };
    if (typeof obj.toDate === 'function') {
      const d = obj.toDate();
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
    }
    const secs = typeof obj.seconds === 'number' ? obj.seconds : obj._seconds;
    if (typeof secs === 'number' && Number.isFinite(secs)) {
      const d = new Date(secs * 1000);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    return null;
  }
  if (typeof val === 'string') {
    const d = new Date(val.trim());
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/**
 * Extracts `YYYY-MM-DD` in `Asia/Karachi` from a `Date` using formatToParts
 * so OS/locale differences cannot alter the ordering or padding.
 */
export function formatDateToKarachiYMD(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: SALE_HISTORY_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  }
  return `${map.year}-${map.month}-${map.day}`;
}

/**
 * Returns the canonical `Asia/Karachi` calendar date (`YYYY-MM-DD`) for a Sale
 * History record so date filtering always matches the date shown in the table.
 */
export function getSaleHistoryKarachiDateYMD(sale: SaleHistoryLikeRecord): string {
  const tsDate =
    resolveSaleHistoryTimestampDate(sale.createdAt) ??
    resolveSaleHistoryTimestampDate(sale.sessionCreatedAt) ??
    resolveSaleHistoryTimestampDate(sale.saleDate);

  if (tsDate) {
    return formatDateToKarachiYMD(tsDate);
  }

  if (typeof sale.saleDate === 'string') {
    const trimmed = sale.saleDate.trim();
    if (YYYY_MM_DD_RE.test(trimmed)) {
      return trimmed;
    }
    const isoPrefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})T/);
    if (isoPrefix) {
      return isoPrefix[1];
    }
  }

  return '';
}

/**
 * Formats Sale History Date & Time strictly in `Asia/Karachi` (UTC+05:00)
 * using 12-hour clock (`DD/MM/YYYY, hh:mm AM/PM`, e.g. `16/12/2026, 05:30 PM`).
 */
export function formatSaleHistoryKarachiDateTime(sale: SaleHistoryLikeRecord): string {
  const tsDate =
    resolveSaleHistoryTimestampDate(sale.createdAt) ??
    resolveSaleHistoryTimestampDate(sale.sessionCreatedAt) ??
    resolveSaleHistoryTimestampDate(sale.saleDate);

  if (tsDate) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: SALE_HISTORY_TIMEZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).formatToParts(tsDate);

    const map: Record<string, string> = {};
    for (const part of parts) {
      if (part.type !== 'literal') {
        map[part.type] = part.value;
      }
    }
    const dayPeriod = (map.dayPeriod || '').toUpperCase();
    return `${map.day}/${map.month}/${map.year}, ${map.hour}:${map.minute} ${dayPeriod}`.trim();
  }

  const fallbackYmd = getSaleHistoryKarachiDateYMD(sale);
  const match = fallbackYmd.match(YYYY_MM_DD_RE);
  if (match) {
    return `${match[3]}/${match[2]}/${match[1]}`;
  }
  return '-';
}

/**
 * Classifies a sale strictly as Paid (`false`) vs Unpaid (`true`).
 * Partially paid invoices with remaining outstanding balance count as Unpaid.
 */
export function isSaleUnpaidStatus(sale: SaleHistoryLikeRecord): boolean {
  const status = String(sale.paymentStatus || '').trim().toLowerCase();
  if (status === 'paid') {
    return false;
  }
  if (status === 'unpaid' || status === 'credit') {
    return true;
  }
  if (status === 'partial') {
    if (typeof sale.balanceAddedToCredit === 'number' && Number.isFinite(sale.balanceAddedToCredit)) {
      return sale.balanceAddedToCredit > 0.01;
    }
    const effectivePaid =
      typeof sale.paidAmount === 'number' && Number.isFinite(sale.paidAmount)
        ? sale.paidAmount
        : typeof sale.paymentApplied === 'number' && Number.isFinite(sale.paymentApplied)
        ? sale.paymentApplied
        : undefined;
    if (typeof sale.grandTotal === 'number' && effectivePaid !== undefined && Number.isFinite(sale.grandTotal)) {
      return sale.grandTotal - effectivePaid > 0.01;
    }
    return true;
  }
  const balance = Number(sale.balanceAddedToCredit ?? 0);
  if (Number.isFinite(balance) && balance > 0.01) {
    return true;
  }
  if (String(sale.paymentMethod || '').trim().toLowerCase() === 'credit') {
    const paid = Number(sale.paidAmount ?? sale.paymentApplied ?? 0);
    const total = Number(sale.grandTotal ?? 0);
    return total - paid > 0.01;
  }
  return false;
}

export function normalizeSaleCustomerType(rawType?: string, customerId?: string): string {
  const clean = String(rawType || '').trim().toLowerCase();
  if (!clean) {
    return customerId ? '' : 'parchon';
  }
  if (clean === 'wholesale' || clean === 'wholesaler') return 'wholesaler';
  if (clean === 'market_shop' || clean === 'market shop' || clean === 'marketshop') return 'marketshop';
  if (clean === 'walkin' || clean === 'walk-in' || clean === 'retail' || clean === 'parchon') return 'parchon';
  return clean;
}

function normalizeFilterYMD(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (YYYY_MM_DD_RE.test(trimmed)) return trimmed;
  const parsed = resolveSaleHistoryTimestampDate(trimmed);
  return parsed ? formatDateToKarachiYMD(parsed) : '';
}

/**
 * Evaluates all Sale History filters together with AND semantics.
 */
export function matchesSaleHistoryFilters(
  sale: SaleHistoryLikeRecord,
  filters: SaleHistoryFilterCriteria
): boolean {
  if (filters.customerId && sale.customerId !== filters.customerId) {
    return false;
  }

  const wantedCustomerType = normalizeSaleCustomerType(filters.customerType, '__explicit__');
  if (wantedCustomerType && wantedCustomerType !== 'all') {
    const actualType = normalizeSaleCustomerType(sale.customerType, sale.customerId);
    if (actualType !== wantedCustomerType) {
      return false;
    }
  }

  const wantedPaymentStatus = String(filters.paymentStatus || '').trim().toLowerCase();
  if (wantedPaymentStatus && wantedPaymentStatus !== 'all') {
    const unpaid = isSaleUnpaidStatus(sale);
    if (wantedPaymentStatus === 'paid' && unpaid) {
      return false;
    }
    if (wantedPaymentStatus === 'unpaid' && !unpaid) {
      return false;
    }
    if (
      wantedPaymentStatus === 'partial' &&
      String(sale.paymentStatus || '').trim().toLowerCase() !== 'partial'
    ) {
      return false;
    }
  }

  let startYMD = normalizeFilterYMD(filters.startDate);
  let endYMD = normalizeFilterYMD(filters.endDate);
  if (startYMD && endYMD && startYMD > endYMD) {
    [startYMD, endYMD] = [endYMD, startYMD];
  }
  if (startYMD || endYMD) {
    const saleYMD = getSaleHistoryKarachiDateYMD(sale);
    if (!saleYMD) return false;
    if (startYMD && saleYMD < startYMD) return false;
    if (endYMD && saleYMD > endYMD) return false;
  }

  const rawSearch = String(filters.searchTerm || '').trim().toLowerCase();
  if (rawSearch) {
    const compactTerm = rawSearch.replace(/[^a-z0-9]/g, '');
    const rawInv = (sale.invoiceNo || '').toLowerCase();
    const displayInv = formatInvoiceDisplay(sale.invoiceNo || '').toLowerCase();
    const compactInv = rawInv.replace(/[^a-z0-9]/g, '');

    const matchesText =
      rawInv.includes(rawSearch) ||
      displayInv.includes(rawSearch) ||
      (compactTerm.length > 0 && compactInv.includes(compactTerm)) ||
      (sale.customerName || '').toLowerCase().includes(rawSearch) ||
      (sale.subAccountName && sale.subAccountName.toLowerCase().includes(rawSearch)) ||
      (sale.terminalId && sale.terminalId.toLowerCase().includes(rawSearch));

    if (!matchesText) {
      return false;
    }
  }

  return true;
}
