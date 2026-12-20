import assert from 'node:assert/strict';
import {
  applyServerClockSample,
  getSyncedNow,
  getSyncedNowISO,
  resetServerClock,
} from '../src/utils/serverClock.ts';
import {
  getBusinessTodayYMD,
  getDeviceTimeZone,
  getInvoiceBusinessDate,
  formatDate,
  formatInvoiceDisplayDateTime,
  compareSalesNewestFirst,
} from '../src/utils/formatters.ts';
import {
  formatSaleHistoryLocalDateTime,
  getSaleHistoryLocalDateYMD,
} from '../src/utils/saleHistoryHelpers.ts';
import {
  createCheckoutSession,
  getOrCreateCheckoutSession,
  type SimpleStorage,
} from '../src/services/saleService.ts';
import { generateInvoicePdfRaw } from '../src/utils/invoicePdfGenerator.ts';
import type { SaleDocument } from '../src/types/database.ts';

class MemoryStorage implements SimpleStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

const tz = getDeviceTimeZone();
console.log(`=== INVOICE CREATION & SERVER CLOCK VERIFICATION (TZ=${tz}) ===\n`);

try {
  // 1. Sub-minute jitter on an accurate device must leave clock unshifted (appliedOffsetMs === 0)
  resetServerClock();
  const realNowMs = Date.now();
  const accurateState = applyServerClockSample(realNowMs + 15_000, realNowMs);
  assert.equal(accurateState.synced, true);
  assert.equal(accurateState.appliedOffsetMs, 0);
  assert.equal(accurateState.isSkewed, false);
  console.log('[PASS] 1: Accurate devices (<1m drift) apply zero artificial offset.');

  // 2. Reproduces exact INV-135/INV-136 +13h terminal skew:
  // Suppose real world UTC moment is 2026-12-20T07:59:34.000Z (12:59:34 PM PKT on 20/12/2026),
  // while a misconfigured shop terminal has client clock 13 hours ahead (2026-12-20T20:59:34.000Z).
  resetServerClock();
  const trueUtcMs = Date.parse('2026-12-20T07:59:34.000Z');
  const skewedClientMs = Date.parse('2026-12-20T20:59:34.000Z'); // +13h skew
  const currentSystemMs = Date.now();
  // Simulate server sample anchored to currentSystemMs + (trueUtcMs - skewedClientMs)
  const expectedOffsetMs = trueUtcMs - skewedClientMs; // -13 hours
  const skewState = applyServerClockSample(currentSystemMs + expectedOffsetMs, currentSystemMs);

  assert.equal(skewState.isSkewed, true);
  assert.equal(skewState.absOffsetMinutes, 780); // 13 hours = 780 minutes

  // Verify getSyncedNow() corrects back by -13h (matching true server UTC moment)
  const correctedDelta = getSyncedNow().getTime() - (Date.now() + expectedOffsetMs);
  assert.ok(Math.abs(correctedDelta) < 500, 'getSyncedNow must mirror true server UTC');
  assert.ok(!Number.isNaN(Date.parse(getSyncedNowISO())));

  // Verify cached future-skewed checkout session in localStorage is rejected & rotated cleanly
  const store = new MemoryStorage();
  const storageKey = 'sba_checkout_session_T1';
  const futureYmd = getBusinessTodayYMD(new Date(Date.now() + 5 * 60_000));
  const fParts = futureYmd.split('-');
  const futureSessionId = `CS-${fParts[0].slice(-2)}${fParts[1]}${fParts[2]}-T1-AABBCC112233`;
  store.setItem(
    storageKey,
    JSON.stringify({
      checkoutSessionId: futureSessionId,
      terminalId: 'T1',
      sessionCreatedAt: new Date(Date.now() + 6 * 60 * 60_000).toISOString(), // 6h ahead of real server time
    })
  );
  const rotated = getOrCreateCheckoutSession('T1', store);
  assert.notEqual(
    rotated.checkoutSessionId,
    futureSessionId,
    'Future-skewed cached checkout session must be replaced cleanly'
  );
  assert.ok(
    Date.parse(rotated.sessionCreatedAt) <= getSyncedNow().getTime() + 60_000,
    'Rotated checkout sessionCreatedAt must match synced server time'
  );

  // Also test createCheckoutSession produces consistent synced timestamp
  const fresh = createCheckoutSession('T1', store);
  assert.ok(
    Date.parse(fresh.sessionCreatedAt) <= getSyncedNow().getTime() + 60_000,
    'createCheckoutSession must use server-calibrated time'
  );
  console.log('[PASS] 2: +13h terminal skew calibrated & future-skewed cached sessions automatically rotated.');

  // 3. Invoice created at 2026-12-20T07:59:34.000Z (20/12/2026 12:59 PM PKT) displays 20/12/2026 cleanly across TZs
  resetServerClock();
  const cleanSale: SaleDocument = {
    id: 'INV-200',
    invoiceNo: 'INV-200',
    checkoutSessionId: 'CS-261220-T1-CLEAN0000001',
    saleDate: '2026-12-20',
    createdAt: '2026-12-20T07:59:34.000Z',
    serverCreatedAt: '2026-12-20T07:59:34.000Z',
    customerType: 'parchon',
    customerName: 'Shaheen Book Ulandhar',
    items: [
      {
        productId: 'P1',
        productName: 'Urdu Book',
        quantity: 2,
        unitPrice: 500,
        discountRate: 0,
        effectivePrice: 500,
        lineTotal: 1000,
      },
    ],
    subtotal: 1000,
    totalDiscount: 0,
    grandTotal: 1000,
    paymentMethod: 'cash',
    paymentApplied: 1000,
    balanceAddedToCredit: 0,
    paymentStatus: 'paid',
    operatorUserId: 'op1',
    operatorName: 'Cashier',
    updatedAt: '2026-12-20T07:59:34.000Z',
  };

  const expectedByTz: Record<string, string> = {
    'Asia/Karachi': '20/12/2026, 12:59 PM',
    UTC: '20/12/2026, 07:59 AM',
    'America/New_York': '20/12/2026, 02:59 AM',
  };
  if (expectedByTz[tz]) {
    assert.equal(formatSaleHistoryLocalDateTime(cleanSale), expectedByTz[tz]);
    assert.equal(
      formatInvoiceDisplayDateTime(cleanSale.saleDate, cleanSale.createdAt, cleanSale.invoiceNo),
      expectedByTz[tz]
    );
    assert.equal(getSaleHistoryLocalDateYMD(cleanSale), '2026-12-20');
    assert.equal(getInvoiceBusinessDate(cleanSale), '2026-12-20');
    assert.equal(formatDate(getInvoiceBusinessDate(cleanSale)), '20/12/2026');
    assert.ok(generateInvoicePdfRaw(cleanSale).includes('(20/12/2026)'));
  }
  console.log('[PASS] 3: Clean server-calibrated invoice shows exact 20/12/2026 and 12h AM/PM time across timezones.');

  // 4. Offline-created skewed invoice (skewed client createdAt vs authoritative serverCreatedAt) heals cleanly on read
  const offlineSkewedSale: SaleDocument = {
    ...cleanSale,
    id: 'INV-201',
    invoiceNo: 'INV-201',
    createdAt: '2026-12-20T20:59:34.000Z', // Skewed client clock while offline (+13h)
    serverCreatedAt: '2026-12-20T07:59:34.000Z', // Server-assigned authoritative timestamp upon sync
  };
  if (expectedByTz[tz]) {
    assert.equal(formatSaleHistoryLocalDateTime(offlineSkewedSale), expectedByTz[tz]);
    assert.equal(getSaleHistoryLocalDateYMD(offlineSkewedSale), '2026-12-20');
    assert.equal(getInvoiceBusinessDate(offlineSkewedSale), '2026-12-20');
  }

  // Comparator must also rank using authoritative timestamp so offline future-skewed invoice doesn't float permanently at top
  const laterTrueSale: SaleDocument = {
    ...cleanSale,
    id: 'INV-202',
    invoiceNo: 'INV-202',
    createdAt: '2026-12-20T08:15:00.000Z',
    serverCreatedAt: '2026-12-20T08:15:00.000Z',
  };
  assert.ok(
    compareSalesNewestFirst(laterTrueSale, offlineSkewedSale) < 0,
    'Later real invoice (08:15Z) must sort ahead of earlier offline-skewed invoice (serverCreatedAt 07:59Z)'
  );
  console.log('[PASS] 4: Authoritative serverCreatedAt heals offline-skewed display and sorting cleanly.');

  // 5. Around midnight in Asia/Karachi: 2026-12-20T18:55:00Z = 20/12/2026 11:55 PM PKT; 19:05:00Z = 21/12/2026 12:05 AM PKT
  const preMidnightPkt: SaleDocument = {
    ...cleanSale,
    createdAt: '2026-12-20T18:55:00.000Z',
    serverCreatedAt: '2026-12-20T18:55:00.000Z',
  };
  const postMidnightPkt: SaleDocument = {
    ...cleanSale,
    createdAt: '2026-12-20T19:05:00.000Z',
    serverCreatedAt: '2026-12-20T19:05:00.000Z',
  };
  if (tz === 'Asia/Karachi') {
    assert.equal(formatSaleHistoryLocalDateTime(preMidnightPkt), '20/12/2026, 11:55 PM');
    assert.equal(formatSaleHistoryLocalDateTime(postMidnightPkt), '21/12/2026, 12:05 AM');
  } else if (tz === 'UTC') {
    assert.equal(formatSaleHistoryLocalDateTime(preMidnightPkt), '20/12/2026, 06:55 PM');
    assert.equal(formatSaleHistoryLocalDateTime(postMidnightPkt), '20/12/2026, 07:05 PM');
  } else if (tz === 'America/New_York') {
    assert.equal(formatSaleHistoryLocalDateTime(preMidnightPkt), '20/12/2026, 01:55 PM');
    assert.equal(formatSaleHistoryLocalDateTime(postMidnightPkt), '20/12/2026, 02:05 PM');
  }
  console.log('[PASS] 5: Midnight boundary renders accurately across all device timezones.');

  // 6. Sale History newest-first sorting with INV-131..INV-136 + new server-synced INV-137/INV-138 + pagination merge
  const refNowMs = Date.parse('2026-12-20T09:30:00.000Z'); // 02:30 PM PKT on 20/12/2026
  const sampleHistory = [
    { id: 'INV-131', invoiceNo: 'INV-131', createdAt: '2026-12-20T03:53:09.158Z' },
    { id: 'INV-134', invoiceNo: 'INV-134', createdAt: '2026-12-20T20:47:41.532Z' },
    { id: 'INV-136', invoiceNo: 'INV-136', createdAt: '2026-12-20T21:49:22.187Z' },
    {
      id: 'INV-137',
      invoiceNo: 'INV-137',
      createdAt: '2026-12-20T09:29:00.000Z',
      serverCreatedAt: '2026-12-20T09:29:00.000Z',
    },
    { id: 'INV-132', invoiceNo: 'INV-132', createdAt: '2026-12-20T04:06:09.518Z' },
    { id: 'INV-135', invoiceNo: 'INV-135', createdAt: '2026-12-20T20:59:34.544Z' },
    {
      id: 'INV-138',
      invoiceNo: 'INV-138',
      createdAt: '2026-12-20T09:30:00.000Z',
      serverCreatedAt: '2026-12-20T09:30:00.000Z',
    },
    { id: 'INV-133', invoiceNo: 'INV-133', createdAt: '2026-12-20T20:00:29.361Z' },
  ];

  // Expected descending order: newly created server-verified INV-138 -> INV-137 at very top,
  // followed strictly by INV-136 -> INV-135 -> INV-134 -> INV-133 -> INV-132 -> INV-131.
  const ordered = [...sampleHistory].sort((a, b) => compareSalesNewestFirst(a, b, refNowMs));
  assert.deepEqual(
    ordered.map((s) => s.invoiceNo),
    ['INV-138', 'INV-137', 'INV-136', 'INV-135', 'INV-134', 'INV-133', 'INV-132', 'INV-131']
  );

  // Also check next-day chronology (once real UTC passes 21:49Z, INV-139 is naturally newest)
  const nextDayRefMs = Date.parse('2026-12-21T05:00:00.000Z');
  const nextDayWithNew = [
    ...ordered,
    {
      id: 'INV-139',
      invoiceNo: 'INV-139',
      createdAt: '2026-12-21T04:55:00.000Z',
      serverCreatedAt: '2026-12-21T04:55:00.000Z',
    },
  ].sort((a, b) => compareSalesNewestFirst(a, b, nextDayRefMs));
  assert.deepEqual(
    nextDayWithNew.map((s) => s.invoiceNo),
    ['INV-139', 'INV-138', 'INV-137', 'INV-136', 'INV-135', 'INV-134', 'INV-133', 'INV-132', 'INV-131']
  );

  // Same-timestamp tie-break and incremental pagination merge preserve strict order
  const sameTsTie = [
    { id: 'INV-140', invoiceNo: 'INV-140', createdAt: '2026-12-21T05:00:00.000Z', serverCreatedAt: '2026-12-21T05:00:00.000Z' },
    { id: 'INV-141', invoiceNo: 'INV-141', createdAt: '2026-12-21T05:00:00.000Z', serverCreatedAt: '2026-12-21T05:00:00.000Z' },
  ];
  const page1 = [nextDayWithNew[0], nextDayWithNew[1], sameTsTie[0]];
  const page2 = [nextDayWithNew[2], nextDayWithNew[3], nextDayWithNew[4], sameTsTie[1]];
  const page3 = [nextDayWithNew[5], nextDayWithNew[6], nextDayWithNew[7], nextDayWithNew[8]];
  const paginatedMerged = [...page1, ...page2, ...page3].sort((a, b) => compareSalesNewestFirst(a, b, nextDayRefMs));
  assert.deepEqual(
    paginatedMerged.map((s) => s.invoiceNo),
    ['INV-141', 'INV-140', 'INV-139', 'INV-138', 'INV-137', 'INV-136', 'INV-135', 'INV-134', 'INV-133', 'INV-132', 'INV-131']
  );
  console.log('[PASS] 6: Sale History newest-first sorting, INV-136..INV-131 order, tie-break & pagination merge passed.');

  console.log(`\n=== ALL SERVER CLOCK & MULTI-TIMEZONE CHECKS PASSED (TZ=${tz}) ===`);
} finally {
  resetServerClock();
}
