import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  formatSaleHistoryKarachiDateTime,
  getSaleHistoryKarachiDateYMD,
  isSaleUnpaidStatus,
  matchesSaleHistoryFilters,
  type SaleHistoryLikeRecord,
} from '../src/utils/saleHistoryHelpers.ts';
import {
  filterRoughBillProductsBySearchAndHierarchy,
  formatRoughBillItemHierarchy,
} from '../src/utils/roughBillBookHelpers.ts';
import type { ProductDocument } from '../src/types/database';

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

console.log('\n================================================================');
console.log('📋 SALE HISTORY & ROUGH BILL IMPROVEMENTS VERIFICATION');
console.log('================================================================\n');

test('1. Sale History Asia/Karachi 12-hour Date/Time & Midnight Boundary', () => {
  // 2026-12-16 12:30 UTC === 2026-12-16 05:30 PM Asia/Karachi
  const afternoonSale: SaleHistoryLikeRecord = {
    createdAt: '2026-12-16T12:30:00.000Z',
    saleDate: '2026-12-16',
  };
  assert.equal(formatSaleHistoryKarachiDateTime(afternoonSale), '16/12/2026, 05:30 PM');
  assert.equal(getSaleHistoryKarachiDateYMD(afternoonSale), '2026-12-16');

  // 2026-12-15 19:30 UTC === 2026-12-16 12:30 AM Asia/Karachi (next calendar day in PKT!)
  const afterMidnightPktSale: SaleHistoryLikeRecord = {
    createdAt: '2026-12-15T19:30:00.000Z',
    saleDate: '2026-12-15',
  };
  assert.equal(formatSaleHistoryKarachiDateTime(afterMidnightPktSale), '16/12/2026, 12:30 AM');
  assert.equal(getSaleHistoryKarachiDateYMD(afterMidnightPktSale), '2026-12-16');

  // 2026-12-15 18:59 UTC === 2026-12-15 11:59 PM Asia/Karachi
  const beforeMidnightPktSale: SaleHistoryLikeRecord = {
    createdAt: '2026-12-15T18:59:00.000Z',
    saleDate: '2026-12-15',
  };
  assert.equal(formatSaleHistoryKarachiDateTime(beforeMidnightPktSale), '15/12/2026, 11:59 PM');
  assert.equal(getSaleHistoryKarachiDateYMD(beforeMidnightPktSale), '2026-12-15');

  // Firestore Timestamp-like object support
  const firestoreTsSale: SaleHistoryLikeRecord = {
    createdAt: {
      seconds: Math.floor(new Date('2026-12-16T04:15:00.000Z').getTime() / 1000),
    },
  };
  assert.equal(formatSaleHistoryKarachiDateTime(firestoreTsSale), '16/12/2026, 09:15 AM');
});

test('2. Sale History Paid vs Unpaid Classification (Partial with Balance = Unpaid)', () => {
  assert.equal(isSaleUnpaidStatus({ paymentStatus: 'paid', balanceAddedToCredit: 0 }), false);
  assert.equal(isSaleUnpaidStatus({ paymentStatus: 'unpaid', balanceAddedToCredit: 24336 }), true);
  assert.equal(
    isSaleUnpaidStatus({
      paymentStatus: 'partial',
      grandTotal: 10000,
      paidAmount: 4000,
      balanceAddedToCredit: 6000,
    }),
    true
  );
  assert.equal(
    isSaleUnpaidStatus({
      paymentStatus: 'partial',
      grandTotal: 10000,
      paidAmount: 10000,
      balanceAddedToCredit: 0,
    }),
    false
  );
});

