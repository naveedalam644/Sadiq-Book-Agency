import {
  collection,
  query,
  where,
  getDocs,
  limit,
  startAfter,
  type QueryDocumentSnapshot,
  type DocumentData,
} from 'firebase/firestore';
import { db } from '../config/firebase';
import type { PaymentDocument, ExpenseDocument, PurchaseDocument } from '../types/database';
import { getBusinessTodayYMD } from '../utils/formatters';

export interface DailyCashReconciliation {
  date: string; // YYYY-MM-DD
  openingFloat: number;

  // 1. Physical Cash Inflows
  directCashSalesAmount: number; // targetType: 'direct_sale', paymentMode: 'cash'
  customerCreditRecoveriesCashAmount: number; // targetType: 'customer_credit', paymentMode: 'cash'
  totalCashInflows: number; // directCashSalesAmount + customerCreditRecoveriesCashAmount

  // 2. Physical Cash Outflows
  cashSalesRefundsAmount: number; // targetType: 'sales_refund', paymentMode: 'cash'
  cashExpensesAmount: number; // paymentMode: 'cash' from expenses collection ONLY
  cashSupplierSettlementsAmount: number; // targetType: 'supplier_payable', paymentMode: 'cash'
  cashSupplierPurchasesAmount: number; // purchase paidAmount with paymentMethod === 'cash'
  totalCashOutflows: number; // cashSalesRefundsAmount + cashExpensesAmount + cashSupplierSettlementsAmount + cashSupplierPurchasesAmount

  // 3. Physical Cash Position
  netCashFromOperations: number; // totalCashInflows - totalCashOutflows
  expectedClosingDrawerCash: number; // openingFloat + netCashFromOperations

  // 4. Non-Cash Digital / Banking (Tracked separately, NOT in physical drawer)
  bankTransferDirectSalesAmount: number;
  bankTransferCustomerRecoveriesAmount: number;
  chequeCustomerRecoveriesAmount: number;
  bankExpensesAmount: number; // paymentMode: 'bank_transfer' from expenses collection
  bankSupplierSettlementsAmount: number;
  bankSupplierPurchasesAmount: number;
  totalNonCashInflows: number;

  // 5. Transaction Counts for Reconciliation
  directCashTransactionsCount: number;
  customerCashTransactionsCount: number;
  refundCashTransactionsCount: number;
  cashExpenseTransactionsCount: number;
  supplierCashTransactionsCount: number;
  nonCashTransactionsCount: number;

  // Breakdown items for cash drawer audit log
  cashOutflowRecords: {
    receiptNo: string;
    referenceId: string;
    amount: number;
    type?: 'refund' | 'expense' | 'supplier_settlement' | 'supplier_purchase';
    notes?: string;
  }[];
}

// In-Memory Closing Cache (TTL: 5 minutes)
const closingCache = new Map<string, { data: DailyCashReconciliation; timestamp: number }>();
const CLOSING_CACHE_TTL_MS = 5 * 60 * 1000;

export const invalidateClosingCache = (): void => {
  closingCache.clear();
};

/**
 * Computes the Daily Cash Reconciliation / Drawer Closing for a specific date.
 * Strict Accounting Invariants:
 * 1. Physical Cash Inflows include direct cash sales, partial cash payments, and cash Khata repayments.
 * 2. Physical Cash Outflows include cash sales refunds AND cash operating expenses (deducted exactly once).
 * 3. Credit sales (Udhaar) and ledger-only credit deductions are EXCLUDED from the physical cash drawer.
 * 4. Digital/Bank transfers and cheques are EXCLUDED from physical cash drawer and tracked separately.
 * 5. Bank-transfer expenses are EXCLUDED from physical drawer cash and tracked in banking position.
 */
