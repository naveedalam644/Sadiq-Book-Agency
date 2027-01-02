import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { ProductDocument, SaleDocument } from '../src/types/database';
import {
  formatSaleItemDiscountPercent,
  getSaleItemDiscountPercent,
  shouldShowItemDiscountPercentage,
} from '../src/utils/invoiceDiscountDisplay.ts';
import { generateInvoicePdfRaw } from '../src/utils/invoicePdfGenerator.ts';
import { restoreBillFromHeldList, type ActiveBillDraft, type HeldBillSnapshot } from '../src/utils/posImprovementsHelpers.ts';
import { STANDARD_CLASSES } from '../src/services/syllabusService.ts';
import {
  extractClassNumber,
  getClassSortRank,
  getRelevantClassesForInventoryScope,
  matchesClassHierarchy,
  matchesProductSearch,
  resolveCanonicalClassKey,
  sortProductsByClassSequence,
} from '../src/utils/purchaseFormHelpers.ts';
import {
  filterEditModalHierarchyProducts,
  getEditModalClassOptions,
} from '../src/utils/invoiceEditHelpers.ts';
import { getAvailableClassesForRoughBillSeries } from '../src/utils/roughBillBookHelpers.ts';

console.log('Running Market Shop Invoice Discount & Class 11-12 Verification...');

const baseSaleTemplate: Omit<
  SaleDocument,
  'id' | 'invoiceNo' | 'customerType' | 'customerName' | 'items' | 'subtotal' | 'totalDiscount' | 'grandTotal'
> = {
  checkoutSessionId: 'CS-270102-T1-MK01',
  productIds: ['p11', 'p12', 'p_reg'],
  cashTendered: 0,
  changeReturned: 0,
  paymentApplied: 0,
  balanceAddedToCredit: 0,
  paymentStatus: 'unpaid',
  paymentMethod: 'credit',
  operatorUserId: 'admin',
  operatorName: 'Admin',
  saleDate: '2027-01-02',
  createdAt: '2027-01-02T09:00:00.000Z',
};

// =========================================================================
// PART A: MARKET SHOP INVOICE DISCOUNT DISPLAY
// =========================================================================

