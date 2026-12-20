import assert from 'node:assert/strict';
import {
  BUSINESS_TIMEZONE,
  getBusinessTodayYMD,
  getInvoiceBusinessDate,
  formatDate,
  formatDateTime12,
  formatInvoiceDisplayDateTime,
} from '../src/utils/formatters.ts';

// ==============================================================================
// SADIQ BOOK AGENCY — CRITICAL DATE, TIMEZONE & KHATA LEDGER VERIFICATION SUITE
// ==============================================================================

function roundMoney(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

function calculateInvoiceDueDate(
  saleDateStr: string,
  creditDays?: number | null
): string | undefined {
  if (typeof creditDays !== 'number' || creditDays <= 0 || isNaN(creditDays)) {
    return undefined;
  }
  const cleanDate = saleDateStr.split('T')[0];
  const parts = cleanDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) {
    return undefined;
  }
  const [year, month, day] = parts;
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCDate(d.getUTCDate() + creditDays);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dt = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${dt}`;
}

type InvoiceDueStatus = 'paid' | 'pending' | 'due_soon' | 'overdue' | 'no_due_date';

interface InvoiceDueStatusResult {
  status: InvoiceDueStatus;
  daysOverdue: number;
  daysUntilDue: number;
  label: string;
  badgeColor: string;
}

function getInvoiceDueStatus(
  params: {
    saleDate: string;
    dueDate?: string;
    grandTotal: number;
    remainingBalance: number;
  },
  asOfDate?: string
): InvoiceDueStatusResult {
  const remaining = roundMoney(params.remainingBalance);
  if (remaining <= 0) {
    return {
      status: 'paid',
      daysOverdue: 0,
      daysUntilDue: 0,
      label: 'Paid',
      badgeColor: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    };
  }
  if (!params.dueDate) {
    return {
      status: 'no_due_date',
      daysOverdue: 0,
      daysUntilDue: 0,
      label: 'No Due Date',
      badgeColor: 'bg-slate-100 text-slate-700 border-slate-200',
    };
  }
  const baseDate = asOfDate ? asOfDate.split('T')[0] : getBusinessTodayYMD();
  const [tY, tM, tD] = baseDate.split('-').map(Number);
  const [dY, dM, dD] = params.dueDate.split('T')[0].split('-').map(Number);
  const todayUtc = Date.UTC(tY, tM - 1, tD);
  const dueUtc = Date.UTC(dY, dM - 1, dD);
  const diffMs = todayUtc - dueUtc;
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays > 0) {
    return {
      status: 'overdue',
      daysOverdue: diffDays,
      daysUntilDue: 0,
      label: `Overdue (${diffDays}d)`,
      badgeColor: 'bg-red-100 text-red-800 border-red-200',
    };
  } else if (diffDays === 0) {
    return {
      status: 'due_soon',
      daysOverdue: 0,
      daysUntilDue: 0,
      label: 'Due Today',
      badgeColor: 'bg-amber-100 text-amber-800 border-amber-200',
    };
  } else if (diffDays >= -7) {
    const daysUntil = Math.abs(diffDays);
    return {
      status: 'due_soon',
      daysOverdue: 0,
      daysUntilDue: daysUntil,
      label: `Due in ${daysUntil}d`,
      badgeColor: 'bg-amber-100 text-amber-800 border-amber-200',
    };
  } else {
    const daysUntil = Math.abs(diffDays);
    return {
      status: 'pending',
      daysOverdue: 0,
      daysUntilDue: daysUntil,
      label: `Due in ${daysUntil}d`,
      badgeColor: 'bg-blue-50 text-blue-700 border-blue-200',
    };
  }
}

interface TestMockSale {
  id: string;
  invoiceNo: string;
  customerId: string;
  customerName: string;
  subAccountId?: string;
  subAccountName?: string;
  saleDate: string;
  grandTotal: number;
  balanceAddedToCredit: number;
  paymentMethod: string;
  paymentStatus?: string;
  paymentApplied?: number;
  dueDate?: string;
  returnStatus?: string;
  totalReturnedAmount?: number;
  createdAt?: string;
}

interface TestMockLedgerEntry {
  id: string;
  customerId: string;
  entryType: 'debit' | 'credit';
  amount: number;
  referenceInvoiceNo?: string;
  description: string;
  date: string;
}

function allocateCustomerInvoicesFifoTest(
  sales: TestMockSale[],
  ledgerEntries: TestMockLedgerEntry[] = [],
  customerBalance: number,
  asOfDate?: string
) {
  const creditSales = sales.filter(
    (s) => s.balanceAddedToCredit > 0 || s.paymentMethod === 'credit'
  );

  creditSales.sort((a, b) => {
    const dateA = getInvoiceBusinessDate(a);
    const dateB = getInvoiceBusinessDate(b);
    const dateComp = dateA.localeCompare(dateB);
    if (dateComp !== 0) return dateComp;
    return a.invoiceNo.localeCompare(b.invoiceNo);
  });

  const returnCreditsMap = new Map<string, number>();
  const specificInvoicePaymentMap = new Map<string, number>();
  let generalPaymentsPool = 0;

  for (const entry of (ledgerEntries || [])) {
    const amount = Number(entry.amount) || 0;
    if (amount <= 0) continue;

    if (entry.entryType === 'credit') {
      if (entry.referenceInvoiceNo) {
        const isReturn = entry.description && entry.description.toLowerCase().includes('return');
        if (isReturn) {
          const cur = returnCreditsMap.get(entry.referenceInvoiceNo) || 0;
          returnCreditsMap.set(entry.referenceInvoiceNo, roundMoney(cur + amount));
        } else {
          const cur = specificInvoicePaymentMap.get(entry.referenceInvoiceNo) || 0;
          specificInvoicePaymentMap.set(entry.referenceInvoiceNo, roundMoney(cur + amount));
        }
      } else {
        generalPaymentsPool = roundMoney(generalPaymentsPool + amount);
      }
    }
  }

  if ((!ledgerEntries || ledgerEntries.length === 0) && customerBalance !== undefined && customerBalance >= 0) {
    const totalDebtBooked = creditSales.reduce((sum, s) => {
      const debt = s.balanceAddedToCredit > 0 ? s.balanceAddedToCredit : s.grandTotal;
      return roundMoney(sum + debt);
    }, 0);
    const activeDebt = Math.max(0, roundMoney(customerBalance));
    generalPaymentsPool = Math.max(0, roundMoney(totalDebtBooked - activeDebt));
  }

  const items: any[] = [];

  for (const sale of creditSales) {
    const effectiveSaleDate = getInvoiceBusinessDate(sale);
    const isFullReturn = sale.returnStatus === 'full' || (sale as any).isFullReturn === true;
    const originalCredit = sale.balanceAddedToCredit > 0
      ? sale.balanceAddedToCredit
      : Math.max(0, roundMoney(sale.grandTotal - (sale.paymentApplied || 0)));

    if (isFullReturn) {
      items.push({
        sale,
        originalCredit,
        allocatedPayments: originalCredit,
        remainingBalance: 0,
        dueStatus: 'paid',
        daysOverdue: 0,
        daysUntilDue: 0,
        statusLabel: 'Full Return',
        badgeColor: 'bg-rose-100 text-rose-800 border-rose-200',
      });
      continue;
    }

    const returnCredit = returnCreditsMap.get(sale.invoiceNo) || (sale.totalReturnedAmount || 0);
    const specificPayment = specificInvoicePaymentMap.get(sale.invoiceNo) || 0;

    let netRemainingDebt = Math.max(0, roundMoney(originalCredit - returnCredit - specificPayment));
    let allocatedTotal = roundMoney(specificPayment + returnCredit);

    if (netRemainingDebt > 0 && generalPaymentsPool > 0) {
      const allocFromPool = Math.min(netRemainingDebt, generalPaymentsPool);
      allocatedTotal = roundMoney(allocatedTotal + allocFromPool);
      netRemainingDebt = roundMoney(netRemainingDebt - allocFromPool);
      generalPaymentsPool = roundMoney(generalPaymentsPool - allocFromPool);
    }

    const dueInfo = getInvoiceDueStatus(
      {
        saleDate: effectiveSaleDate,
        dueDate: sale.dueDate,
        grandTotal: sale.grandTotal,
        remainingBalance: netRemainingDebt,
      },
      asOfDate
    );

    items.push({
      sale,
      originalCredit,
      allocatedPayments: allocatedTotal,
      remainingBalance: netRemainingDebt,
      dueStatus: dueInfo.status,
      daysOverdue: dueInfo.daysOverdue,
      daysUntilDue: dueInfo.daysUntilDue,
      statusLabel: dueInfo.label,
      badgeColor: dueInfo.badgeColor,
    });
  }

  return items;
}

let testsPassed = 0;
let testsFailed = 0;

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  [PASS] ${name}`);
    testsPassed++;
  } catch (err: any) {
    console.error(`  [FAIL] ${name}: ${err.message}`);
    testsFailed++;
  }
}