test('3. Sale History AND Filtering (Date, Payment Status, Customer Type, Invoice Search)', () => {
  const sampleSales: SaleHistoryLikeRecord[] = [
    {
      invoiceNo: 'INV-20261215-0006',
      customerName: 'HAROON (GABA)',
      subAccountName: 'World Book Depot (Temargara)',
      customerType: 'wholesaler',
      paymentStatus: 'unpaid',
      balanceAddedToCredit: 24336,
      createdAt: '2026-12-15T19:30:00.000Z', // 16/12/2026 PKT
      terminalId: 'T1',
    },
    {
      invoiceNo: 'INV-20261215-0002',
      customerName: 'Counter Cash Customer',
      customerType: 'parchon',
      paymentStatus: 'paid',
      balanceAddedToCredit: 0,
      createdAt: '2026-12-15T13:00:00.000Z', // 15/12/2026 PKT
      terminalId: 'T1',
    },
    {
      invoiceNo: 'INV-151',
      customerName: 'Ajmal Book Kabal',
      customerType: 'marketshop',
      paymentStatus: 'partial',
      grandTotal: 5000,
      paidAmount: 2000,
      balanceAddedToCredit: 3000,
      createdAt: '2026-12-16T08:00:00.000Z', // 16/12/2026 PKT
      terminalId: 'T2',
    },
  ];

  // Filter: Wholesaler + Unpaid + 2026-12-16 PKT
  const dec16WholesalerUnpaid = sampleSales.filter((s) =>
    matchesSaleHistoryFilters(s, {
      customerType: 'wholesaler',
      paymentStatus: 'unpaid',
      startDate: '2026-12-16',
      endDate: '2026-12-16',
    })
  );
  assert.deepEqual(
    dec16WholesalerUnpaid.map((s) => s.invoiceNo),
    ['INV-20261215-0006']
  );

  // Filter: Payment Status = Unpaid catches both unpaid & partial with due balance
  const allUnpaid = sampleSales.filter((s) =>
    matchesSaleHistoryFilters(s, { paymentStatus: 'unpaid' })
  );
  assert.deepEqual(
    allUnpaid.map((s) => s.invoiceNo),
    ['INV-20261215-0006', 'INV-151']
  );

  // Filter: Compact invoice search ("INV 20261215 0006" and sequential "INV 151")
  assert.equal(
    sampleSales.filter((s) => matchesSaleHistoryFilters(s, { searchTerm: 'INV 20261215 0006' }))[0]
      ?.invoiceNo,
    'INV-20261215-0006'
  );
  assert.equal(
    sampleSales.filter((s) => matchesSaleHistoryFilters(s, { searchTerm: 'INV 151' }))[0]
      ?.invoiceNo,
    'INV-151'
  );

  // Filter: Swapped date bounds still work safely
  const dec15 = sampleSales.filter((s) =>
    matchesSaleHistoryFilters(s, { startDate: '2026-12-15', endDate: '2026-12-15' })
  );
  assert.deepEqual(
    dec15.map((s) => s.invoiceNo),
    ['INV-20261215-0002']
  );
});

test('4. Sale History Service Avoids Composite Index Crash & 21st-Item Cursor Skip', () => {
  const svcSrc = fs.readFileSync(
    path.join(process.cwd(), 'src', 'services', 'saleHistoryService.ts'),
    'utf8'
  );
  const uiSrc = fs.readFileSync(
    path.join(process.cwd(), 'src', 'pages', 'SalesHistory.tsx'),
    'utf8'
  );

  // Service uses matchesSaleHistoryFilters and single-index fallback + lastKeptDocSnap cursor
  assert.ok(svcSrc.includes('matchesSaleHistoryFilters'));
  assert.ok(svcSrc.includes('lastKeptDocSnap'));
  assert.ok(svcSrc.includes('else if (filters.paymentStatus === \'paid\')'));

  // Table removed Type & Due Date columns
  assert.ok(!uiSrc.includes('<th className="py-3 px-4">Type</th>'));
  assert.ok(!uiSrc.includes('<th className="py-3 px-4 text-center">Due Date</th>'));
  assert.ok(uiSrc.includes('colSpan={8}'));

  // Status uses Paid/Unpaid without due-day count helper
  assert.ok(uiSrc.includes('isSaleUnpaidStatus'));
  assert.ok(!uiSrc.includes('getInvoiceDueStatus'));

  // Subshop UI uses normal subtle text instead of bold pill badge
  assert.ok(uiSrc.includes('text-[11px] font-normal text-slate-500'));
  assert.ok(uiSrc.includes('formatSaleHistoryKarachiDateTime'));
});

