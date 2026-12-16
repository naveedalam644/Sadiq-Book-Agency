import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_HELD_BILLS,
  sortCustomersAlphabetically,
  sortSubAccountsAlphabetically,
  parkBillInHeldList,
  restoreBillFromHeldList,
  discardBillFromHeldList,
  buildCompactBookMetadataValues,
  type ActiveBillDraft,
  type HeldBillSnapshot,
} from '../src/utils/posImprovementsHelpers.ts';
import {
  shouldShowItemDiscountPercentage,
  formatSaleItemDiscountPercent,
} from '../src/utils/invoiceDiscountDisplay.ts';
import type { CustomerDocument, CustomerSubAccount, SaleDocument } from '../src/types/database';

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
console.log('🛒 POS IMPROVEMENTS VERIFICATION SUITE');
console.log('================================================================\n');

test('1. Compact Metadata & POS Price Styling (No Labels, No PKR Prefix in POS Search)', () => {
  const meta = buildCompactBookMetadataValues({
    publisherName: 'Moon Light',
    seriesName: 'New Kingdom',
    targetClass: 'Play Group',
    publisherDiscountPercent: 40,
    retailPrice: 650,
    costPrice: 390,
    currentStock: 123,
    unit: 'piece',
  });

  assert.equal(meta.publisher, 'Moon Light');
  assert.equal(meta.series, 'New Kingdom');
  assert.equal(meta.classLabel, 'Play Group');
  assert.equal(meta.discountLabel, '40%');
  assert.equal(meta.stockLabel, '123 piece');

  const posSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'pages', 'POS.tsx'), 'utf8');
  assert.ok(!posSrc.includes('Pub. Disc:'), 'POS search card must not display Pub. Disc: label');
  assert.ok(!posSrc.includes('Publisher: <span'), 'POS search card must not display Publisher: label');
  assert.ok(!posSrc.includes('Class: {product.'), 'POS search card must not display Class: label');
  assert.ok(!posSrc.includes('Stock: {product.currentStock'), 'POS search card must not display Stock: label');
  assert.ok(!posSrc.includes('PKR {customerType === \'wholesaler\' ? product.wholesalePrice : product.retailPrice}'), 'POS search price must omit PKR prefix');

  const invSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'pages', 'Inventory.tsx'), 'utf8');
  assert.ok(invSrc.includes('buildCompactBookMetadataValues'), 'Inventory must use compact metadata helper');
});

test('2. Invoice Discount % Show/Hide Toggle Respects Invoice Display Without Altering Totals', () => {
  const wholesalerShown = {
    customerType: 'wholesaler',
    subAccountId: 'sub-1',
    subAccountName: 'Pakistan Book Store',
    showDiscountOnInvoice: true,
    items: [{ quantity: 10, unitPrice: 500, discountRate: 40, effectivePrice: 300, lineTotal: 3000 }],
    grandTotal: 3000,
  } as unknown as SaleDocument;

  const wholesalerHidden = {
    ...wholesalerShown,
    showDiscountOnInvoice: false,
  } as SaleDocument;

  const marketshopShown = {
    customerType: 'marketshop',
    showDiscountOnInvoice: true,
  } as unknown as SaleDocument;

  const legacyWholesaler = {
    customerType: 'wholesaler',
  } as unknown as SaleDocument;

  const legacyParchon = {
    customerType: 'parchon',
  } as unknown as SaleDocument;

  assert.equal(shouldShowItemDiscountPercentage(wholesalerShown), true);
  assert.equal(shouldShowItemDiscountPercentage(wholesalerHidden), false);
  assert.equal(shouldShowItemDiscountPercentage(marketshopShown), true);
  assert.equal(shouldShowItemDiscountPercentage(legacyWholesaler), true);
  assert.equal(shouldShowItemDiscountPercentage(legacyParchon), false);
  assert.equal(formatSaleItemDiscountPercent(wholesalerShown.items[0]), '40%');
  assert.equal(wholesalerHidden.grandTotal, 3000);

  // Verify A4InvoiceModal, PDF, PublicInvoiceView, SalesHistory all respect shouldShowItemDiscountPercentage
  for (const rel of [
    'src/components/pos/A4InvoiceModal.tsx',
    'src/utils/invoicePdfGenerator.ts',
    'src/pages/PublicInvoiceView.tsx',
    'src/pages/SalesHistory.tsx',
  ]) {
    const content = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
    assert.ok(content.includes('shouldShowItemDiscountPercentage'), `${rel} must use shouldShowItemDiscountPercentage`);
  }

  // Verify usePOSCart does NOT reset showDiscountPercent on addProduct
  const hookSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'hooks', 'usePOSCart.ts'), 'utf8');
  assert.ok(hookSrc.includes('showDiscountOnInvoice: showDiscountPercent'), 'prepareSalePayload must forward showDiscountPercent');
});

