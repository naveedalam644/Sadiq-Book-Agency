import type {
  ProductDocument,
  SaleItem,
  SaleItemBatchDepletion,
  CustomerType,
  CustomerDiscountDocument,
} from '../types/database';
import type { UpdateSaleInvoiceItemInput } from '../services/saleService';
import {
  matchesPublisherHierarchy,
  matchesSeriesHierarchy,
  matchesClassHierarchy,
  getClassSortRank,
} from './purchaseFormHelpers.ts';

export const EDIT_NO_CLASS_OPTION = '__no_class__';

const roundMoney = (val: number): number => {
  const num = Number(val) || 0;
  if (!isFinite(num) || isNaN(num)) return 0;
  const res = Math.round((num + Number.EPSILON * Math.max(1, Math.abs(num))) * 100) / 100;
  return res === 0 ? 0 : res;
};

const roundCost = (val: number): number => {
  const num = Number(val) || 0;
  if (!isFinite(num) || isNaN(num)) return 0;
  const res = Math.round((num + Number.EPSILON * Math.max(1, Math.abs(num))) * 1_000_000) / 1_000_000;
  return res === 0 ? 0 : res;
};

/**
 * Maps an existing SaleItem into an editable line item preserving historical metadata and cost snapshot.
 */
export type InvoicePaymentTreatment = 'add_to_khata' | 'paid';

export const resolveInitialPaymentTreatment = (
  sale?: { paymentMethod?: string; paymentStatus?: string; balanceAddedToCredit?: number } | null
): InvoicePaymentTreatment => {
  if (!sale) return 'paid';
  if (
    sale.paymentMethod === 'credit' ||
    (Number(sale.balanceAddedToCredit) || 0) > 0 ||
    sale.paymentStatus === 'unpaid' ||
    sale.paymentStatus === 'partial'
  ) {
    return 'add_to_khata';
  }
  return 'paid';
};

export const computePreviewPaymentAmounts = (
  selectedTreatment: InvoicePaymentTreatment,
  initialTreatment: InvoicePaymentTreatment,
  grandTotal: number,
  oldPaymentApplied: number
): { previewPaid: number; previewRemaining: number } => {
  if (selectedTreatment !== initialTreatment) {
    if (selectedTreatment === 'paid') {
      return { previewPaid: roundMoney(grandTotal), previewRemaining: 0 };
    }
    return { previewPaid: 0, previewRemaining: roundMoney(grandTotal) };
  }
  const paid = roundMoney(oldPaymentApplied);
  return {
    previewPaid: paid,
    previewRemaining: Math.max(0, roundMoney(grandTotal - paid)),
  };
};

export const mapSaleItemToEditable = (it: SaleItem): UpdateSaleInvoiceItemInput => {
  const unitP = Number(it.unitPrice) || 0;
  const q = Number(it.quantity) || 1;
  const pubD =
    (it as any).publisherDiscountPercent !== undefined
      ? Number((it as any).publisherDiscountPercent)
      : it.discountRate !== undefined
      ? Number(it.discountRate)
      : Number((it as any).discountPercent) || 0;
  const lineD =
    (it as any).lineDiscount !== undefined
      ? Number((it as any).lineDiscount)
      : it.discountAmount !== undefined
      ? roundMoney(Number(it.discountAmount) * q)
      : roundMoney(unitP * (pubD / 100) * q);
  const totalP =
    (it as any).totalPrice !== undefined
      ? Number((it as any).totalPrice)
      : it.lineTotal !== undefined
      ? Number(it.lineTotal)
      : Math.max(0, roundMoney(q * unitP - lineD));

  return {
    productId: it.productId,
    productName: it.productName,
    sku: it.sku,
    classification: it.classification,
    isDiscountEligible: it.isDiscountEligible,
    publisherName: it.publisherName,
    seriesName: it.seriesName,
    targetClass: it.targetClass,
    quantity: q,
    unitPrice: unitP,
    originalPrice: it.originalPrice ?? unitP,
    publisherDiscountPercent: pubD,
    lineDiscount: lineD,
    totalPrice: totalP,
  };
};

/**
 * Recomputes line discount and net line total when editing an item field.
 */
