import assert from 'node:assert/strict';
import fs from 'node:fs';
import { validateAndComputeSupplierPayment } from '../src/services/supplierService.ts';
import { reconcileSupplierAccountTotals } from '../src/utils/purchaseFormHelpers.ts';
import { reconcileCashDrawerRecords } from '../src/services/dailyCashClosingService.ts';
import type {
  SupplierDocument,
  PurchaseDocument,
  PaymentDocument,
} from '../src/types/database.ts';

console.log('=== VENDOR & SUPPLIER PAYMENT OPTION & TABLE COLUMNS VERIFICATION ===\n');

// 1. Payment validation & exact calculation (PKR 100,000 - PKR 30,000 = PKR 70,000)
const validPartial = validateAndComputeSupplierPayment(100000, 30000);
assert.equal(validPartial.isValid, true);
assert.equal(validPartial.paymentAmount, 30000);
assert.equal(validPartial.remainingBalance, 70000);

const validFull = validateAndComputeSupplierPayment(70000, 70000);
assert.equal(validFull.isValid, true);
assert.equal(validFull.remainingBalance, 0);

// 2. Safety Guards: reject zero, negative, zero-balance supplier, and overpayment
assert.equal(validateAndComputeSupplierPayment(100000, 0).isValid, false);
assert.equal(validateAndComputeSupplierPayment(100000, -5000).isValid, false);
assert.equal(validateAndComputeSupplierPayment(0, 1000).isValid, false);
assert.equal(validateAndComputeSupplierPayment(100000, 100001).isValid, false);
console.log('[PASS] 1 & 2: Payment validation, exact PKR 100k -> 70k math, and overpayment/negative guards verified.');

// 3. Supplier account ledger reconciliation with old + new payments (without modifying purchases)
const supplier: SupplierDocument = {
  id: 'sup_test_1',
  companyName: 'Test Publisher',
  contactPerson: 'Owner',
  phone: '0300-1234567',
  address: 'Lahore',
  currentBalance: 45000, // 100,000 purchase - (30,000 old payment + 25,000 new payment)
  isActive: true,
  createdAt: '2026-12-01T00:00:00.000Z',
};
const creditBill: PurchaseDocument = {
  id: 'pur_1',
  purchaseInvoiceNo: 'PUR-1001',
  supplierId: supplier.id,
  supplierName: supplier.companyName,
  purchaseDate: '2026-12-10',
  createdAt: '2026-12-10T10:00:00.000Z',
  subtotal: 100000,
  discountAmount: 0,
  grandTotal: 100000,
  paidAmount: 0,
  remainingBalance: 100000,
  paymentMethod: 'credit',
  receivedByUserId: 'admin',
  items: [],
};
const oldPayment: PaymentDocument = {
  id: 'pay_old',
  receiptNo: 'SUP-PAY-2026-0001',
  targetType: 'supplier_payable',
  referenceId: supplier.id,
  partyName: supplier.companyName,
  amount: 30000,
  paymentMode: 'cash',
  paymentDate: '2026-12-15',
  receivedByUserId: 'admin',
  notes: 'First installment',
  createdAt: '2026-12-15T10:00:00.000Z',
};
const newPayment: PaymentDocument = {
  id: 'pay_new',
  receiptNo: 'SUP-PAY-2026-0002',
  targetType: 'supplier_payable',
  referenceId: supplier.id,
  partyName: supplier.companyName,
  amount: 25000,
  paymentMode: 'bank_transfer',
  paymentDate: '2026-12-24',
  receivedByUserId: 'admin',
  notes: 'Second installment via Bank',
  createdAt: '2026-12-24T12:00:00.000Z',
};

const recon = reconcileSupplierAccountTotals(supplier, [creditBill], [oldPayment, newPayment]);
assert.equal(recon.billCount, 1, 'No fake purchase record created');
assert.equal(recon.settlementPaymentsCount, 2, 'Both old and new payments tracked in history');
assert.equal(recon.settlementPaymentsTotal, 55000);
assert.equal(recon.expectedPayableBalance, 45000);
assert.equal(recon.isReconciled, true);

// 4. Daily Cash Closing impact: Cash settlement reduces drawer; Bank Transfer stays out of cash drawer;
// Operating expenses remain untouched.
const closingCashAndBank = reconcileCashDrawerRecords(
  [oldPayment, newPayment],
  [],
  [],
  50000
);
assert.equal(closingCashAndBank.cashExpensesAmount, 0, 'Supplier payments must NOT count as expenses');
assert.equal(closingCashAndBank.cashSupplierSettlementsAmount, 30000);
assert.equal(closingCashAndBank.bankSupplierSettlementsAmount, 25000);
assert.equal(closingCashAndBank.expectedClosingDrawerCash, 20000, '50k float - 30k cash settlement = 20k drawer');
console.log('[PASS] 3 & 4: Payment history reconciliation & Cash Closing method isolation verified.');

// 5. Inspect UI & Service source guarantees
const suppliersPageSrc = fs.readFileSync('src/pages/Suppliers.tsx', 'utf8');
const columnsStart = suppliersPageSrc.indexOf('const columns: Column<SupplierDocument>[]');
const columnsEnd = suppliersPageSrc.indexOf('\n  return (', columnsStart);
const columnsBlock = suppliersPageSrc.slice(columnsStart, columnsEnd);

assert.ok(columnsBlock.includes("header: 'Supplier / Publishing House'"));
assert.ok(columnsBlock.includes("header: 'Contact Numbers'"));
assert.ok(columnsBlock.includes("header: 'Payable Balance'"));
assert.ok(columnsBlock.includes("header: 'Actions'"));
assert.ok(columnsBlock.includes('Make Payment'));
assert.ok(!columnsBlock.includes("header: 'Warehouse Location'"), 'Warehouse Location column must be hidden');
assert.ok(!columnsBlock.includes("header: 'Status'"), 'Status column must be hidden');
assert.ok(suppliersPageSrc.includes('<SupplierPaymentModal'));

const detailSrc = fs.readFileSync('src/components/suppliers/SupplierDetailModal.tsx', 'utf8');
assert.ok(detailSrc.includes('getSupplierPayments('));
assert.ok(detailSrc.includes('Payment & Settlement History'));

const paymentModalSrc = fs.readFileSync(
  'src/components/reports/payables/SupplierPaymentModal.tsx',
  'utf8'
);
assert.ok(paymentModalSrc.includes('isConfirming'));
assert.ok(paymentModalSrc.includes('Confirm & Save Payment'));
assert.ok(paymentModalSrc.includes('paymentSessionId'));

const supplierSvcSrc = fs.readFileSync('src/services/supplierService.ts', 'utf8');
assert.ok(supplierSvcSrc.includes('wasDuplicateReplay'));
assert.ok(supplierSvcSrc.includes('invalidateClosingCache'));
console.log('[PASS] 5: Make Payment UI, Confirmation step, Idempotency guard, Payment History & hidden columns verified.');

console.log('\nALL VENDOR & SUPPLIER PAYMENT AND TABLE TESTS PASSED.');