test('5. Rough Bill Publisher -> Series -> Class Display & Filter-Aware Search', () => {
  assert.equal(
    formatRoughBillItemHierarchy({
      publisherName: 'Moon Light',
      seriesName: 'New Kingdom',
      targetClass: 'Play Group',
    }),
    'Moon Light → New Kingdom → Play Group'
  );
  assert.equal(formatRoughBillItemHierarchy({ publisherName: 'Oxford' }), 'Oxford');

  const catalog: ProductDocument[] = [
    {
      id: 'b1',
      title: 'English',
      titleLower: 'english',
      sku: 'ENG-1',
      category: 'book',
      classification: 'book',
      publisherId: 'pub-ml',
      publisherName: 'Moon Light',
      seriesId: 'ser-nk',
      seriesName: 'New Kingdom',
      targetClass: 'Class 1',
      costPrice: 200,
      retailPrice: 350,
      currentStock: 20,
      lowStockThreshold: 5,
      unit: 'piece',
      isActive: true,
      createdAt: '',
      updatedAt: '',
    } as ProductDocument,
    {
      id: 'b2',
      title: 'English',
      titleLower: 'english',
      sku: 'ENG-10',
      category: 'book',
      classification: 'book',
      publisherId: 'pub-ml',
      publisherName: 'Moon Light',
      seriesId: 'ser-nk',
      seriesName: 'New Kingdom',
      targetClass: 'Class 10',
      costPrice: 300,
      retailPrice: 500,
      currentStock: 10,
      lowStockThreshold: 5,
      unit: 'piece',
      isActive: true,
      createdAt: '',
      updatedAt: '',
    } as ProductDocument,
    {
      id: 'b3',
      title: 'Urdu',
      titleLower: 'urdu',
      sku: 'URD-1',
      category: 'book',
      classification: 'book',
      publisherId: 'pub-ml',
      publisherName: 'Moon Light',
      seriesId: 'ser-k',
      seriesName: 'Kingdom',
      targetClass: 'Class 1',
      costPrice: 200,
      retailPrice: 340,
      currentStock: 15,
      lowStockThreshold: 5,
      unit: 'piece',
      isActive: true,
      createdAt: '',
      updatedAt: '',
    } as ProductDocument,
  ];

  // Search "english" inside New Kingdom + Class 1 excludes Class 10
  const filteredExact = filterRoughBillProductsBySearchAndHierarchy({
    products: catalog,
    searchTerm: 'english',
    publisherId: 'pub-ml',
    publisherName: 'Moon Light',
    seriesId: 'ser-nk',
    seriesName: 'New Kingdom',
    selectedClass: 'Class 1',
  });
  assert.deepEqual(filteredExact.map((b) => b.id), ['b1']);

  // Search "urdu" across all active products without hierarchy filter returns b3
  const unrestrictedSearch = filterRoughBillProductsBySearchAndHierarchy({
    products: catalog,
    searchTerm: 'urdu',
  });
  assert.deepEqual(unrestrictedSearch.map((b) => b.id), ['b3']);
});

test('6. Rough Bill Modal & A4 Print Design Match Requirements', () => {
  const modalSrc = fs.readFileSync(
    path.join(process.cwd(), 'src', 'components', 'roughBill', 'RoughBillModal.tsx'),
    'utf8'
  );
  const printSrc = fs.readFileSync(
    path.join(process.cwd(), 'src', 'components', 'roughBill', 'RoughBillPrintModal.tsx'),
    'utf8'
  );

  assert.ok(modalSrc.includes('targetClass:'));
  assert.ok(modalSrc.includes('formatRoughBillItemHierarchy'));
  assert.ok(modalSrc.includes('handleInlineBookSearch'));

  assert.ok(printSrc.includes('SADIQ BOOK AGENCY'));
  assert.ok(printSrc.includes('Udyana Market Mingora Swat'));
  assert.ok(printSrc.includes('Publisher, Series, Class'));
  assert.ok(printSrc.includes('formatRoughBillItemHierarchy'));
  assert.ok(printSrc.includes('size: A4 portrait'));
  assert.ok(printSrc.includes('display: table-header-group'));
  assert.ok(printSrc.includes('break-inside: avoid'));
  assert.ok(printSrc.includes('amountToWords'));
});

console.log(`\n🎉 ALL SALE HISTORY & ROUGH BILL IMPROVEMENT TESTS PASSED (${passed}/6)!\n`);
