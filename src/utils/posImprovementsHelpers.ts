import type {
  CustomerDocument,
  CustomerSubAccount,
  CustomerType,
} from '../types/database';
import type { CheckoutSession } from '../services/saleService';

export const MAX_HELD_BILLS = 5;

/**
 * Case-insensitive A–Z comparator matching shopName first, then customer name.
 */
export const sortCustomersAlphabetically = <
  T extends Pick<CustomerDocument, 'shopName' | 'name'>
>(
  customers: readonly T[]
): T[] => {
  return [...customers].sort((a, b) => {
    const labelA = (a.shopName || a.name || '').trim();
    const labelB = (b.shopName || b.name || '').trim();
    return labelA.localeCompare(labelB, undefined, { sensitivity: 'base' });
  });
};

/**
 * Case-insensitive A–Z comparator for Wholesaler sub-shops / sub-accounts.
 */
export const sortSubAccountsAlphabetically = <
  T extends Pick<CustomerSubAccount, 'name' | 'city'>
>(
  subAccounts: readonly T[]
): T[] => {
  return [...subAccounts].sort((a, b) => {
    const nameA = (a.name || '').trim();
    const nameB = (b.name || '').trim();
    const cmp = nameA.localeCompare(nameB, undefined, { sensitivity: 'base' });
    if (cmp !== 0) return cmp;
    return (a.city || '').trim().localeCompare((b.city || '').trim(), undefined, { sensitivity: 'base' });
  });
};

export interface HeldBillItemSnapshot {
  productId: string;
  productName: string;
  sku: string;
  classification: any;
  isDiscountEligible: boolean;
  publisherName: string;
  seriesName?: string;
  targetClass?: string;
  availableStock: number;
  costPrice: number;
  quantity: number;
  unitPrice: number;
  discountRate: number;
  discountAmount: number;
  effectivePrice: number;
  lineTotal: number;
  isManualDiscount?: boolean;
  appliedRuleType: any;
}

export interface HeldBillSnapshot {
  id: string;
  label: string;
  parkedAt: string;
  session: CheckoutSession;
  customerType: CustomerType;
  customer: CustomerDocument | null;
  selectedSubAccount?: CustomerSubAccount | null;
  items: HeldBillItemSnapshot[];
  notes?: string;
  showDiscountPercent?: boolean;
  paymentMethod?: 'cash' | 'bank_transfer' | 'credit';
  cashTendered?: string;
  isManualCashTendered?: boolean;
  customDueDate?: string;
  globalDiscountMode?: 'percent' | 'fixed';
  globalDiscountValue?: string;
  totalAmount: number;
  itemCount: number;
}

export interface ActiveBillDraft<TItem extends HeldBillItemSnapshot = HeldBillItemSnapshot> {
  session: CheckoutSession;
  customerType: CustomerType;
  customer: CustomerDocument | null;
  selectedSubAccount: CustomerSubAccount | null;
  items: TItem[];
  notes: string;
  showDiscountPercent: boolean;
  paymentMethod: 'cash' | 'bank_transfer' | 'credit';
  cashTendered: string;
  isManualCashTendered: boolean;
  customDueDate: string;
  globalDiscountMode: 'percent' | 'fixed';
  globalDiscountValue: string;
}

const cloneItems = <T extends HeldBillItemSnapshot>(items: readonly T[]): T[] =>
  items.map((item) => ({ ...item }));

export const getNextHoldBillNumber = (heldBills: readonly Pick<HeldBillSnapshot, 'label'>[]): number => {
  const used = new Set<number>();
  for (const b of heldBills) {
    const match = (b.label || '').match(/Hold #(\d+)/i);
    if (match) {
      const n = parseInt(match[1], 10);
      if (n >= 1 && n <= MAX_HELD_BILLS) used.add(n);
    }
  }
  for (let i = 1; i <= MAX_HELD_BILLS; i++) {
    if (!used.has(i)) return i;
  }
  return heldBills.length + 1;
};

export const parkBillInHeldList = <TItem extends HeldBillItemSnapshot>(
  heldBills: readonly HeldBillSnapshot[],
  activeBill: ActiveBillDraft<TItem>,
  customLabel?: string
): {
  success: boolean;
  parkedId?: string;
  updatedHeldBills?: HeldBillSnapshot[];
  error?: string;
} => {
  if (!activeBill.items || activeBill.items.length === 0) {
    return { success: false, error: 'Cart is empty. Add items before holding bill.' };
  }

  if (heldBills.length >= MAX_HELD_BILLS) {
    return {
      success: false,
      error: `Maximum ${MAX_HELD_BILLS} bills can be held at a time (${heldBills.length}/${MAX_HELD_BILLS}). Please resume or discard a held bill first.`,
    };
  }

  const parkedId = `PARK_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const billNum = getNextHoldBillNumber(heldBills);
  const custLabel = activeBill.customer
    ? activeBill.customer.shopName || activeBill.customer.name
    : 'Counter Cash';
  const totalPcs = activeBill.items.reduce((sum, i) => sum + i.quantity, 0);
  const totalAmount =
    Math.round(activeBill.items.reduce((s, i) => s + i.lineTotal, 0) * 100) / 100;

  const newHeld: HeldBillSnapshot = {
    id: parkedId,
    label: customLabel || `Hold #${billNum} (${custLabel} • ${totalPcs} pcs)`,
    parkedAt: new Date().toISOString(),
    session: { ...activeBill.session },
    customerType: activeBill.customerType,
    customer: activeBill.customer ? { ...activeBill.customer } : null,
    selectedSubAccount: activeBill.selectedSubAccount
      ? { ...activeBill.selectedSubAccount }
      : null,
    items: cloneItems(activeBill.items),
    notes: activeBill.notes || '',
    showDiscountPercent: activeBill.showDiscountPercent,
    paymentMethod: activeBill.paymentMethod,
    cashTendered: activeBill.cashTendered,
    isManualCashTendered: activeBill.isManualCashTendered,
    customDueDate: activeBill.customDueDate,
    globalDiscountMode: activeBill.globalDiscountMode,
    globalDiscountValue: activeBill.globalDiscountValue,
    totalAmount,
    itemCount: totalPcs,
  };

  return {
    success: true,
    parkedId,
    updatedHeldBills: [...heldBills, newHeld],
  };
};