// 1. Market Shop invoice with mixed product discounts (15%, 10%, 0%) & historical/legacy flags
{
  const marketshopSale: SaleDocument = {
    ...baseSaleTemplate,
    id: 'INV-301',
    invoiceNo: 'INV-301',
    customerType: 'marketshop',
    customerId: 'cust_ms_1',
    customerName: 'Khyber Market Book Shop',
    showDiscountOnInvoice: true,
    items: [
      {
        productId: 'p11',
        productName: 'Physics Class 11',
        sku: 'BK-PHY-11',
        classification: 'book',
        isDiscountEligible: true,
        publisherName: 'Moon Light',
        seriesName: 'Inter Science',
        targetClass: 'Class 11',
        quantity: 10,
        costPrice: 350,
        unitPrice: 600,
        discountRate: 15,
        discountPercent: 15,
        discountAmount: 90,
        effectivePrice: 510,
        lineTotal: 5100,
      },
      {
        productId: 'p12',
        productName: 'Chemistry Class 12',
        sku: 'BK-CHM-12',
        classification: 'book',
        isDiscountEligible: true,
        publisherName: 'Moon Light',
        seriesName: 'Inter Science',
        targetClass: 'Class 12',
        quantity: 5,
        costPrice: 380,
        unitPrice: 700,
        discountRate: 10,
        discountPercent: 10,
        discountAmount: 70,
        effectivePrice: 630,
        lineTotal: 3150,
      },
      {
        productId: 'p_reg',
        productName: 'Practical Register',
        sku: 'RG-01',
        classification: 'stationery',
        isDiscountEligible: false,
        quantity: 2,
        costPrice: 80,
        unitPrice: 120,
        discountRate: 0,
        discountPercent: 0,
        discountAmount: 0,
        effectivePrice: 120,
        lineTotal: 240,
      },
    ],
    subtotal: 9740,
    totalDiscount: 1250,
    grandTotal: 8490,
    balanceAddedToCredit: 8490,
  };

  assert.equal(shouldShowItemDiscountPercentage(marketshopSale), true);
  assert.equal(formatSaleItemDiscountPercent(marketshopSale.items[0]), '15%');
  assert.equal(formatSaleItemDiscountPercent(marketshopSale.items[1]), '10%');
  assert.equal(formatSaleItemDiscountPercent(marketshopSale.items[2]), '0%');

  const pdf = generateInvoicePdfRaw(marketshopSale);
  assert.match(pdf, /\(Disc%\)/);
  assert.match(pdf, /\(Physics Class 11\)[\s\S]*?\(15%\)/);
  assert.match(pdf, /\(Chemistry Class 12\)[\s\S]*?\(10%\)/);
  assert.match(pdf, /\(Practical Register\)[\s\S]*?\(0%\)/);
  assert.match(pdf, /\(Discount:\)[\s\S]*?\(PKR 1,250\)/);

  // Historical Market Shop invoice created without flag or with old false default but WITH real discount data
  const legacyMarketshopUndefined = { ...marketshopSale, showDiscountOnInvoice: undefined };
  const legacyMarketshopOldFalse = { ...marketshopSale, showDiscountOnInvoice: false };
  assert.equal(shouldShowItemDiscountPercentage(legacyMarketshopUndefined), true);
  assert.equal(shouldShowItemDiscountPercentage(legacyMarketshopOldFalse), true);

  // Market Shop invoice with NO discount data at all must not display fake discounts
  const noDiscountMarketshop: SaleDocument = {
    ...baseSaleTemplate,
    id: 'INV-302',
    invoiceNo: 'INV-302',
    customerType: 'marketshop',
    customerName: 'No Discount Marketshop',
    items: [
      {
        productId: 'p1',
        productName: 'Notebook',
        sku: 'NB-1',
        quantity: 2,
        costPrice: 50,
        unitPrice: 100,
        discountRate: 0,
        discountAmount: 0,
        effectivePrice: 100,
        lineTotal: 200,
      },
    ],
    subtotal: 200,
    totalDiscount: 0,
    grandTotal: 200,
  };
  assert.equal(shouldShowItemDiscountPercentage(noDiscountMarketshop), false);

  // Parchoon and Wholesaler behaviors preserved strictly
  assert.equal(shouldShowItemDiscountPercentage({ ...marketshopSale, customerType: 'parchon', showDiscountOnInvoice: undefined }), false);
  assert.equal(shouldShowItemDiscountPercentage({ ...marketshopSale, customerType: 'wholesaler', showDiscountOnInvoice: undefined }), true);
  assert.equal(shouldShowItemDiscountPercentage({ ...marketshopSale, customerType: 'wholesaler', showDiscountOnInvoice: false }), false);

  // Item fallback when discountRate was saved as 0 despite unitPrice > effectivePrice
  assert.equal(
    getSaleItemDiscountPercent({
      unitPrice: 500,
      discountRate: 0,
      effectivePrice: 425,
      quantity: 1,
      lineTotal: 425,
    }),
    15
  );

  // Held bill restore defaults Market Shop showDiscountPercent = true cleanly
  const heldBill: HeldBillSnapshot = {
    id: 'PARK_1',
    label: 'Hold #1',
    parkedAt: '2027-01-02T09:00:00.000Z',
    session: { checkoutSessionId: 'CS-1', terminalId: 'T1', sessionCreatedAt: '2027-01-02T09:00:00.000Z' },
    customerType: 'marketshop',
    customer: null,
    selectedSubAccount: null,
    items: [],
    notes: '',
    paymentMethod: 'credit',
    cashTendered: '',
    isManualCashTendered: false,
    customDueDate: '',
    globalDiscountMode: 'percent',
    globalDiscountValue: '',
    totalAmount: 0,
    itemCount: 0,
  };
  const emptyDraft: ActiveBillDraft<any> = {
    session: heldBill.session,
    customerType: 'parchon',
    customer: null,
    selectedSubAccount: null,
    items: [],
    notes: '',
    showDiscountPercent: false,
    paymentMethod: 'cash',
    cashTendered: '',
    isManualCashTendered: false,
    customDueDate: '',
    globalDiscountMode: 'percent',
    globalDiscountValue: '',
  };
  const restored = restoreBillFromHeldList([heldBill], 'PARK_1', emptyDraft);
  assert.equal(restored.success, true);
  assert.equal(restored.restored?.showDiscountPercent, true);

  console.log('PASS [A] Market Shop per-item discount display, PDF, historical guard & Parchoon/Wholesaler isolation');
}