export const calculateDailyCashClosing = async (
  closingDate: string,
  openingFloat = 0
): Promise<DailyCashReconciliation> => {
  const cleanDate = closingDate.split('T')[0];
  const roundedFloat = Math.round(openingFloat * 100) / 100;
  const cacheKey = `${cleanDate}_${roundedFloat}`;

  const cached = closingCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < CLOSING_CACHE_TTL_MS) {
    return cached.data;
  }

  const defaultResult: DailyCashReconciliation = {
    date: cleanDate,
    openingFloat: roundedFloat,
    directCashSalesAmount: 0,
    customerCreditRecoveriesCashAmount: 0,
    totalCashInflows: 0,
    cashSalesRefundsAmount: 0,
    cashExpensesAmount: 0,
    cashSupplierSettlementsAmount: 0,
    cashSupplierPurchasesAmount: 0,
    totalCashOutflows: 0,
    netCashFromOperations: 0,
    expectedClosingDrawerCash: roundedFloat,
    bankTransferDirectSalesAmount: 0,
    bankTransferCustomerRecoveriesAmount: 0,
    chequeCustomerRecoveriesAmount: 0,
    bankExpensesAmount: 0,
    bankSupplierSettlementsAmount: 0,
    bankSupplierPurchasesAmount: 0,
    totalNonCashInflows: 0,
    directCashTransactionsCount: 0,
    customerCashTransactionsCount: 0,
    refundCashTransactionsCount: 0,
    cashExpenseTransactionsCount: 0,
    supplierCashTransactionsCount: 0,
    nonCashTransactionsCount: 0,
    cashOutflowRecords: [],
  };

  if (!db) return defaultResult;

  const fetchByDate = async <T extends { id: string }>(
    colName: string,
    dateField: string
  ): Promise<T[]> => {
    const out: T[] = [];
    let lastDoc: QueryDocumentSnapshot<DocumentData> | null = null;
    let hasMore = true;

    while (hasMore) {
      const constraints: any[] = [where(dateField, '==', cleanDate), limit(500)];
      if (lastDoc) constraints.push(startAfter(lastDoc));
      const snap = await getDocs(query(collection(db!, colName), ...constraints));
      if (snap.empty) break;
      for (const d of snap.docs) {
        out.push({ ...(d.data() as T), id: d.id });
      }
      if (snap.docs.length < 500) {
        hasMore = false;
      } else {
        lastDoc = snap.docs[snap.docs.length - 1];
      }
    }
    return out;
  };

  const [paymentRecords, expenseRecords, purchaseRecords] = await Promise.all([
    fetchByDate<PaymentDocument>('payments', 'paymentDate'),
    fetchByDate<ExpenseDocument>('expenses', 'expenseDate'),
    fetchByDate<PurchaseDocument>('purchases', 'purchaseDate'),
  ]);

  const result = reconcileCashDrawerRecords(
    paymentRecords,
    expenseRecords,
    purchaseRecords,
    roundedFloat
  );
  result.date = cleanDate;

  closingCache.set(cacheKey, { data: result, timestamp: Date.now() });
  return result;
};

/**
 * Pure calculation helper for in-memory reconciliation (reproducible testing).
 * Supports 2-arg, 3-arg (payments, expenses, openingFloat), and 4-arg
 * (payments, expenses, purchases, openingFloat) invocations cleanly.
 */