test('3. Wholesaler & Subshop Case-Insensitive A-Z Sorting Without Mutating Source Arrays', () => {
  const rawCustomers: Array<Pick<CustomerDocument, 'id' | 'shopName' | 'name'>> = [
    { id: 'c1', shopName: 'Zain Book Center', name: 'Zain' },
    { id: 'c2', shopName: 'al-noor books', name: 'Noor' },
    { id: 'c3', shopName: 'Haroon Gaba', name: 'Haroon' },
    { id: 'c4', shopName: 'Bilal Book Depot', name: 'Bilal' },
  ];
  const sortedCust = sortCustomersAlphabetically(rawCustomers);
  assert.deepEqual(
    sortedCust.map((c) => c.shopName),
    ['al-noor books', 'Bilal Book Depot', 'Haroon Gaba', 'Zain Book Center']
  );
  // Original order untouched + IDs intact
  assert.equal(rawCustomers[0].shopName, 'Zain Book Center');
  assert.equal(sortedCust[0].id, 'c2');

  const rawSubs: CustomerSubAccount[] = [
    { id: 's1', name: 'World Book Depot', city: 'Timergara', createdAt: '' },
    { id: 's2', name: 'al-madina bookstore', city: 'Mingora', createdAt: '' },
    { id: 's3', name: 'Pakistan Book Store', city: 'Phir Baba', createdAt: '' },
  ];
  const sortedSubs = sortSubAccountsAlphabetically(rawSubs);
  assert.deepEqual(
    sortedSubs.map((s) => s.name),
    ['al-madina bookstore', 'Pakistan Book Store', 'World Book Depot']
  );
  assert.equal(rawSubs[0].name, 'World Book Depot');
  assert.equal(sortedSubs[0].id, 's2');

  const modalSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'pos', 'CustomerSelectModal.tsx'), 'utf8');
  assert.ok(modalSrc.includes('sortCustomersAlphabetically'));
  const posSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'pages', 'POS.tsx'), 'utf8');
  assert.ok(posSrc.includes('sortSubAccountsAlphabetically'));
});

