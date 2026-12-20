import assert from 'node:assert/strict';
import {
  compareSalesNewestFirst,
  getBusinessTodayYMD,
  getDeviceTimeZone,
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

const activeTZ = getDeviceTimeZone();
console.log(`=== DEVICE LOCAL TIMEZONE VERIFICATION (TZ=${activeTZ}) ===\n`);

// 1. Device local calendar date 29 Nov 2026 across all hours of the day (including evening & midnight)
const localMorning = new Date(2026, 10, 29, 0, 5, 0);
const localAfternoon = new Date(2026, 10, 29, 14, 0, 0);
const localEvening = new Date(2026, 10, 29, 21, 0, 0);
const localPreMidnight = new Date(2026, 10, 29, 23, 59, 59);
const localPostMidnight = new Date(2026, 10, 30, 0, 0, 1);

assert.equal(getBusinessTodayYMD(localMorning), '2026-11-29', '00:05 local must be 2026-11-29');
assert.equal(getBusinessTodayYMD(localAfternoon), '2026-11-29', '14:00 local must be 2026-11-29');
assert.equal(getBusinessTodayYMD(localEvening), '2026-11-29', '21:00 local must be 2026-11-29');
assert.equal(getBusinessTodayYMD(localPreMidnight), '2026-11-29', '23:59:59 local must be 2026-11-29');
assert.equal(getBusinessTodayYMD(localPostMidnight), '2026-11-30', '00:00:01 local must roll over to 2026-11-30');
console.log('[PASS] 1: Device local midnight & evening boundary checks passed (29 Nov 2026).');

// 2. Date-only formatting must always render 29/11/2026 (DD/MM/YYYY) regardless of device timezone
assert.equal(formatDate('2026-11-29'), '29/11/2026');
assert.equal(formatDate(' 2026-11-29 '), '29/11/2026');
assert.equal(formatDate(localEvening.toISOString()), '29/11/2026', 'Local 21:00 ISO timestamp must format as 29/11/2026 in device local timezone');
console.log('[PASS] 2: formatDate handles YYYY-MM-DD and local-timezone timestamps accurately (DD/MM/YYYY).');

// 3. Canonical invoice business date consistency across POS, Sales History, PDF, WhatsApp, modals
const mockSale: SaleDocument = {
  id: 'INV-20261129-0001',
  invoiceNo: 'INV-20261129-0001',
  saleDate: getBusinessTodayYMD(localEvening),
  createdAt: localEvening.toISOString(),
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
  dueDate: calcDueDate('2026-11-29', 15),
  operatorId: 'op1',
  operatorName: 'Cashier',
} as SaleDocument;

assert.equal(getInvoiceBusinessDate(mockSale), '2026-11-29');
assert.equal(formatDate(getInvoiceBusinessDate(mockSale)), '29/11/2026');
assert.ok(
  formatInvoiceDisplayDateTime(mockSale.saleDate, mockSale.createdAt, mockSale.invoiceNo).startsWith('29/11/2026'),
  'Sales History display must start with 29/11/2026'
);

const pdfRaw = generateInvoicePdfRaw(mockSale);
assert.ok(pdfRaw.includes('(29/11/2026)'), 'PDF invoice must contain 29/11/2026');

const waMsg = buildInvoiceWhatsAppMessage({ sale: mockSale });
assert.ok(waMsg.includes('29/11/2026'), 'WhatsApp message must contain 29/11/2026');
console.log('[PASS] 3: Invoice business date is identical across PDF, WhatsApp, Sales History, and modals.');

// 4. Due date calculation
assert.equal(mockSale.dueDate, '2026-12-14', '15 days from 2026-11-29 must be 2026-12-14');
console.log('[PASS] 4: Due date calculation verified.');

// 5. Date presets in device local timezone around midnight
const todayRange = computeDateRange('today', undefined, undefined, localPreMidnight);
assert.equal(todayRange.startDate, '2026-11-29');
assert.equal(todayRange.endDate, '2026-11-29');

const monthRange = computeDateRange('this_month', undefined, undefined, localMorning);
assert.equal(monthRange.startDate, '2026-11-01');
assert.equal(monthRange.endDate, '2026-11-30');
console.log('[PASS] 5: Date presets verified in device local timezone.');

// 6. Backdated Khata bill (saleDate < createdAt local date) must be preserved
const backdatedSale = {
  invoiceNo: 'INV-20261125-0001',
  saleDate: '2026-11-25',
  createdAt: localEvening.toISOString(),
};
assert.equal(getInvoiceBusinessDate(backdatedSale), '2026-11-25');
console.log('[PASS] 6: Backdated Khata bills are preserved.');

// 7. Newest valid invoice stays at the top strictly by canonical UTC creation timestamp
const nowRefMs = localEvening.getTime();
const sortedList = [
  { invoiceNo: 'INV-20261129-0001', createdAt: new Date(nowRefMs - 600_000).toISOString() },
  { invoiceNo: 'INV-20261130-0001', createdAt: new Date(nowRefMs + 3600_000).toISOString() },
  { invoiceNo: 'INV-20261129-0002', createdAt: new Date(nowRefMs - 60_000).toISOString() },
].sort((a, b) => compareSalesNewestFirst(a, b));
assert.equal(sortedList[0].invoiceNo, 'INV-20261130-0001');
assert.equal(sortedList[1].invoiceNo, 'INV-20261129-0002');
assert.equal(sortedList[2].invoiceNo, 'INV-20261129-0001');
console.log('[PASS] 7: Canonical UTC timestamp descending places newest invoice first regardless of local clock.');

console.log(`\n=== ALL DEVICE LOCAL TIMEZONE CHECKS PASSED (TZ=${activeTZ}) ===`);