export const updateEditableInvoiceItem = (
  item: UpdateSaleInvoiceItemInput,
  field: 'quantity' | 'unitPrice' | 'publisherDiscountPercent' | 'lineDiscount',
  value: number
): UpdateSaleInvoiceItemInput => {
  const cur = { ...item };
  const numericVal = isNaN(value) ? 0 : value;

  if (field === 'quantity') {
    cur.quantity = Math.max(1, Math.floor(numericVal) || 1);
  } else if (field === 'unitPrice') {
    cur.unitPrice = Math.max(0, numericVal);
  } else if (field === 'publisherDiscountPercent') {
    cur.publisherDiscountPercent = Math.max(0, Math.min(100, numericVal));
  } else if (field === 'lineDiscount') {
    cur.lineDiscount = Math.max(0, numericVal);
  }

  const rate = cur.unitPrice || 0;
  const qty = cur.quantity || 1;
  const discPct = cur.publisherDiscountPercent || 0;

  if (field !== 'lineDiscount') {
    cur.lineDiscount = roundMoney(rate * (discPct / 100) * qty);
  } else {
    const maxLine = roundMoney(qty * rate);
    cur.lineDiscount = Math.min(maxLine, Math.max(0, cur.lineDiscount || 0));
    cur.publisherDiscountPercent =
      maxLine > 0 ? Math.max(0, Math.round(((cur.lineDiscount || 0) / maxLine) * 10000) / 100) : 0;
  }

  cur.totalPrice = Math.max(0, roundMoney(qty * rate - (cur.lineDiscount || 0)));
  return cur;
};

/**
 * Builds a new editable invoice item from a catalog product using POS pricing rules.
 */
export const buildEditableItemFromProduct = (
  prod: ProductDocument,
  customerType: CustomerType = 'parchon',
  customerDiscountPct = 0,
  customDiscounts: CustomerDiscountDocument[] = []
): UpdateSaleInvoiceItemInput => {
  const isBook = !prod.classification || prod.classification === 'book';
  const originalMrp = Number(prod.retailPrice || prod.originalPrice || prod.costPrice || 0);
  const wholesalePrice = Number(prod.wholesalePrice || prod.retailPrice || prod.costPrice || 0);

  let unitPrice = originalMrp;
  let discPct = 0;

  if (!isBook) {
    unitPrice = Number(prod.retailPrice || prod.lastSoldPrice || prod.costPrice || 0);
    discPct = 0;
  } else {
    const customDisc = customDiscounts.find((d) => d.productId === prod.id);
    if (customDisc) {
      if (customDisc.discountType === 'fixed_rate') {
        const base = customDisc.basePriceType === 'wholesale' ? wholesalePrice : originalMrp;
        const fixedRate = Math.max(0, Number(customDisc.discountValue) || 0);
        const savings = Math.max(0, base - fixedRate);
        unitPrice = base;
        discPct = base > 0 ? Math.round((savings / base) * 1000) / 10 : 0;
      } else {
        unitPrice = customDisc.basePriceType === 'wholesale' ? wholesalePrice : originalMrp;
        discPct = Math.max(0, Math.min(100, Number(customDisc.discountValue) || 0));
      }
    } else if (customerType === 'marketshop' && customerDiscountPct > 0) {
      discPct = Math.max(0, Math.min(100, customerDiscountPct));
    } else if (customerType === 'wholesaler' && wholesalePrice > 0 && wholesalePrice < originalMrp) {
      const savings = Math.max(0, originalMrp - wholesalePrice);
      discPct = originalMrp > 0 ? Math.round((savings / originalMrp) * 1000) / 10 : 0;
    }
  }

  const lineDiscount = roundMoney(unitPrice * (discPct / 100) * 1);
  const totalPrice = Math.max(0, roundMoney(unitPrice - lineDiscount));

  return {
    productId: prod.id,
    productName: prod.title,
    sku: prod.sku,
    classification: prod.classification || 'book',
    isDiscountEligible: isBook,
    publisherName: prod.publisherName?.trim() || 'Unknown',
    seriesName: prod.seriesName?.trim() || undefined,
    targetClass: (prod.targetClass || prod.className)?.trim() || undefined,
    quantity: 1,
    unitPrice,
    originalPrice: isBook ? unitPrice : prod.retailPrice || unitPrice,
    publisherDiscountPercent: discPct,
    lineDiscount,
    totalPrice,
  };
};

/**
 * Computes invoice-level subtotal, totalDiscount, and grandTotal from editable items.
 */
export const computeEditedInvoiceTotals = (
  items: UpdateSaleInvoiceItemInput[]
): { subtotal: number; totalDiscount: number; grandTotal: number } => {
  let sub = 0;
  let disc = 0;
  let grand = 0;

  for (const it of items) {
    const qty = Number(it.quantity) || 0;
    const unitP = Number(it.unitPrice) || 0;
    const lineDisc = Number(it.lineDiscount) || 0;
    const lineTotal = Number(it.totalPrice) || 0;
    sub += roundMoney(qty * unitP);
    disc += lineDisc;
    grand += lineTotal;
  }

  return {
    subtotal: roundMoney(sub),
    totalDiscount: roundMoney(disc),
    grandTotal: Math.max(0, roundMoney(grand)),
  };
};

