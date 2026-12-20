import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  getDeviceTimeZone,
  getBusinessTodayYMD,
  getInvoiceBusinessDate,
  formatDate,
  formatTime12,
  formatDateTime,
  formatDateTime12,
  formatInvoiceDisplayDateTime,
  compareSalesNewestFirst,
} from '../src/utils/formatters.ts';
import { getInclusiveQueryBounds } from '../src/utils/datePresets.ts';
import {
  getSaleHistoryLocalDateYMD,
  formatSaleHistoryLocalDateTime,
} from '../src/utils/saleHistoryHelpers.ts';
import { generateInvoicePdfRaw } from '../src/utils/invoicePdfGenerator.ts';
import { buildInvoiceWhatsAppMessage } from '../src/utils/whatsappTemplates.ts';
import type { SaleDocument } from '../src/types/database.ts';

const tz = getDeviceTimeZone();
console.log(`=== WEBSITE-WIDE DEVICE LOCAL DATE/TIME VERIFICATION (TZ=${tz}) ===\n`);

// 1. Static source check: no fixed timezone runtime dependencies in src/
const srcDir = path.resolve(process.cwd(), 'src');
const walkFiles = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) out.push(full);
  }
  return out;
};

for (const file of walkFiles(srcDir)) {
  const raw = fs.readFileSync(file, 'utf8');
  const codeOnly = raw.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.equal(
    /['"`]Asia\/Karachi['"`]|['"`]Asia\/Islamabad['"`]/.test(codeOnly),
    false,
    `Hardcoded fixed timezone literal found in ${file}`
  );
  assert.equal(
    /\.toLocaleDateString\s*\(|\.toLocaleTimeString\s*\(/.test(codeOnly),
    false,
    `Direct unstandardized toLocaleDateString/toLocaleTimeString found in ${file}`
  );
}
console.log('[PASS] 1: Zero hardcoded fixed timezones or unstandardized toLocale* calls in src/.');

// 2. Display format consistency: DD/MM/YYYY and 12-hour AM/PM in device local timezone
assert.equal(formatDate('2026-12-19'), '19/12/2026');
assert.equal(formatDate('2026-01-05'), '05/01/2026');
assert.equal(formatDate(''), '—');

const localSample = new Date(2026, 11, 19, 21, 7, 0); // 19 Dec 2026, 09:07 PM local
assert.equal(getBusinessTodayYMD(localSample), '2026-12-19');
assert.equal(formatDate(localSample.toISOString()), '19/12/2026');
assert.equal(formatTime12(localSample.toISOString()), '09:07 PM');
assert.equal(formatDateTime12(localSample.toISOString()), '19/12/2026, 09:07 PM');
assert.equal(formatDateTime(localSample.toISOString()), '19/12/2026, 09:07 PM');
console.log('[PASS] 2: formatDate (DD/MM/YYYY), formatTime12, formatDateTime, and formatDateTime12 match.');

// 3. Cross-timezone UTC instant accuracy (no one-day-ahead shift on device)
// Reference instant: 2026-12-19T22:30:00.000Z
// - In Asia/Karachi (UTC+5): 20/12/2026, 03:30 AM
// - In UTC (UTC+0):          19/12/2026, 10:30 PM
// - In America/New_York (-5): 19/12/2026, 05:30 PM
const lateUtcInstant = '2026-12-19T22:30:00.000Z';
const expectedForTz: Record<string, { ymd: string; dmy: string; time12: string }> = {
  'Asia/Karachi': { ymd: '2026-12-20', dmy: '20/12/2026', time12: '03:30 AM' },
  UTC: { ymd: '2026-12-19', dmy: '19/12/2026', time12: '10:30 PM' },
  'America/New_York': { ymd: '2026-12-19', dmy: '19/12/2026', time12: '05:30 PM' },
};
if (expectedForTz[tz]) {
  const exp = expectedForTz[tz];
  assert.equal(getBusinessTodayYMD(new Date(lateUtcInstant)), exp.ymd);
  assert.equal(formatDate(lateUtcInstant), exp.dmy);
  assert.equal(formatTime12(lateUtcInstant), exp.time12);
  assert.equal(formatDateTime12(lateUtcInstant), `${exp.dmy}, ${exp.time12}`);

  const historicalShiftedSale: SaleDocument = {
    id: 'sale_shift_1',
    invoiceNo: 'INV-20261220-0001',
    saleDate: '2026-12-20', // Stored when PKT rolled over or previous shift happened
    createdAt: lateUtcInstant,
    customerType: 'parchon',
    customerName: 'Walk-in',
    items: [
      {
        productId: 'P1',
        productName: 'Test Book',
        quantity: 1,
        unitPrice: 500,
        discountRate: 0,
        effectivePrice: 500,
        lineTotal: 500,
      },
    ],
    subtotal: 500,
    totalDiscount: 0,
    grandTotal: 500,
    paymentMethod: 'cash',
    paymentApplied: 500,
    balanceAddedToCredit: 0,
    paymentStatus: 'paid',
    operatorId: 'op1',
    operatorName: 'Cashier',
  } as SaleDocument;

  assert.equal(getInvoiceBusinessDate(historicalShiftedSale), exp.ymd);
  assert.equal(getSaleHistoryLocalDateYMD(historicalShiftedSale), exp.ymd);
  assert.equal(
    formatInvoiceDisplayDateTime(
      historicalShiftedSale.saleDate,
      historicalShiftedSale.createdAt,
      historicalShiftedSale.invoiceNo
    ),
    `${exp.dmy}, ${exp.time12}`
  );
  assert.equal(formatSaleHistoryLocalDateTime(historicalShiftedSale), `${exp.dmy}, ${exp.time12}`);
  assert.ok(generateInvoicePdfRaw(historicalShiftedSale).includes(`(${exp.dmy})`));
  assert.ok(buildInvoiceWhatsAppMessage({ sale: historicalShiftedSale }).includes(exp.dmy));

  // Verify local day query bounds convert local midnight/end-of-day accurately
  const bounds = getInclusiveQueryBounds('2026-12-19', '2026-12-19');
  if (tz === 'Asia/Karachi') {
    assert.equal(bounds.startIso, '2026-12-18T19:00:00.000Z');
    assert.equal(bounds.endIso, '2026-12-19T18:59:59.999Z');
  } else if (tz === 'UTC') {
    assert.equal(bounds.startIso, '2026-12-19T00:00:00.000Z');
    assert.equal(bounds.endIso, '2026-12-19T23:59:59.999Z');
  } else if (tz === 'America/New_York') {
    assert.equal(bounds.startIso, '2026-12-19T05:00:00.000Z');
    assert.equal(bounds.endIso, '2026-12-20T04:59:59.999Z');
  }
}
console.log('[PASS] 3: Cross-timezone resolution, PDF, WhatsApp, Sales History, and query bounds passed.');

// 4. Explicit backdated invoice (>= 2 days away from createdAt) preserves its explicit calendar date across all timezones
const backdatedSale: SaleDocument = {
  id: 'sale_backdated',
  invoiceNo: 'INV-20261210-0001',
  saleDate: '2026-12-10',
  createdAt: lateUtcInstant,
  customerType: 'wholesaler',
  customerName: 'Backdated Customer',
  items: [],
  subtotal: 1000,
  totalDiscount: 0,
  grandTotal: 1000,
  paymentMethod: 'credit',
  paymentApplied: 0,
  balanceAddedToCredit: 1000,
  paymentStatus: 'unpaid',
  operatorId: 'op1',
  operatorName: 'Admin',
} as SaleDocument;
assert.equal(getInvoiceBusinessDate(backdatedSale), '2026-12-10');
assert.equal(getSaleHistoryLocalDateYMD(backdatedSale), '2026-12-10');
assert.ok(formatInvoiceDisplayDateTime(backdatedSale.saleDate, backdatedSale.createdAt, backdatedSale.invoiceNo).startsWith('10/12/2026'));
assert.ok(formatSaleHistoryLocalDateTime(backdatedSale).startsWith('10/12/2026'));
console.log('[PASS] 4: Explicit backdated invoice date preserved without timezone shift.');

// 5. Canonical UTC newest-first sorting invariant regardless of timezone
const sOlder = { id: 'a', invoiceNo: '0009', createdAt: '2026-12-19T22:00:00.000Z' };
const sNewer = { id: 'b', invoiceNo: '0010', createdAt: '2026-12-19T22:30:00.000Z' };
assert.ok(compareSalesNewestFirst(sNewer, sOlder) < 0);
console.log('[PASS] 5: Newest-first comparator strictly uses UTC instant descending.');
console.log(`\n=== ALL CHECKS PASSED ON TZ=${tz} ===`);
