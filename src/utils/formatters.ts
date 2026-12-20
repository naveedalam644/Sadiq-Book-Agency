/**
 * Utility functions for date, currency, and role formatting across the bookstore app.
 */
import { getSyncedNow } from './serverClock';

export const formatCurrency = (amount: number, currency = 'PKR'): string => {
  return `${currency} ${(amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
};

export const formatNumber = (num: number): string => {
  return (num || 0).toLocaleString('en-US');
};

/**
 * Returns the device's configured local IANA timezone identifier (e.g. 'Asia/Karachi', 'UTC', 'America/New_York').
 */
export const getDeviceTimeZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

export const BUSINESS_TIMEZONE = getDeviceTimeZone();

/**
 * Safely extracts a numeric millisecond timestamp from various timestamp types
 * (Firestore Timestamp, ISO 8601 string, or number).
 */
export const parseSafeTimestamp = (val: any): number => {
  if (!val) return 0;
  if (typeof val.toMillis === 'function') return val.toMillis();
  if (typeof val.toDate === 'function') return val.toDate().getTime();
  if (typeof val.seconds === 'number') {
    return val.seconds * 1000 + Math.floor((val.nanoseconds || 0) / 1000000);
  }
  if (typeof val === 'number') return val;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return isNaN(parsed) ? 0 : parsed;
  }
  return 0;
};

export const pickAuthoritativeCreationMs = (sale?: {
  createdAt?: unknown;
  serverCreatedAt?: unknown;
  sessionCreatedAt?: unknown;
}): number => {
  if (!sale) return 0;
  const createdMs = parseSafeTimestamp(sale.createdAt);
  const serverMs = parseSafeTimestamp(sale.serverCreatedAt);
  if (serverMs > 0 && (createdMs <= 0 || Math.abs(createdMs - serverMs) > 60_000)) {
    return serverMs;
  }
  if (createdMs > 0) return createdMs;
  return parseSafeTimestamp(sale.sessionCreatedAt);
};

/**
 * Deterministic newest-first comparator for sales invoices across all devices.
 * Sorts using canonical creation timestamps (`serverCreatedAt` / `createdAt`) descending,
 * placing server-verified current invoices above unverified future-clock anomalies so newly
 * created invoices always appear at the top, with numeric-aware invoiceNo/id tie-breaker.
 */
export const compareSalesNewestFirst = (
  a: { id?: string; createdAt?: unknown; serverCreatedAt?: unknown; sessionCreatedAt?: unknown; invoiceNo?: string },
  b: { id?: string; createdAt?: unknown; serverCreatedAt?: unknown; sessionCreatedAt?: unknown; invoiceNo?: string },
  refNowMs: number = getSyncedNow().getTime()
): number => {
  const FUTURE_ANOMALY_TOLERANCE_MS = 5 * 60_000;

  const getRank = (sale: { createdAt?: unknown; serverCreatedAt?: unknown; sessionCreatedAt?: unknown }) => {
    const t = pickAuthoritativeCreationMs(sale);
    const hasServer = parseSafeTimestamp(sale.serverCreatedAt) > 0;
    // Bucket 2: verified server-timestamped invoices (always strictly sorted above unverified future anomalies)
    // Bucket 1: legacy unverified future-clock anomalies (> refNowMs + 5m)
    // Bucket 0: legacy non-future invoices
    const bucket = hasServer ? 2 : t > refNowMs + FUTURE_ANOMALY_TOLERANCE_MS ? 1 : 0;
    return { bucket, t };
  };

  const rA = getRank(a);
  const rB = getRank(b);
  if (rB.bucket !== rA.bucket) return rB.bucket - rA.bucket;
  if (rB.t !== rA.t) return rB.t - rA.t;

  const keyA = a.invoiceNo || a.id || '';
  const keyB = b.invoiceNo || b.id || '';
  const invCmp = keyB.localeCompare(keyA, undefined, { numeric: true, sensitivity: 'base' });
  if (invCmp !== 0) return invCmp;

  return (b.id || '').localeCompare(a.id || '');
};

/**
 * Returns today's business date formatted as YYYY-MM-DD in the device's local timezone
 * (using server-calibrated current time when synced).
 */
export const getBusinessTodayYMD = (refDate: Date = getSyncedNow()): string => {
  const d = isNaN(refDate.getTime()) ? getSyncedNow() : refDate;
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/**
 * Extracts canonical business date (YYYY-MM-DD) for an invoice in the device's local timezone.
 * Converts UTC/ISO timestamps to the current device's local calendar date unless `saleDate`
 * was explicitly backdated (>= 2 calendar days away from `createdAt`), ensuring historical
 * timezone-shifted records never display one day ahead or behind on any device.
 */
export const getInvoiceBusinessDate = (sale?: { invoiceNo?: string; saleDate?: string; createdAt?: any; serverCreatedAt?: any }): string => {
  if (!sale) return getBusinessTodayYMD();

  const createdTs = pickAuthoritativeCreationMs(sale);
  const createdDate = createdTs > 0 ? new Date(createdTs) : null;
  const createdLocalYMD = createdDate ? getBusinessTodayYMD(createdDate) : null;

  let resolvedSaleDateYMD: string | null = null;
  if (sale.saleDate) {
    const trimmed = sale.saleDate.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      resolvedSaleDateYMD = trimmed;
    } else {
      const parsedSaleDate = new Date(trimmed);
      if (!isNaN(parsedSaleDate.getTime())) {
        resolvedSaleDateYMD = getBusinessTodayYMD(parsedSaleDate);
      }
    }
  }

  if (resolvedSaleDateYMD) {
    if (createdDate && createdLocalYMD) {
      const [y, m, d] = resolvedSaleDateYMD.split('-').map(Number);
      const saleUtcDayMs = Date.UTC(y, m - 1, d);
      const createdUtcDayMs = Date.UTC(
        createdDate.getUTCFullYear(),
        createdDate.getUTCMonth(),
        createdDate.getUTCDate()
      );
      if (Math.abs(saleUtcDayMs - createdUtcDayMs) >= 2 * 86_400_000) {
        return resolvedSaleDateYMD;
      }
      return createdLocalYMD;
    }
    return resolvedSaleDateYMD;
  }

  if (createdLocalYMD) {
    return createdLocalYMD;
  }

  if (sale.invoiceNo) {
    const match = sale.invoiceNo.match(/^INV-(\d{4})(\d{2})(\d{2})-/i);
    if (match) {
      return `${match[1]}-${match[2]}-${match[3]}`;
    }
  }

  return getBusinessTodayYMD();
};

const formatLocalDDMMYYYY = (date: Date): string => {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = String(date.getFullYear());
  return `${day}/${month}/${year}`;
};

export const formatDate = (isoString?: string): string => {
  if (!isoString) return '—';
  if (typeof isoString !== 'string') {
    const ts = parseSafeTimestamp(isoString);
    return ts > 0 ? formatLocalDDMMYYYY(new Date(ts)) : '—';
  }
  const trimmed = isoString.trim();
  if (!trimmed) return '—';
  // If it's a date-only string YYYY-MM-DD, format calendar parts directly without UTC shift
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split('-').map(Number);
    return formatLocalDDMMYYYY(new Date(year, month - 1, day));
  }
  const date = new Date(trimmed);
  if (isNaN(date.getTime())) return isoString;
  return formatLocalDDMMYYYY(date);
};

/**
 * Formats just the 12-hour time string with AM/PM in device local timezone (e.g. "09:16 AM")
 */
export const formatTime12 = (isoString?: string): string => {
  if (!isoString) return '';
  const ts = typeof isoString === 'string' ? Date.parse(isoString) : parseSafeTimestamp(isoString);
  if (isNaN(ts) || ts <= 0) return '';
  const date = new Date(ts);
  if (isNaN(date.getTime())) return '';
  const hours24 = date.getHours();
  const ampm = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = String(hours24 % 12 || 12).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours12}:${minutes} ${ampm}`;
};