console.log('\n====================================================================');
console.log(' SADIQ BOOK AGENCY — DATE, TIMEZONE & KHATA RECONCILIATION AUDIT');
console.log('====================================================================\n');

// ---------------------------------------------------------------------------------
// 1. TIMEZONE & DATE INTEGRITY
// ---------------------------------------------------------------------------------
console.log('--- 1. Asia/Karachi Timezone & Business Date Handling ---');

runTest('1.1 Business timezone is explicitly pinned to Asia/Karachi', () => {
  assert.equal(BUSINESS_TIMEZONE, 'Asia/Karachi');
});

runTest('1.2 getBusinessTodayYMD calculates correct date across UTC midnight boundaries', () => {
  const utcLate = new Date('2026-11-26T19:30:00Z');
  assert.equal(getBusinessTodayYMD(utcLate), '2026-11-27');

  const utcNoon = new Date('2026-11-26T12:00:00Z');
  assert.equal(getBusinessTodayYMD(utcNoon), '2026-11-26');

  const utcEarly = new Date('2026-11-26T01:00:00Z');
  assert.equal(getBusinessTodayYMD(utcEarly), '2026-11-26');
});

runTest('1.3 getInvoiceBusinessDate extracts true date from invoice number (INV-YYYYMMDD-XXXX)', () => {
  const liveProblemDoc = {
    invoiceNo: 'INV-20261126-0003',
    saleDate: '2026-11-27',
    createdAt: '2026-11-27T01:28:53.137Z',
  };
  const extractedDate = getInvoiceBusinessDate(liveProblemDoc);
  assert.equal(extractedDate, '2026-11-26', 'Must extract 2026-11-26 from invoiceNo prefix');

  const normalDoc = {
    invoiceNo: 'INV-20261125-0006',
    saleDate: '2026-11-25',
  };
  assert.equal(getInvoiceBusinessDate(normalDoc), '2026-11-25');
});