/**
 * Updates batch depletion snapshots after decreasing an item's quantity (LIFO reversal)
 * or increasing an item's quantity (appending newly FIFO-depleted batches),
 * returning the updated depletion array and weighted unit cost snapshot.
 */
export const reconcileItemBatchDepletions = (params: {
  existingDepletions: SaleItemBatchDepletion[] | undefined;
  oldQty: number;
  newQty: number;
  addedDepletions?: SaleItemBatchDepletion[];
  fallbackUnitCost: number;
}): { batchesDepleted: SaleItemBatchDepletion[]; weightedUnitCost: number } => {
  const { existingDepletions, oldQty, newQty, addedDepletions = [], fallbackUnitCost } = params;
  if (newQty <= 0) {
    return { batchesDepleted: [], weightedUnitCost: 0 };
  }

  const baseList: SaleItemBatchDepletion[] = (existingDepletions || []).map((d) => ({
    batchId: d.batchId,
    quantity: Number(d.quantity) || 0,
    unitCost: Number(d.unitCost) || 0,
  }));

  if (newQty < oldQty) {
    let toRemove = oldQty - newQty;
    for (let i = baseList.length - 1; i >= 0 && toRemove > 0; i--) {
      const take = Math.min(toRemove, baseList[i].quantity);
      baseList[i].quantity -= take;
      toRemove -= take;
    }
    const remaining = baseList.filter((d) => d.quantity > 0);
    if (remaining.length === 0) {
      return { batchesDepleted: [], weightedUnitCost: roundCost(fallbackUnitCost) };
    }
    const totalQty = remaining.reduce((s, d) => s + d.quantity, 0);
    const totalCost = remaining.reduce((s, d) => s + d.quantity * d.unitCost, 0);
    return {
      batchesDepleted: remaining,
      weightedUnitCost: totalQty > 0 ? roundCost(totalCost / totalQty) : roundCost(fallbackUnitCost),
    };
  }

  // Quantity increased or unchanged: merge any newly depleted batches
  const merged = [...baseList];
  for (const add of addedDepletions) {
    if (add.quantity <= 0) continue;
    const match = merged.find((m) => m.batchId === add.batchId && m.unitCost === add.unitCost);
    if (match) {
      match.quantity += add.quantity;
    } else {
      merged.push({ batchId: add.batchId, quantity: add.quantity, unitCost: add.unitCost });
    }
  }

  if (merged.length === 0) {
    return { batchesDepleted: [], weightedUnitCost: roundCost(fallbackUnitCost) };
  }
  const totalQty = merged.reduce((s, d) => s + d.quantity, 0);
  const totalCost = merged.reduce((s, d) => s + d.quantity * d.unitCost, 0);
  return {
    batchesDepleted: merged,
    weightedUnitCost: totalQty > 0 ? roundCost(totalCost / totalQty) : roundCost(fallbackUnitCost),
  };
};

/**
 * Hydrates missing or 'Unknown' publisherName, seriesName, and targetClass
 * metadata on editable invoice items from canonical product documents without
 * mutating prices, discounts, quantities, or totals.
 */
export const hydrateEditableItemsHierarchy = (
  items: readonly UpdateSaleInvoiceItemInput[],
  productsById: ReadonlyMap<string, ProductDocument>
): UpdateSaleInvoiceItemInput[] => {
  return items.map((it) => {
    const prod = productsById.get(it.productId);
    if (!prod) return it;

    const currentPub = (it.publisherName || '').trim();
    const resolvedPub =
      currentPub && currentPub.toLowerCase() !== 'unknown'
        ? currentPub
        : prod.publisherName?.trim() || currentPub || undefined;

    const currentSeries = (it.seriesName || '').trim();
    const resolvedSeries = currentSeries || prod.seriesName?.trim() || undefined;

    const currentClass = (it.targetClass || '').trim();
    const resolvedClass =
      currentClass || (prod.targetClass || prod.className || '').trim() || undefined;

    if (
      resolvedPub === it.publisherName &&
      resolvedSeries === it.seriesName &&
      resolvedClass === it.targetClass
    ) {
      return it;
    }

    return {
      ...it,
      ...(resolvedPub ? { publisherName: resolvedPub } : {}),
      ...(resolvedSeries ? { seriesName: resolvedSeries } : {}),
      ...(resolvedClass ? { targetClass: resolvedClass } : {}),
    };
  });
};

/**
 * Formats compact non-bold Publisher • Series • Class hierarchy line for an item.
 */
export const formatEditableItemHierarchy = (item: {
  publisherName?: string;
  seriesName?: string;
  targetClass?: string;
  className?: string;
}): string => {
  const pub = (item.publisherName || '').trim();
  const cleanPub = pub && pub.toLowerCase() !== 'unknown' ? pub : '';
  const series = (item.seriesName || '').trim();
  const cls = (item.targetClass || item.className || '').trim();
  const parts = [cleanPub, series, cls].filter(Boolean);
  return parts.length > 0 ? parts.join(' • ') : '';
};