export const reconcileCashDrawerRecords = (
  paymentRecords: PaymentDocument[],
  expensesOrFloat: ExpenseDocument[] | number = [],
  purchasesOrFloat: PurchaseDocument[] | number = [],
  openingFloat = 0
): DailyCashReconciliation => {
  let expenses: ExpenseDocument[] = [];
  let purchases: PurchaseDocument[] = [];
  let floatVal = openingFloat;

  if (typeof expensesOrFloat === 'number') {
    floatVal = expensesOrFloat;
    expenses = [];
    purchases = [];
  } else {
    if (Array.isArray(expensesOrFloat)) {
      expenses = expensesOrFloat;
    }
    if (typeof purchasesOrFloat === 'number') {
      floatVal = purchasesOrFloat;
      purchases = [];
    } else if (Array.isArray(purchasesOrFloat)) {
      purchases = purchasesOrFloat;
    }
  }

  const cleanFloat = Math.round(floatVal * 100) / 100;

  let directCash = 0;
  let customerCash = 0;
  let cashRefunds = 0;
  let cashExpenses = 0;
  let cashSupplierSettlements = 0;
  let cashSupplierPurchases = 0;

  let bankDirect = 0;
  let bankCustomer = 0;
  let chequeCustomer = 0;
  let bankExpenses = 0;
  let bankSupplierSettlements = 0;
  let bankSupplierPurchases = 0;

  let directCashCount = 0;
  let customerCashCount = 0;
  let refundCashCount = 0;
  let cashExpenseCount = 0;
  let supplierCashCount = 0;
  let nonCashCount = 0;

  const cashOutflowRecords: DailyCashReconciliation['cashOutflowRecords'] = [];

  // Process Payments (Direct sales, Khata recoveries, refunds, and supplier settlements)
  for (const pay of paymentRecords) {
    const amount = Number(pay.amount) || 0;
    if (amount <= 0) continue;

    if (pay.paymentMode === 'cash') {
      if (pay.targetType === 'direct_sale') {
        directCash += amount;
        directCashCount++;
      } else if (pay.targetType === 'customer_credit') {
        customerCash += amount;
        customerCashCount++;
      } else if (pay.targetType === 'sales_refund') {
        cashRefunds += amount;
        refundCashCount++;
        cashOutflowRecords.push({
          receiptNo: pay.receiptNo,
          referenceId: pay.referenceId,
          amount,
          type: 'refund',
          notes: pay.notes,
        });
      } else if (pay.targetType === 'supplier_payable') {
        cashSupplierSettlements += amount;
        supplierCashCount++;
        cashOutflowRecords.push({
          receiptNo: pay.receiptNo,
          referenceId: pay.referenceId,
          amount,
          type: 'supplier_settlement',
          notes: pay.partyName ? `Supplier Settlement: ${pay.partyName}` : pay.notes,
        });
      }
    } else if (pay.paymentMode === 'bank_transfer') {
      if (pay.targetType === 'direct_sale') {
        bankDirect += amount;
        nonCashCount++;
      } else if (pay.targetType === 'customer_credit') {
        bankCustomer += amount;
        nonCashCount++;
      } else if (pay.targetType === 'supplier_payable') {
        bankSupplierSettlements += amount;
        nonCashCount++;
      }
    } else if (pay.paymentMode === 'cheque') {
      if (pay.targetType === 'supplier_payable') {
        bankSupplierSettlements += amount;
      } else {
        chequeCustomer += amount;
      }
      nonCashCount++;
    }
  }

  // Process Operating Expenses (strictly segregated from supplier payments)
  for (const exp of expenses) {
    const amount = Number(exp.amount) || 0;
    if (amount <= 0) continue;

    if (exp.paymentMode === 'cash') {
      cashExpenses += amount;
      cashExpenseCount++;
      cashOutflowRecords.push({
        receiptNo: exp.referenceNo || `EXP-${exp.id.slice(0, 8)}`,
        referenceId: exp.id,
        amount,
        type: 'expense',
        notes: exp.title || exp.notes || 'Operating Cash Expense',
      });
    } else if (exp.paymentMode === 'bank_transfer') {
      bankExpenses += amount;
      nonCashCount++;
    }
  }

  // Process Purchases paid at intake (credit purchases with paidAmount === 0 never reduce cash)
  for (const pur of purchases) {
    const paid = Number(pur.paidAmount) || 0;
    if (paid <= 0) continue;

    if (pur.paymentMethod === 'cash') {
      cashSupplierPurchases += paid;
      supplierCashCount++;
      cashOutflowRecords.push({
        receiptNo: pur.purchaseInvoiceNo || pur.id,
        referenceId: pur.id,
        amount: paid,
        type: 'supplier_purchase',
        notes: `Purchase Intake Cash: ${pur.supplierName}`,
      });
    } else {
      bankSupplierPurchases += paid;
      nonCashCount++;
    }
  }

  directCash = Math.round(directCash * 100) / 100;
  customerCash = Math.round(customerCash * 100) / 100;
  cashRefunds = Math.round(cashRefunds * 100) / 100;
  cashExpenses = Math.round(cashExpenses * 100) / 100;
  cashSupplierSettlements = Math.round(cashSupplierSettlements * 100) / 100;
  cashSupplierPurchases = Math.round(cashSupplierPurchases * 100) / 100;
  bankExpenses = Math.round(bankExpenses * 100) / 100;
  bankSupplierSettlements = Math.round(bankSupplierSettlements * 100) / 100;
  bankSupplierPurchases = Math.round(bankSupplierPurchases * 100) / 100;

  const totalInflows = Math.round((directCash + customerCash) * 100) / 100;
  const totalOutflows =
    Math.round(
      (cashRefunds + cashExpenses + cashSupplierSettlements + cashSupplierPurchases) * 100
    ) / 100;
  const netOperations = Math.round((totalInflows - totalOutflows) * 100) / 100;
  const closingDrawer = Math.round((cleanFloat + netOperations) * 100) / 100;

  const totalNonCash = Math.round((bankDirect + bankCustomer + chequeCustomer) * 100) / 100;

  const refDate =
    paymentRecords[0]?.paymentDate ||
    expenses[0]?.expenseDate ||
    purchases[0]?.purchaseDate ||
    getBusinessTodayYMD();

  return {
    date: refDate,
    openingFloat: cleanFloat,
    directCashSalesAmount: directCash,
    customerCreditRecoveriesCashAmount: customerCash,
    totalCashInflows: totalInflows,
    cashSalesRefundsAmount: cashRefunds,
    cashExpensesAmount: cashExpenses,
    cashSupplierSettlementsAmount: cashSupplierSettlements,
    cashSupplierPurchasesAmount: cashSupplierPurchases,
    totalCashOutflows: totalOutflows,
    netCashFromOperations: netOperations,
    expectedClosingDrawerCash: closingDrawer,
    bankTransferDirectSalesAmount: Math.round(bankDirect * 100) / 100,
    bankTransferCustomerRecoveriesAmount: Math.round(bankCustomer * 100) / 100,
    chequeCustomerRecoveriesAmount: Math.round(chequeCustomer * 100) / 100,
    bankExpensesAmount: bankExpenses,
    bankSupplierSettlementsAmount: bankSupplierSettlements,
    bankSupplierPurchasesAmount: bankSupplierPurchases,
    totalNonCashInflows: totalNonCash,
    directCashTransactionsCount: directCashCount,
    customerCashTransactionsCount: customerCashCount,
    refundCashTransactionsCount: refundCashCount,
    cashExpenseTransactionsCount: cashExpenseCount,
    supplierCashTransactionsCount: supplierCashCount,
    nonCashTransactionsCount: nonCashCount,
    cashOutflowRecords,
  };
};
