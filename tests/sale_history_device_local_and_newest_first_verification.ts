import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { compareSalesNewestFirst, getDeviceTimeZone } from '../src/utils/formatters.ts';
import {
  formatSaleHistoryLocalDateTime,
  getSaleHistoryLocalDateYMD,
  matchesSaleHistoryFilters,
} from '../src/utils/saleHistoryHelpers.ts';

let passed = 0;
const test = (name: string, fn: () => void) => {
  try {
    fn();
    passed++;
    console.log(`✅ PASS: ${name}`);
  } catch (err) {
    console.error(`❌ FAIL: ${name}`);
    console.error(err);
    process.exit(1);
  }
};

const activeTz = getDeviceTimeZone();
console.log(`\n================================================================`);
console.log(`📋 DEVICE LOCAL TIME & NEWEST-FIRST ORDER TEST (TZ=${activeTz})`);
console.log(`================================================================\n`);

test('1. Same UTC Invoice Renders in Current Device Local Time (12h AM/PM) Without Hardcoded Timezone', () => {
  const sampleUtcInstant = '2026-12-16T21:15:00.000Z';
  const sale = {
    invoiceNo: 'INV-200',
    saleDate: '2026-12-16',
    createdAt: sampleUtcInstant,
  };

  const formatted = formatSaleHistoryLocalDateTime(sale);
  const localYmd = getSaleHistoryLocalDateYMD(sale);

  if (activeTz === 'Asia/Karachi') {
    assert.equal(formatted, '17/12/2026, 02:15 AM');
    assert.equal(localYmd, '2026-12-17');
  } else if (activeTz === 'UTC') {
    assert.equal(formatted, '16/12/2026, 09:15 PM');
    assert.equal(localYmd, '2026-12-16');
  } else if (activeTz === 'America/New_York') {
    assert.equal(formatted, '16/12/2026, 04:15 PM');
    assert.equal(localYmd, '2026-12-16');
  }

  // Date filter aligns with displayed device-local calendar day
  assert.equal(
    matchesSaleHistoryFilters(sale, { startDate: localYmd, endDate: localYmd }),
    true
  );

  // Explicit >= 2-day backdated Khata bill preserves calendar date across devices
  const backdated = {
    invoiceNo: 'INV-199',
    saleDate: '2026-12-10',
    createdAt: '2026-12-16T12:00:00.000Z',
  };
  assert.equal(getSaleHistoryLocalDateYMD(backdated), '2026-12-10');
  assert.ok(formatSaleHistoryLocalDateTime(backdated).startsWith('10/12/2026, '));
});

test('2. No Hardcoded Asia/Karachi or Fixed Offset Remains in Sale History or Print Helpers', () => {
  const helpersSrc = fs.readFileSync(
    path.join(process.cwd(), 'src', 'utils', 'saleHistoryHelpers.ts'),
    'utf8'
  );
  const a4Src = fs.readFileSync(
    path.join(process.cwd(), 'src', 'components', 'pos', 'A4InvoiceModal.tsx'),
    'utf8'
  );
  const salesHistSrc = fs.readFileSync(
    path.join(process.cwd(), 'src', 'pages', 'SalesHistory.tsx'),
    'utf8'
  );

  assert.ok(!helpersSrc.includes('Asia/Karachi'));
  assert.ok(!helpersSrc.includes('UTC+05:00'));
  assert.ok(a4Src.includes('formatSaleHistoryLocalDateTime(sale)'));
  assert.ok(salesHistSrc.includes('formatSaleHistoryLocalDateTime(sale)'));
  assert.ok(salesHistSrc.includes('formatSaleHistoryLocalDateTime(selectedSale)'));
});

test('3. Newest Invoice Appears First Across Devices, Clock Skew, Same-Timestamp Tie-Break & Sequential IDs', () => {
  // Even if another device had its clock slightly ahead, canonical UTC timestamp always places newest first
  const invoices = [
    { id: 'INV-9', invoiceNo: 'INV-9', createdAt: '2026-12-17T10:00:00.000Z' },
    { id: 'INV-10', invoiceNo: 'INV-10', createdAt: '2026-12-17T10:00:00.000Z' }, // Same timestamp as INV-9
    { id: 'INV-20261217-0001', invoiceNo: 'INV-20261217-0001', createdAt: '2026-12-17T08:00:00.000Z' },
    { id: 'INV-155', invoiceNo: 'INV-155', createdAt: new Date(Date.now() + 3600_000).toISOString() },
  ];

  const sorted = [...invoices].sort((a, b) => compareSalesNewestFirst(a, b));
  assert.deepEqual(
    sorted.map((s) => s.invoiceNo),
    ['INV-155', 'INV-10', 'INV-9', 'INV-20261217-0001']
  );

  // Across-page merge preserves newest -> oldest order
  const page1 = [sorted[0], sorted[1]];
  const page2 = [sorted[2], sorted[3]];
  const merged = [...page2, ...page1].sort((a, b) => compareSalesNewestFirst(a, b));
  assert.deepEqual(
    merged.map((s) => s.invoiceNo),
    ['INV-155', 'INV-10', 'INV-9', 'INV-20261217-0001']
  );
});

console.log(`\n🎉 ALL DEVICE LOCAL TIME & ORDERING TESTS PASSED (${passed}/3) for TZ=${activeTz}!\n`);