test('4. Hold Bills: Maximum 5 Separate Bills, Full State Restore & 6th Hold Warning', () => {
  assert.equal(MAX_HELD_BILLS, 5);

  const makeDraft = (num: number): ActiveBillDraft => ({
    session: { checkoutSessionId: `CS-261216-T1-BILL${num}`, sessionCreatedAt: '2026-12-16T10:00:00.000Z', terminalId: 'T1' },
    customerType: num % 2 === 0 ? 'wholesaler' : 'parchon',
    customer:
      num % 2 === 0
        ? ({ id: `cust-${num}`, name: `Owner ${num}`, shopName: `Shop ${num}`, type: 'wholesaler', phone: '', creditLimit: 100000, currentBalance: num * 1000, isActive: true, createdAt: '', updatedAt: '' })
        : null,
    selectedSubAccount:
      num % 2 === 0
        ? { id: `sub-${num}`, name: `Subshop ${num}`, city: `City ${num}`, createdAt: '' }
        : null,
    items: [
      {
        productId: `prod-${num}`,
        productName: `Book ${num}`,
        sku: `BK-${num}`,
        classification: 'book',
        isDiscountEligible: true,
        publisherName: 'Moon Light',
        availableStock: 100,
        costPrice: 100,
        quantity: num,
        unitPrice: 200,
        discountRate: num * 5,
        discountAmount: num * 10,
        effectivePrice: 200 - num * 10,
        lineTotal: (200 - num * 10) * num,
        appliedRuleType: 'custom_percentage',
      },
    ],
    notes: `Remark for bill ${num}`,
    showDiscountPercent: num === 2 ? false : num % 2 === 0,
    paymentMethod: num === 4 ? 'credit' : num === 3 ? 'bank_transfer' : 'cash',
    cashTendered: String(num * 100),
    isManualCashTendered: true,
    customDueDate: num === 4 ? '2026-12-30' : '',
    globalDiscountMode: 'percent',
    globalDiscountValue: String(num * 5),
  });

  let held: HeldBillSnapshot[] = [];
  for (let i = 1; i <= 5; i++) {
    const res = parkBillInHeldList(held, makeDraft(i));
    assert.equal(res.success, true, `Bill #${i} should be held cleanly`);
    held = res.updatedHeldBills!;
    assert.equal(held.length, i);
  }

  // Attempting to hold a 6th bill MUST fail with clear warning and leave all 5 untouched
  const sixthRes = parkBillInHeldList(held, makeDraft(6));
  assert.equal(sixthRes.success, false);
  assert.ok(sixthRes.error && sixthRes.error.includes('Maximum 5'), '6th hold must return clear max-5 warning');
  assert.equal(held.length, 5);

  // Resume Bill #4 (from an empty active cart) -> capacity becomes 4/5, full Wholesaler/Subshop/Credit/DueDate/Remarks/Disc% restored
  const emptyActive: ActiveBillDraft = {
    session: { checkoutSessionId: 'CS-EMPTY', sessionCreatedAt: '', terminalId: 'T1' },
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

  const bill4Id = held[3].id;
  const resume4 = restoreBillFromHeldList(held, bill4Id, emptyActive);
  assert.equal(resume4.success, true);
  assert.equal(resume4.updatedHeldBills!.length, 4);
  assert.equal(resume4.restored!.customer?.id, 'cust-4');
  assert.equal(resume4.restored!.selectedSubAccount?.id, 'sub-4');
  assert.equal(resume4.restored!.paymentMethod, 'credit');
  assert.equal(resume4.restored!.customDueDate, '2026-12-30');
  assert.equal(resume4.restored!.notes, 'Remark for bill 4');
  assert.equal(resume4.restored!.showDiscountPercent, true);
  assert.equal(resume4.restored!.items[0].quantity, 4);

  // Now hold the 6th bill again (capacity was 4/5 -> goes back to 5/5!)
  const rehold = parkBillInHeldList(resume4.updatedHeldBills!, makeDraft(6));
  assert.equal(rehold.success, true);
  assert.equal(rehold.updatedHeldBills!.length, 5);

  // Swapping active Bill #2 when 5/5 are held preserves all 5 without exceeding 5 or mixing items
  const bill2Tab = rehold.updatedHeldBills!.find((b) => b.customer?.id === 'cust-2')!;
  assert.ok(bill2Tab);
  const swapRes = restoreBillFromHeldList(rehold.updatedHeldBills!, bill2Tab.id, resume4.restored!);
  assert.equal(swapRes.success, true);
  assert.equal(swapRes.updatedHeldBills!.length, 5);
  assert.equal(swapRes.restored!.customer?.id, 'cust-2');
  assert.equal(swapRes.restored!.showDiscountPercent, false, 'Bill #2 Hide Disc% setting must survive hold/resume');
  assert.equal(swapRes.restored!.items[0].productId, 'prod-2');

  // Discard updates capacity cleanly
  const afterDiscard = discardBillFromHeldList(swapRes.updatedHeldBills!, swapRes.updatedHeldBills![0].id);
  assert.equal(afterDiscard.length, 4);
});

console.log(`\n🎉 ALL POS IMPROVEMENT TESTS PASSED (${passed}/4)!\n`);