runTest('1.4 formatDate formats date-only string without timezone day shift (DD/MM/YYYY)', () => {
  assert.equal(formatDate('2026-11-26'), '26/11/2026');
  assert.equal(formatDate('2026-11-27'), '27/11/2026');
  assert.equal(formatDate('2026-01-01'), '01/01/2026');
  assert.equal(formatDate(''), '—');
});

runTest('1.5 formatInvoiceDisplayDateTime correctly displays true date and Pakistan local time', () => {
  const display = formatInvoiceDisplayDateTime(
    '2026-11-27',
    '2026-11-27T01:28:53.137Z',
    'INV-20261126-0003'
  );
  assert.ok(display.startsWith('26 Nov 2026'), `Expected '26 Nov 2026', got '${display}'`);
  assert.ok(display.includes('06:28 AM'), `Expected '06:28 AM', got '${display}'`);
});

runTest('1.6 calculateInvoiceDueDate uses correct business date arithmetic', () => {
  const due = calculateInvoiceDueDate('2026-11-26', 30);
  assert.equal(due, '2026-12-26');
});

// ---------------------------------------------------------------------------------
// 2. KHATA LEDGER & INVOICE RECONCILIATION (ISSUE 2 DEEP TEST)
// ---------------------------------------------------------------------------------
console.log('\n--- 2. Khata Ledger & Invoice Allocation Reconciliation ---');

