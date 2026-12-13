import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  shouldShowItemDiscountPercentage,
  getSaleItemDiscountPercent,
  formatSaleItemDiscountPercent,
} from '../src/utils/invoiceDiscountDisplay.ts';
import { generateInvoicePdfRaw } from '../src/utils/invoicePdfGenerator.ts';
import type { SaleDocument } from '../src/types/database.ts';

console.log('====================================================================');
console.log(' PER-PRODUCT DISCOUNT % DISPLAY VERIFICATION (WHOLESALER / SUBSHOP)');
console.log('====================================================================\n');

const baseSaleTemplate: Omit<
  SaleDocument,
  'id' | 'invoiceNo' | 'customerType' | 'customerName' | 'items' | 'subtotal' | 'totalDiscount' | 'grandTotal'
> = {
  checkoutSessionId: 'CS-TEST-PER-ITEM',
  productIds: ['p1', 'p2', 'p3'],
  cashTendered: 0,
  changeReturned: 0,
  paymentApplied: 0,
  balanceAddedToCredit: 0,
  paymentStatus: 'unpaid',
  paymentMethod: 'credit',
  operatorUserId: 'admin',
  operatorName: 'Admin',
  saleDate: '2026-12-13',
  createdAt: '2026-12-13T10:00:00.000Z',
};

// 1. Wholesaler Invoice with Mixed Discount % across 3 products (20%, 25%, 10%)
const mixedWholesalerSale: SaleDocument = {
  ...baseSaleTemplate,
  id: 'INV-20261213-0001',
  invoiceNo: 'INV-20261213-0001',
  customerType: 'wholesaler',
  customerId: 'CUST_WS_1',
  customerName: 'Test Wholesaler Traders',
  items: [
    {
      productId: 'p1',
      productName: 'Urdu Book',
      sku: 'BK-URD',
      quantity: 1,
      costPrice: 300,
      unitPrice: 500,
      discountRate: 20,
      discountPercent: 20,
      discountAmount: 100,
      effectivePrice: 400,
      lineTotal: 400,
    },
    {
      productId: 'p2',
      productName: 'Maths Book',
      sku: 'BK-MTH',
      quantity: 1,
      costPrice: 350,
      unitPrice: 600,
      discountRate: 25,
      discountPercent: 25,
      discountAmount: 150,
      effectivePrice: 450,
      lineTotal: 450,
    },
    {
      productId: 'p3',
      productName: 'English Book',
      sku: 'BK-ENG',
      quantity: 1,
      costPrice: 250,
      unitPrice: 400,
      discountRate: 10,
      discountPercent: 10,
      discountAmount: 40,
      effectivePrice: 360,
      lineTotal: 360,
    },
  ],
  subtotal: 1500,
  totalDiscount: 290,
  grandTotal: 1210,
  balanceAddedToCredit: 1210,
};

assert.equal(shouldShowItemDiscountPercentage(mixedWholesalerSale), true);
assert.equal(formatSaleItemDiscountPercent(mixedWholesalerSale.items[0]), '20%');
assert.equal(formatSaleItemDiscountPercent(mixedWholesalerSale.items[1]), '25%');
assert.equal(formatSaleItemDiscountPercent(mixedWholesalerSale.items[2]), '10%');

const wholesalerPdf = generateInvoicePdfRaw(mixedWholesalerSale);
assert.match(wholesalerPdf, /\(Disc%\)/, 'Wholesaler PDF includes per-item Disc% column header');
assert.match(wholesalerPdf, /\(Urdu Book\)[\s\S]*?\(PKR 500\)[\s\S]*?\(20%\)[\s\S]*?\(PKR 400\)/);
assert.match(wholesalerPdf, /\(Maths Book\)[\s\S]*?\(PKR 600\)[\s\S]*?\(25%\)[\s\S]*?\(PKR 450\)/);
assert.match(wholesalerPdf, /\(English Book\)[\s\S]*?\(PKR 400\)[\s\S]*?\(10%\)[\s\S]*?\(PKR 360\)/);
assert.doesNotMatch(wholesalerPdf, /\(Discount %:\)/, 'Must NOT display a single common invoice Discount % row');
assert.doesNotMatch(wholesalerPdf, /Avg/, 'Must NOT compute or display an average discount %');
assert.match(wholesalerPdf, /\(Discount:\)/, 'Totals box shows plain Discount: amount only');
console.log('✓ PASS Test 1: Wholesaler mixed-discount invoice displays 20%, 25%, 10% per product (no overall %)');

