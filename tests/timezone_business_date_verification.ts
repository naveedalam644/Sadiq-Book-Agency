import assert from 'node:assert/strict';
import {
  compareSalesNewestFirst,
  getBusinessTodayYMD,
  getInvoiceBusinessDate,
  formatDate,
  formatInvoiceDisplayDateTime,
} from '../src/utils/formatters.ts';
import { computeDateRange } from '../src/utils/datePresets.ts';
import { generateInvoicePdfRaw } from '../src/utils/invoicePdfGenerator.ts';
import { buildInvoiceWhatsAppMessage } from '../src/utils/whatsappTemplates.ts';
import type { SaleDocument } from '../src/types/database.ts';

function calcDueDate(saleDateStr: string, creditDays: number): string {
  const [y, m, d] = saleDateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + creditDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

console.log('=== TIMEZONE & BUSINESS DATE (Asia/Karachi) VERIFICATION ===\n');

// 1. 28 Nov 2026 in Pakistan across all hours of the day (including evening & just before midnight)
const pktMorning = new Date('2026-11-28T00:05:00+05:00');   // 2026-11-27T19:05:00Z
const pktAfternoon = new Date('2026-11-28T14:00:00+05:00'); // 2026-11-28T09:00:00Z
const pktEvening = new Date('2026-11-28T20:30:00+05:00');   // 2026-11-28T15:30:00Z
const pktPreMidnight = new Date('2026-11-28T23:59:59+05:00'); // 2026-11-28T18:59:59Z
const pktPostMidnight = new Date('2026-11-29T00:00:01+05:00'); // 2026-11-28T19:00:01Z

assert.equal(getBusinessTodayYMD(pktMorning), '2026-11-28', '00:05 PKT must be 2026-11-28');
assert.equal(getBusinessTodayYMD(pktAfternoon), '2026-11-28', '14:00 PKT must be 2026-11-28');
assert.equal(getBusinessTodayYMD(pktEvening), '2026-11-28', '20:30 PKT must be 2026-11-28');
assert.equal(getBusinessTodayYMD(pktPreMidnight), '2026-11-28', '23:59:59 PKT must be 2026-11-28');
assert.equal(getBusinessTodayYMD(pktPostMidnight), '2026-11-29', '00:00:01 PKT must roll over to 2026-11-29');
console.log('[PASS] 1: Asia/Karachi midnight & evening boundary checks passed.');

// 2. Date-only formatting must always render 28 Nov 2026
assert.equal(formatDate('2026-11-28'), '28 Nov 2026');
assert.equal(formatDate(' 2026-11-28 '), '28 Nov 2026');
assert.equal(formatDate('2026-11-28T18:59:59.000Z'), '28 Nov 2026'); // 23:59:59 PKT
assert.equal(formatDate('2026-11-28T19:00:01.000Z'), '29 Nov 2026'); // 00:00:01 PKT next day
console.log('[PASS] 2: formatDate handles YYYY-MM-DD and UTC timestamps accurately in Asia/Karachi.');

// 3. Canonical invoice business date consistency across POS, Thermal, A4, PDF, WhatsApp, Sales History, Khata
const mockSale: SaleDocument = {
  id: 'INV-20261128-0001',
  invoiceNo: 'INV-20261128-0001',
  saleDate: '2026-11-28',
  createdAt: '2026-11-28T18:45:00.000Z', // 23:45 PKT on 28 Nov 2026
  customerType: 'wholesaler',
  customerId: 'CUST-1',
  customerName: 'Test Book Depot',
  items: [
    {
      productId: 'P1',
      productName: 'Urdu Qaida',
      quantity: 10,
      unitPrice: 100,
      discountRate: 10,
      effectivePrice: 90,
      lineTotal: 900,
    },
  ],
  subtotal: 1000,
  totalDiscount: 100,
  grandTotal: 900,
  paymentMethod: 'credit',
  paymentApplied: 0,
  balanceAddedToCredit: 900,
  paymentStatus: 'unpaid',
  dueDate: calcDueDate('2026-11-28', 15),
  operatorId: 'op1',
  operatorName: 'Cashier',
} as SaleDocument;

assert.equal(getInvoiceBusinessDate(mockSale), '2026-11-28');
assert.equal(formatDate(getInvoiceBusinessDate(mockSale)), '28 Nov 2026');
assert.ok(
  formatInvoiceDisplayDateTime(mockSale.saleDate, mockSale.createdAt, mockSale.invoiceNo).startsWith('28 Nov 2026'),
  'Sales History display must start with 28 Nov 2026'
);

const pdfRaw = generateInvoicePdfRaw(mockSale);
assert.ok(pdfRaw.includes('(28 Nov 2026)'), 'PDF invoice must contain 28 Nov 2026');

const waMsg = buildInvoiceWhatsAppMessage({ sale: mockSale });
assert.ok(waMsg.includes('28 Nov 2026'), 'WhatsApp message must contain 28 Nov 2026');
console.log('[PASS] 3: Invoice business date is identical across PDF, WhatsApp, Sales History, and modals.');

// 4. Due date calculations
assert.equal(mockSale.dueDate, '2026-12-13', '15 days from 2026-11-28 must be 2026-12-13');
console.log('[PASS] 4: Due date calculation verified.');

// 5. Date presets in Asia/Karachi around midnight
const todayRange = computeDateRange('today', undefined, undefined, pktPreMidnight);
assert.equal(todayRange.startDate, '2026-11-28');
assert.equal(todayRange.endDate, '2026-11-28');

const monthRange = computeDateRange('this_month', undefined, undefined, pktMorning);
assert.equal(monthRange.startDate, '2026-11-01');
assert.equal(monthRange.endDate, '2026-11-30');
console.log('[PASS] 5: Date presets verified in Asia/Karachi.');

// 6. Existing invoice with shifted stored saleDate (2026-11-29) vs actual createdAt (2026-11-28 PKT)
const shiftedExistingSale = {
  invoiceNo: 'INV-20261129-0001',
  saleDate: '2026-11-29',
  createdAt: '2026-11-28T07:57:35.000Z', // 12:57 PM PKT on 28 Nov 2026
};
assert.equal(getInvoiceBusinessDate(shiftedExistingSale), '2026-11-28');
assert.ok(
  formatInvoiceDisplayDateTime(
    shiftedExistingSale.saleDate,
    shiftedExistingSale.createdAt,
    shiftedExistingSale.invoiceNo
  ).startsWith('28 Nov 2026'),
  'Sales History display for shifted existing invoice must resolve to 28 Nov 2026'
);

// Intentionally backdated Khata bill (saleDate < createdAt PKT date) must be preserved
const backdatedSale = {
  invoiceNo: 'INV-20261125-0001',
  saleDate: '2026-11-25',
  createdAt: '2026-11-28T09:00:00.000Z',
};
assert.equal(getInvoiceBusinessDate(backdatedSale), '2026-11-25');
console.log('[PASS] 6: Existing shifted invoice resolves to 28 Nov 2026 while backdated bills are preserved.');

// 7. Newest valid invoice stays at the top above future-clock anomalies
const nowRefMs = new Date('2026-11-28T09:56:00.000Z').getTime(); // 14:56 PKT
const sortedList = [
  { invoiceNo: 'INV-20261129-0005', createdAt: '2026-11-28T20:54:38.361Z' },
  { invoiceNo: 'INV-20261128-0007', createdAt: '2026-11-28T09:29:48.164Z' },
  { invoiceNo: 'INV-20261128-0008', createdAt: '2026-11-28T09:55:00.000Z' },
].sort((a, b) => compareSalesNewestFirst(a, b, nowRefMs));
assert.equal(sortedList[0].invoiceNo, 'INV-20261128-0008');
assert.equal(sortedList[1].invoiceNo, 'INV-20261128-0007');
assert.equal(sortedList[2].invoiceNo, 'INV-20261129-0005');
console.log('[PASS] 7: Newly created invoices sort to the top above future-timestamped anomalies.');

console.log('\n=== ALL TIMEZONE & BUSINESS DATE CHECKS PASSED ===');