export interface EditModalClassOption {
  value: string;
  label: string;
  count: number;
  rank: number;
}

/**
 * Extracts distinct sorted Class options from products matching the selected Publisher + Series.
 */
export const getEditModalClassOptions = (
  seriesProducts: readonly ProductDocument[]
): EditModalClassOption[] => {
  const map = new Map<string, EditModalClassOption>();

  for (const prod of seriesProducts) {
    const raw = (prod.targetClass || prod.className || '').trim();
    if (!raw) {
      const ex = map.get(EDIT_NO_CLASS_OPTION);
      if (ex) ex.count += 1;
      else {
        map.set(EDIT_NO_CLASS_OPTION, {
          value: EDIT_NO_CLASS_OPTION,
          label: 'General / No Class',
          count: 1,
          rank: 9999,
        });
      }
      continue;
    }
    const rank = getClassSortRank(raw);
    const key = rank !== 999 ? `rank_${rank}` : `raw_${raw.toLowerCase().replace(/\s+/g, ' ')}`;
    const ex = map.get(key);
    if (ex) ex.count += 1;
    else {
      map.set(key, {
        value: raw,
        label: raw,
        count: 1,
        rank,
      });
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
  });
};

/**
 * Filters products strictly using canonical Publisher -> Series -> Class matching
 * plus optional search term, preventing partial substring bleed (e.g. Class 1 vs Class 10
 * or Kingdom vs New Kingdom).
 */
export const filterEditModalHierarchyProducts = (params: {
  products: readonly ProductDocument[];
  publisherId?: string;
  publisherName?: string;
  seriesId?: string;
  seriesName?: string;
  requireSeriesSelection?: boolean;
  selectedClass?: string;
  searchTerm?: string;
}): ProductDocument[] => {
  const {
    products,
    publisherId,
    publisherName,
    seriesId,
    seriesName,
    requireSeriesSelection = false,
    selectedClass,
    searchTerm,
  } = params;

  const q = (searchTerm || '').trim().toLowerCase();

  const filtered = products.filter((p) => {
    if (publisherId && !matchesPublisherHierarchy(p, publisherId, publisherName)) {
      return false;
    }
    if (requireSeriesSelection && !seriesId && !q) {
      return false;
    }
    if (seriesId && !matchesSeriesHierarchy(p, seriesId, seriesName)) {
      return false;
    }
    if (selectedClass) {
      const rawClass = (p.targetClass || p.className || '').trim();
      if (selectedClass === EDIT_NO_CLASS_OPTION) {
        if (rawClass.length > 0) return false;
      } else if (!matchesClassHierarchy(p, selectedClass)) {
        return false;
      }
    }
    if (q) {
      const hay = [
        p.title || '',
        p.sku || '',
        p.barcode || '',
        p.publisherName || '',
        p.seriesName || '',
        p.targetClass || p.className || '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return [...filtered].sort((a, b) =>
    (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' })
  );
};

/**
 * Adds a missing product or replaces a wrong product row cleanly while ensuring
 * a given productId never appears on two separate rows (preserving exact FIFO batches).
 */
export const mergeOrReplaceEditableItem = (params: {
  items: readonly UpdateSaleInvoiceItemInput[];
  candidateItem: UpdateSaleInvoiceItemInput;
  replacingRowIndex: number | null;
}): UpdateSaleInvoiceItemInput[] => {
  const { items, candidateItem, replacingRowIndex } = params;

  if (
    replacingRowIndex !== null &&
    replacingRowIndex >= 0 &&
    replacingRowIndex < items.length
  ) {
    const targetQty = items[replacingRowIndex].quantity || 1;
    const withQty = updateEditableInvoiceItem(candidateItem, 'quantity', targetQty);
    const existingOtherIdx = items.findIndex(
      (it, idx) => idx !== replacingRowIndex && it.productId === candidateItem.productId
    );

    if (existingOtherIdx >= 0) {
      return items
        .map((it, idx) =>
          idx === existingOtherIdx
            ? updateEditableInvoiceItem(it, 'quantity', (it.quantity || 0) + targetQty)
            : it
        )
        .filter((_, idx) => idx !== replacingRowIndex);
    }

    return items.map((it, idx) => (idx === replacingRowIndex ? withQty : it));
  }

  const existingIdx = items.findIndex((it) => it.productId === candidateItem.productId);
  if (existingIdx >= 0) {
    return items.map((it, idx) =>
      idx === existingIdx
        ? updateEditableInvoiceItem(it, 'quantity', (it.quantity || 0) + (candidateItem.quantity || 1))
        : it
    );
  }

  return [...items, candidateItem];
};