export const formatDateTime = (isoString?: string): string => {
  return formatDateTime12(isoString);
};

/**
 * Formats a timestamp into 12-hour format with AM/PM in device local timezone (e.g. "19/12/2026, 09:16 AM")
 */
export const formatDateTime12 = (isoString?: string): string => {
  if (!isoString) return '—';
  if (typeof isoString === 'string') {
    const hasTime = isoString.includes('T') || isoString.includes(':');
    if (!hasTime) return formatDate(isoString);
  }

  const ts = typeof isoString === 'string' ? Date.parse(isoString) : parseSafeTimestamp(isoString);
  const date = isNaN(ts) ? new Date(isoString as any) : new Date(ts);
  if (isNaN(date.getTime())) return typeof isoString === 'string' ? isoString : '—';
  return `${formatLocalDDMMYYYY(date)}, ${formatTime12(date.toISOString())}`;
};

/**
 * Helper to display invoice date and creation time together in 12-hour format (DD/MM/YYYY, hh:mm AM/PM).
 * Prioritizes the canonical business date, and combines with the creation time in device local timezone.
 */
export const formatInvoiceDisplayDateTime = (
  saleDate?: string,
  createdAt?: string,
  invoiceNo?: string
): string => {
  const businessDateStr = getInvoiceBusinessDate({ invoiceNo, saleDate, createdAt });
  const formattedDate = formatDate(businessDateStr);

  if (createdAt && (typeof createdAt !== 'string' || createdAt.includes('T') || createdAt.includes(':'))) {
    const timeStr = formatTime12(createdAt);
    if (timeStr) return `${formattedDate}, ${timeStr}`;
  }
  return formattedDate;
};