runTest('2.1 Real HAROON GABA Case: JASIM BOOK invoice INV-20261126-0003 with zero ledger payments', () => {
  const sales: TestMockSale[] = [
    {
      id: 'sale_inv_2',
      invoiceNo: 'INV-20261126-0002',
      customerId: 'y6BH6HosKYCRNp6uslgW',
      customerName: 'HAROON GABA',
      subAccountId: 'sub_bushra',
      subAccountName: 'MAKTABA AL-BUSHRA',
      saleDate: '2026-11-26',
      grandTotal: 41165.00,
      balanceAddedToCredit: 41165.00,
      paymentMethod: 'credit',
      paymentStatus: 'unpaid',
      paymentApplied: 0,
      createdAt: '2026-11-26T12:00:00Z',
    },
    {
      id: 'sale_inv_3',
      invoiceNo: 'INV-20261126-0003',
      customerId: 'y6BH6HosKYCRNp6uslgW',
      customerName: 'HAROON GABA',
      subAccountId: 'sub_jasim',
      subAccountName: 'JASIM BOOK',
      saleDate: '2026-11-26',
      grandTotal: 29025.90,
      balanceAddedToCredit: 29025.90,
      paymentMethod: 'credit',
      paymentStatus: 'unpaid',
      paymentApplied: 0,
      createdAt: '2026-11-26T12:30:00Z',
    },
    {
      id: 'sale_inv_4',
      invoiceNo: 'INV-20261126-0004',
      customerId: 'y6BH6HosKYCRNp6uslgW',
      customerName: 'HAROON GABA',
      subAccountId: 'sub_usmania',
      subAccountName: 'Maktaba Usmania',
      saleDate: '2026-11-26',
      grandTotal: 113435.00,
      balanceAddedToCredit: 113435.00,
      paymentMethod: 'credit',
      paymentStatus: 'unpaid',
      paymentApplied: 0,
      createdAt: '2026-11-26T13:00:00Z',
    },
  ];

  // In the real system, customer ledger entries are queried:
  // Since JASIM BOOK has not made a payment, ledger has no credit for it
  const ledgerEntries: TestMockLedgerEntry[] = [
    {
      id: 'led_sale_2',
      customerId: 'y6BH6HosKYCRNp6uslgW',
      entryType: 'debit',
      amount: 41165,
      referenceInvoiceNo: 'INV-20261126-0002',
      description: 'Sale Invoice #INV-20261126-0002',
      date: '2026-11-26',
    },
    {
      id: 'led_sale_3',
      customerId: 'y6BH6HosKYCRNp6uslgW',
      entryType: 'debit',
      amount: 29025.90,
      referenceInvoiceNo: 'INV-20261126-0003',
      description: 'Sale Invoice #INV-20261126-0003',
      date: '2026-11-26',
    },
    {
      id: 'led_sale_4',
      customerId: 'y6BH6HosKYCRNp6uslgW',
      entryType: 'debit',
      amount: 113435,
      referenceInvoiceNo: 'INV-20261126-0004',
      description: 'Sale Invoice #INV-20261126-0004',
      date: '2026-11-26',
    },
  ];

  const allocated = allocateCustomerInvoicesFifoTest(sales, ledgerEntries, 120358.40, '2026-11-26');

  // Verify INV-20261126-0003 (JASIM BOOK):
  const jasim = allocated.find((i) => i.sale.invoiceNo === 'INV-20261126-0003');
  assert.ok(jasim, 'INV-20261126-0003 must be present');
  assert.equal(jasim.sale.grandTotal, 29025.90);
  assert.equal(jasim.allocatedPayments, 0, 'Paid amount MUST be 0.00');
  assert.equal(jasim.remainingBalance, 29025.90, 'Remaining debt MUST be 29,025.90');
});