// =========================================================================
// PART B: CLASS 11 & CLASS 12 SUPPORT
// =========================================================================
{
  assert.ok(STANDARD_CLASSES.includes('Class 11'), 'STANDARD_CLASSES must include Class 11');
  assert.ok(STANDARD_CLASSES.includes('Class 12'), 'STANDARD_CLASSES must include Class 12');
  assert.equal(STANDARD_CLASSES[STANDARD_CLASSES.length - 2], 'Class 11');
  assert.equal(STANDARD_CLASSES[STANDARD_CLASSES.length - 1], 'Class 12');
  assert.equal(STANDARD_CLASSES[0], 'Play Group');
  assert.equal(STANDARD_CLASSES.length, 15);

  assert.equal(extractClassNumber('Class 11'), 11);
  assert.equal(extractClassNumber('Class 12'), 12);
  assert.equal(resolveCanonicalClassKey('Class 11'), 'class_11');
  assert.equal(resolveCanonicalClassKey('Class 12'), 'class_12');
  assert.notEqual(resolveCanonicalClassKey('Class 1'), resolveCanonicalClassKey('Class 11'));
  assert.notEqual(resolveCanonicalClassKey('Class 2'), resolveCanonicalClassKey('Class 12'));

  assert.equal(getClassSortRank({ targetClass: 'Class 10' }), 100);
  assert.equal(getClassSortRank({ targetClass: 'Class 11' }), 110);
  assert.equal(getClassSortRank({ targetClass: 'Class 12' }), 120);
  assert.equal(getClassSortRank('Physics Book Eleven'), 110);
  assert.equal(getClassSortRank('Chemistry Book Twelve'), 120);

  const makeProd = (id: string, title: string, cls: string): ProductDocument => ({
    id,
    sku: `SKU-${id}`,
    title,
    classification: 'book',
    categoryId: 'cat_inter',
    publisherId: 'pub_ml',
    publisherName: 'Moon Light',
    seriesId: 'ser_inter',
    seriesName: 'College Series',
    targetClass: cls,
    className: cls,
    costPrice: 300,
    retailPrice: 500,
    currentStock: 20,
    lowStockThreshold: 5,
    unit: 'piece',
    isActive: true,
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  });

  const catalog: ProductDocument[] = [
    makeProd('p12', 'Maths Part 2', 'Class 12'),
    makeProd('p1', 'Urdu One', 'Class 1'),
    makeProd('p11', 'Physics Part 1', 'Class 11'),
    makeProd('p2', 'English Two', 'Class 2'),
    makeProd('p10', 'Biology Matric', 'Class 10'),
    makeProd('pg', 'Playgroup Alphabet', 'Play Group'),
  ];

  // Exact class matching without cross-class bleed
  assert.deepEqual(
    catalog.filter((p) => matchesClassHierarchy(p, 'Class 11')).map((p) => p.id),
    ['p11']
  );
  assert.deepEqual(
    catalog.filter((p) => matchesClassHierarchy(p, 'Class 12')).map((p) => p.id),
    ['p12']
  );
  assert.deepEqual(
    catalog.filter((p) => matchesClassHierarchy(p, 'Class 1')).map((p) => p.id),
    ['p1']
  );
  assert.deepEqual(
    catalog.filter((p) => matchesClassHierarchy(p, 'Class 2')).map((p) => p.id),
    ['p2']
  );

  // Academic sequence sorting puts PG -> Class 1 -> Class 2 -> Class 10 -> Class 11 -> Class 12
  assert.deepEqual(
    sortProductsByClassSequence(catalog).map((p) => p.targetClass),
    ['Play Group', 'Class 1', 'Class 2', 'Class 10', 'Class 11', 'Class 12']
  );

  // Inventory, Purchase Intake, Rough Bill, & Edit Modal class extraction include 11 & 12 in order
  const invClasses = getRelevantClassesForInventoryScope({
    publisherProducts: catalog,
    seriesId: 'ser_inter',
    seriesName: 'College Series',
    standardClasses: STANDARD_CLASSES,
  });
  assert.deepEqual(invClasses, ['Play Group', 'Class 1', 'Class 2', 'Class 10', 'Class 11', 'Class 12']);

  const editClasses = getEditModalClassOptions(catalog).map((o) => o.value);
  assert.deepEqual(editClasses, ['Play Group', 'Class 1', 'Class 2', 'Class 10', 'Class 11', 'Class 12']);

  const roughClasses = getAvailableClassesForRoughBillSeries(catalog).map((o) => o.value);
  assert.deepEqual(roughClasses, ['Play Group', 'Class 1', 'Class 2', 'Class 10', 'Class 11', 'Class 12']);

  // Hierarchy search & Edit Modal hierarchy filter match Class 11 and Class 12 accurately
  assert.deepEqual(
    catalog
      .filter((p) =>
        matchesProductSearch(p, '', 'all', 'book', 'all', 'pub_ml', 'ser_inter', 'Class 11', 'Moon Light', 'College Series')
      )
      .map((p) => p.id),
    ['p11']
  );
  assert.deepEqual(
    filterEditModalHierarchyProducts({
      products: catalog,
      publisherId: 'pub_ml',
      publisherName: 'Moon Light',
      seriesId: 'ser_inter',
      seriesName: 'College Series',
      selectedClass: 'Class 12',
    }).map((p) => p.id),
    ['p12']
  );

  console.log('PASS [B] Class 11 & 12 dropdown options, sorting, strict isolation, Inventory/POS/Purchase/Edit/RoughBill filters');
}

// Part C: Source integration checks
{
  const useCartSrc = fs.readFileSync(path.resolve('src/hooks/usePOSCart.ts'), 'utf8');
  const billModalSrc = fs.readFileSync(path.resolve('src/components/customers/CustomerBillModal.tsx'), 'utf8');
  const custDetailSrc = fs.readFileSync(path.resolve('src/components/customers/CustomerDetailModal.tsx'), 'utf8');

  assert.ok(
    useCartSrc.includes("resolvedType === 'wholesaler' || resolvedType === 'marketshop'"),
    'usePOSCart must enable showDiscountPercent by default for marketshop'
  );
  assert.ok(
    billModalSrc.includes("customer.type === 'wholesaler' || customer.type === 'marketshop'"),
    'CustomerBillModal must set showDiscountOnInvoice for marketshop'
  );
  assert.ok(
    custDetailSrc.includes('shouldShowItemDiscountPercentage(inv.sale)'),
    'CustomerDetailModal invoice history must display discount summary when applicable'
  );
  console.log('PASS [C] Source wiring verified across usePOSCart, CustomerBillModal & CustomerDetailModal');
}

console.log('ALL MARKET SHOP DISCOUNT & CLASS 11-12 CHECKS PASSED!');