export const getGreetingByTime = (): string => {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good Morning';
  if (hour < 17) return 'Good Afternoon';
  return 'Good Evening';
};

/**
 * Converts numeric amount to Pakistani Rupee words for professional A4 invoices.
 * E.g., 5420.50 -> "Five Thousand Four Hundred Twenty Rupees and Fifty Paisas Only"
 */
export const amountToWords = (amount: number): string => {
  if (!amount || amount <= 0) return 'Zero Rupees Only';

  const ones = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
    'Seventeen', 'Eighteen', 'Nineteen'
  ];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const convertChunk = (n: number): string => {
    let str = '';
    if (n >= 100) {
      str += ones[Math.floor(n / 100)] + ' Hundred ';
      n %= 100;
    }
    if (n >= 20) {
      str += tens[Math.floor(n / 10)] + ' ';
      n %= 10;
    }
    if (n > 0) {
      str += ones[n] + ' ';
    }
    return str.trim();
  };

  const integerPart = Math.floor(amount);
  const decimalPart = Math.round((amount - integerPart) * 100);

  let result = '';
  const crore = Math.floor(integerPart / 10000000);
  let rem = integerPart % 10000000;
  const lakh = Math.floor(rem / 100000);
  rem %= 100000;
  const thousand = Math.floor(rem / 1000);
  rem %= 1000;
  const rest = rem;

  if (crore > 0) result += convertChunk(crore) + ' Crore ';
  if (lakh > 0) result += convertChunk(lakh) + ' Lakh ';
  if (thousand > 0) result += convertChunk(thousand) + ' Thousand ';
  if (rest > 0) result += convertChunk(rest) + ' ';

  result = result.trim() + ' Rupees';
  if (decimalPart > 0) {
    result += ' and ' + convertChunk(decimalPart) + ' Paisas';
  }
  return result.trim() + ' Only';
};

/**
 * Formats an invoice number for display.
 * e.g., "INV-20261105-0001" -> "INV 20261105 0001"
 */
export const formatInvoiceDisplay = (invoiceNo: string): string => {
  if (!invoiceNo) return '';
  const match = invoiceNo.match(/^INV[- ]?(\d{8})[- ]?(\d{4})$/i);
  if (match) {
    return `INV ${match[1]} ${match[2]}`;
  }
  return invoiceNo;
};