runTest('2.2 Real Customer Payment in Ledger allocates FIFO accurately to oldest invoices', () => {
  const sales: TestMockSale[] = [
    {
      id: 'inv_1',
      invoiceNo: 'INV-20261126-0001',
      customerId: 'CUST-A',
      customerName: 'Customer A',
      saleDate: '2026-11-26',
      grandTotal: 10000,
      balanceAddedToCredit: 10000,
      paymentMethod: 'credit',
      createdAt: '2026-11-26T10:00:00Z',
    },
    {
      id: 'inv_2',
      invoiceNo: 'INV-20261126-0002',
      customerId: 'CUST-A',
      customerName: 'Customer A',
      saleDate: '2026-11-26',
      grandTotal: 15000,
      balanceAddedToCredit: 15000,
      paymentMethod: 'credit',
      createdAt: '2026-11-26T11:00:00Z',
    },
  ];

  const ledgerEntries: TestMockLedgerEntry[] = [
    {
      id: 'led_pay_1',
      customerId: 'CUST-A',
      entryType: 'credit',
      amount: 12000,
      date: '2026-11-26',
      description: 'Cash payment received from customer on account',
    },
  ];

  const allocated = allocateCustomerInvoicesFifoTest(sales, ledgerEntries, 13000, '2026-11-26');

  assert.equal(allocated[0].allocatedPayments, 10000);
  assert.equal(allocated[0].remainingBalance, 0);
  assert.equal(allocated[0].dueStatus, 'paid');

  assert.equal(allocated[1].allocatedPayments, 2000);
  assert.equal(allocated[1].remainingBalance, 13000);
});

runTest('2.3 Full Return invoices are marked 0 remaining debt and Full Return label', () => {
  const sales: TestMockSale[] = [
    {
      id: 'ret_sale_1',
      invoiceNo: 'INV-20261125-0006',
      customerId: 'CUST-RET',
      customerName: 'Returned Customer',
      saleDate: '2026-11-25',
      grandTotal: 41165,
      balanceAddedToCredit: 41165,
      paymentMethod: 'credit',
      returnStatus: 'full',
      createdAt: '2026-11-25T10:00:00Z',
    },
  ];

  const allocated = allocateCustomerInvoicesFifoTest(sales, [], 0, '2026-11-26');
  assert.equal(allocated[0].remainingBalance, 0);
  assert.equal(allocated[0].allocatedPayments, 41165);
  assert.equal(allocated[0].statusLabel, 'Full Return');
});

runTest('2.4 Specific Invoice Payment in Ledger targets exact invoice', () => {
  const sales: TestMockSale[] = [
    {
      id: 'inv_10',
      invoiceNo: 'INV-20261126-0010',
      customerId: 'CUST-B',
      customerName: 'Customer B',
      saleDate: '2026-11-26',
      grandTotal: 5000,
      balanceAddedToCredit: 5000,
      paymentMethod: 'credit',
      createdAt: '2026-11-26T10:00:00Z',
    },
    {
      id: 'inv_11',
      invoiceNo: 'INV-20261126-0011',
      customerId: 'CUST-B',
      customerName: 'Customer B',
      saleDate: '2026-11-26',
      grandTotal: 7000,
      balanceAddedToCredit: 7000,
      paymentMethod: 'credit',
      createdAt: '2026-11-26T11:00:00Z',
    },
  ];

  const ledgerEntries: TestMockLedgerEntry[] = [
    {
      id: 'led_pay_specific',
      customerId: 'CUST-B',
      entryType: 'credit',
      amount: 4000,
      referenceInvoiceNo: 'INV-20261126-0011',
      date: '2026-11-26',
      description: 'Payment for INV-20261126-0011',
    },
  ];

  const allocated = allocateCustomerInvoicesFifoTest(sales, ledgerEntries, 8000, '2026-11-26');

  assert.equal(allocated[0].allocatedPayments, 0);
  assert.equal(allocated[0].remainingBalance, 5000);

  assert.equal(allocated[1].allocatedPayments, 4000);
  assert.equal(allocated[1].remainingBalance, 3000);
});

console.log('\n====================================================================');
console.log(` RESULTS: ${testsPassed} passed, ${testsFailed} failed`);
console.log('====================================================================\n');

if (testsFailed > 0) {
  process.exit(1);
}
