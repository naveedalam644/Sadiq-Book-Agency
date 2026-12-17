/**
 * Utility functions for date, currency, and role formatting across the bookstore app.
 */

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

/**
 * Deterministic newest-first comparator for sales invoices across all devices.
 * Sorts strictly by canonical UTC creation timestamp descending (never relying on
 * the local device's Date.now() clock), with numeric-aware invoiceNo/id tie-breaker.
 */
export const compareSalesNewestFirst = (
  a: { id?: string; createdAt?: unknown; sessionCreatedAt?: unknown; invoiceNo?: string },
  b: { id?: string; createdAt?: unknown; sessionCreatedAt?: unknown; invoiceNo?: string }
): number => {
  const tA = parseSafeTimestamp(a.createdAt || a.sessionCreatedAt);
  const tB = parseSafeTimestamp(b.createdAt || b.sessionCreatedAt);
  if (tB !== tA) return tB - tA;

  const keyA = a.invoiceNo || a.id || '';
  const keyB = b.invoiceNo || b.id || '';
  const invCmp = keyB.localeCompare(keyA, undefined, { numeric: true, sensitivity: 'base' });
  if (invCmp !== 0) return invCmp;

  return (b.id || '').localeCompare(a.id || '');
};

/**
 * Returns today's business date formatted as YYYY-MM-DD in the device's local timezone.
 */
export const getBusinessTodayYMD = (refDate: Date = new Date()): string => {
  const d = isNaN(refDate.getTime()) ? new Date() : refDate;
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/**
 * Extracts canonical business date (YYYY-MM-DD) for an invoice in the device's local timezone.
 * Prioritizes date-only saleDate, converts timestamp saleDate to device local date,
 * then falls back to invoiceNo date prefix and createdAt in device local date.
 * If a stored saleDate or invoiceNo date is ahead of the immutable createdAt local date
 * (caused by a prior UTC/timezone shift), it resolves to the true local creation date.
 */
export const getInvoiceBusinessDate = (sale?: { invoiceNo?: string; saleDate?: string; createdAt?: string }): string => {
  if (!sale) return getBusinessTodayYMD();

  let createdLocalYMD: string | null = null;
  if (sale.createdAt) {
    const createdDate = new Date(sale.createdAt);
    if (!isNaN(createdDate.getTime())) {
      createdLocalYMD = getBusinessTodayYMD(createdDate);
    }
  }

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
    if (createdLocalYMD && resolvedSaleDateYMD > createdLocalYMD) {
      return createdLocalYMD;
    }
    return resolvedSaleDateYMD;
  }

  if (sale.invoiceNo) {
    const match = sale.invoiceNo.match(/^INV-(\d{4})(\d{2})(\d{2})-/i);
    if (match) {
      const invYMD = `${match[1]}-${match[2]}-${match[3]}`;
      if (createdLocalYMD && invYMD > createdLocalYMD) {
        return createdLocalYMD;
      }
      return invYMD;
    }
  }

  if (createdLocalYMD) {
    return createdLocalYMD;
  }
  if (sale.createdAt) {
    return sale.createdAt.split('T')[0];
  }
  return getBusinessTodayYMD();
};

export const formatDate = (isoString?: string): string => {
  if (!isoString) return '—';
  const trimmed = isoString.trim();
  // If it's a date-only string YYYY-MM-DD, construct a local calendar Date
  // so it always displays the exact stored calendar date without timezone shift
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [year, month, day] = trimmed.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(date);
  }
  const date = new Date(trimmed);
  if (isNaN(date.getTime())) return isoString;
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
};

export const formatDateTime = (isoString?: string): string => {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (isNaN(date.getTime())) return isoString;
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
};

/**
 * Formats a timestamp into 12-hour format with AM/PM in device local timezone (e.g. "12 Nov 2026, 09:16 AM")
 */
export const formatDateTime12 = (isoString?: string): string => {
  if (!isoString) return '—';
  const hasTime = isoString.includes('T') || isoString.includes(':');
  if (!hasTime) return formatDate(isoString);

  const date = new Date(isoString);
  if (isNaN(date.getTime())) return isoString;
  const datePart = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);

  const timePart = new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);

  return `${datePart}, ${timePart}`;
};

/**
 * Formats just the 12-hour time string with AM/PM in device local timezone (e.g. "09:16 AM")
 */
export const formatTime12 = (isoString?: string): string => {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
};

/**
 * Helper to display invoice date and creation time together in 12-hour format.
 * Prioritizes the canonical business date, and combines with the creation time in device local timezone.
 */
export const formatInvoiceDisplayDateTime = (
  saleDate?: string,
  createdAt?: string,
  invoiceNo?: string
): string => {
  const businessDateStr = getInvoiceBusinessDate({ invoiceNo, saleDate, createdAt });
  const formattedDate = formatDate(businessDateStr);

  if (createdAt && (createdAt.includes('T') || createdAt.includes(':'))) {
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