export const restoreBillFromHeldList = <TItem extends HeldBillItemSnapshot>(
  heldBills: readonly HeldBillSnapshot[],
  parkedId: string,
  activeBill: ActiveBillDraft<TItem>
): {
  success: boolean;
  restored?: ActiveBillDraft<HeldBillItemSnapshot>;
  updatedHeldBills?: HeldBillSnapshot[];
  error?: string;
} => {
  const index = heldBills.findIndex((b) => b.id === parkedId);
  if (index < 0) {
    return { success: false, error: 'Held bill not found.' };
  }

  const target = heldBills[index];
  const remaining = heldBills.filter((b) => b.id !== parkedId);

  // If the current active bill also has items, keep it in held bills cleanly (capacity stays <= MAX_HELD_BILLS)
  if (activeBill.items && activeBill.items.length > 0) {
    const activeParkedId = `PARK_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const billNum = getNextHoldBillNumber(remaining);
    const custLabel = activeBill.customer
      ? activeBill.customer.shopName || activeBill.customer.name
      : 'Counter Cash';
    const totalPcs = activeBill.items.reduce((sum, i) => sum + i.quantity, 0);
    const totalAmount =
      Math.round(activeBill.items.reduce((s, i) => s + i.lineTotal, 0) * 100) / 100;

    const swappedHeld: HeldBillSnapshot = {
      id: activeParkedId,
      label: `Hold #${billNum} (${custLabel} • ${totalPcs} pcs)`,
      parkedAt: new Date().toISOString(),
      session: { ...activeBill.session },
      customerType: activeBill.customerType,
      customer: activeBill.customer ? { ...activeBill.customer } : null,
      selectedSubAccount: activeBill.selectedSubAccount
        ? { ...activeBill.selectedSubAccount }
        : null,
      items: cloneItems(activeBill.items),
      notes: activeBill.notes || '',
      showDiscountPercent: activeBill.showDiscountPercent,
      paymentMethod: activeBill.paymentMethod,
      cashTendered: activeBill.cashTendered,
      isManualCashTendered: activeBill.isManualCashTendered,
      customDueDate: activeBill.customDueDate,
      globalDiscountMode: activeBill.globalDiscountMode,
      globalDiscountValue: activeBill.globalDiscountValue,
      totalAmount,
      itemCount: totalPcs,
    };
    remaining.unshift(swappedHeld);
  }

  const restoredType = target.customerType || 'parchon';
  const defaultShowDisc =
    typeof target.showDiscountPercent === 'boolean'
      ? target.showDiscountPercent
      : restoredType === 'wholesaler' || restoredType === 'marketshop' || Boolean(target.selectedSubAccount);

  return {
    success: true,
    updatedHeldBills: remaining,
    restored: {
      session: { ...target.session },
      customerType: restoredType,
      customer: target.customer ? { ...target.customer } : null,
      selectedSubAccount: target.selectedSubAccount ? { ...target.selectedSubAccount } : null,
      items: cloneItems(target.items),
      notes: target.notes || '',
      showDiscountPercent: defaultShowDisc,
      paymentMethod: target.paymentMethod || 'cash',
      cashTendered: target.cashTendered ?? '',
      isManualCashTendered: Boolean(target.isManualCashTendered),
      customDueDate: target.customDueDate || '',
      globalDiscountMode: target.globalDiscountMode || 'percent',
      globalDiscountValue: target.globalDiscountValue || '',
    },
  };
};

export const discardBillFromHeldList = (
  heldBills: readonly HeldBillSnapshot[],
  parkedId: string
): HeldBillSnapshot[] => heldBills.filter((b) => b.id !== parkedId);

/**
 * Formats compact product metadata values without field labels (for POS & Inventory UI consistency).
 */
export const buildCompactBookMetadataValues = (product: {
  publisherName?: string;
  seriesName?: string;
  targetClass?: string;
  className?: string;
  publisherDiscountPercent?: number;
  retailPrice?: number;
  originalPrice?: number;
  costPrice?: number;
  currentStock?: number;
  unit?: string;
}): {
  publisher: string;
  series: string;
  classLabel: string;
  discountLabel: string;
  stockLabel: string;
} => {
  const mrpVal = Number(product.retailPrice || product.originalPrice) || 0;
  const pubDiscRaw =
    typeof product.publisherDiscountPercent === 'number'
      ? product.publisherDiscountPercent
      : mrpVal > 0 && typeof product.costPrice === 'number' && product.costPrice >= 0
      ? Math.max(0, Math.round(((mrpVal - product.costPrice) / mrpVal) * 10000) / 100)
      : 0;

  return {
    publisher: product.publisherName || 'Unknown',
    series: product.seriesName || '—',
    classLabel: product.targetClass || product.className || '—',
    discountLabel: `${Number(pubDiscRaw.toFixed(2))}%`,
    stockLabel: `${product.currentStock || 0} ${product.unit || 'piece'}`,
  };
};