// 2. Subshop Invoice with Mixed Discount % + 0% Stationery Item
const subshopMixedSale: SaleDocument = {
  ...mixedWholesalerSale,
  id: 'INV-20261213-0002',
  invoiceNo: 'INV-20261213-0002',
  customerId: 'ZE5ctTrByujrxmq8Ky3e',
  customerName: 'HAROON (GABA)',
  subAccountId: 'sub_1797110950555_ikthd',
  subAccountName: 'Pakistan Book Store (Phir Baba)',
  items: [
    ...mixedWholesalerSale.items,
    {
      productId: 'p4',
      productName: 'Exercise Register',
      sku: 'ST-REG',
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
  subtotal: 1740,
  totalDiscount: 290,
  grandTotal: 1450,
  balanceAddedToCredit: 1450,
};

assert.equal(shouldShowItemDiscountPercentage(subshopMixedSale), true);
assert.equal(formatSaleItemDiscountPercent(subshopMixedSale.items[3]), '0%');

const subshopPdf = generateInvoicePdfRaw(subshopMixedSale);
assert.match(subshopPdf, /\(Disc%\)/);
assert.match(subshopPdf, /\(Exercise Register\)[\s\S]*?\(PKR 120\)[\s\S]*?\(0%\)[\s\S]*?\(PKR 120\)/);
assert.doesNotMatch(subshopPdf, /\(Discount %:\)/);
console.log('✓ PASS Test 2: Subshop invoice displays 20%, 25%, 10%, and 0% separately per product');

// 3. Fractional rate preservation (42.5%)
assert.equal(
  formatSaleItemDiscountPercent({
    unitPrice: 200,
    discountRate: 42.5,
    effectivePrice: 115,
    quantity: 1,
    lineTotal: 115,
  }),
  '42.5%'
);
assert.equal(
  getSaleItemDiscountPercent({
    unitPrice: 200,
    discountRate: undefined as any,
    effectivePrice: 150,
    quantity: 1,
    lineTotal: 150,
  }),
  25
);
console.log('✓ PASS Test 3: Fractional (42.5%) & fallback line-level discount rate extracted accurately');

// 4. Parchoon Invoice — MUST NEVER show Discount % column or labels
const parchonSale: SaleDocument = {
  ...baseSaleTemplate,
  id: 'INV-20261213-0003',
  invoiceNo: 'INV-20261213-0003',
  customerType: 'parchon',
  customerName: 'Counter Cash Customer',
  paymentMethod: 'cash',
  paymentStatus: 'paid',
  cashTendered: 900,
  paymentApplied: 900,
  balanceAddedToCredit: 0,
  items: [
    {
      productId: 'p5',
      productName: 'English Reader',
      sku: 'ENG-1',
      quantity: 2,
      costPrice: 300,
      unitPrice: 500,
      discountRate: 10,
      discountPercent: 10,
      discountAmount: 50,
      effectivePrice: 450,
      lineTotal: 900,
    },
  ],
  subtotal: 1000,
  totalDiscount: 100,
  grandTotal: 900,
};

assert.equal(shouldShowItemDiscountPercentage(parchonSale), false);
const parchonPdf = generateInvoicePdfRaw(parchonSale);
assert.doesNotMatch(parchonPdf, /\(Disc%\)/, 'Parchoon PDF must NOT show Disc% column');
assert.doesNotMatch(parchonPdf, /\(10%\)/, 'Parchoon PDF must NOT print item discount percentage');
assert.doesNotMatch(parchonPdf, /\(Discount %:\)/, 'Parchoon PDF must NOT show Discount % row');
assert.match(parchonPdf, /\(Discount:\)/, 'Parchoon PDF preserves exact original totals format');
console.log('✓ PASS Test 4: Parchoon invoice completely hides Discount % across UI & PDF');

// 5. Source wiring checks across Thermal, A4/A5, PDF, Public View, and Sales History
const rootDir = path.resolve(import.meta.dirname, '..');
for (const relPath of [
  'src/components/pos/A4InvoiceModal.tsx',
  'src/utils/invoicePdfGenerator.ts',
  'src/pages/PublicInvoiceView.tsx',
  'src/pages/SalesHistory.tsx',
]) {
  const content = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
  assert.match(content, /shouldShowItemDiscountPercentage/, `${relPath} gates per-item Discount % via shouldShowItemDiscountPercentage`);
  assert.match(content, /formatSaleItemDiscountPercent/, `${relPath} renders per-item Discount % via formatSaleItemDiscountPercent`);
  assert.doesNotMatch(content, /resolveInvoiceDiscountDisplay/, `${relPath} no longer displays overall invoice discount %`);
}
console.log('✓ PASS Test 5: Thermal, A4, A5, PDF, Public View, & Sales History use per-item Discount % only');

console.log('\n====================================================================');
console.log(' ALL PER-PRODUCT DISCOUNT PERCENTAGE VERIFICATIONS PASSED!');
console.log('====================================================================');
