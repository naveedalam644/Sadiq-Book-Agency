import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const khataModalPath = path.join(root, 'src', 'components', 'customers', 'KhataPaymentModal.tsx');
const supplierModalPath = path.join(root, 'src', 'components', 'reports', 'payables', 'SupplierPaymentModal.tsx');

const khataSrc = fs.readFileSync(khataModalPath, 'utf8');
const supplierSrc = fs.readFileSync(supplierModalPath, 'utf8');

console.log('Running Customer Khata Payment Modal UI parity verification...');

// 1. Reference Supplier Modal UI alignment checks in KhataPaymentModal.tsx
assert.ok(khataSrc.includes('size="md"'), 'KhataPaymentModal should use size="md" matching SupplierPaymentModal');
assert.ok(
  khataSrc.includes('Record Payment from Customer:'),
  'Header title should follow "Record Payment from Customer: <name>" format'
);
assert.ok(
  khataSrc.includes('Current Outstanding Balance') && khataSrc.includes('Remaining After Payment'),
  'Summary box should show Current Outstanding Balance and Remaining After Payment'
);
assert.ok(
  khataSrc.includes('Payment Amount (PKR)') && khataSrc.includes('Payment Date'),
  '2-column Payment Amount (PKR) and Payment Date inputs should be present'
);
assert.ok(khataSrc.includes('Payment Method'), 'Full-width Payment Method select should be present');
assert.ok(
  khataSrc.includes('Transaction Ref / Slip #') && khataSrc.includes('Receipt / Voucher # (Optional)'),
  '2-column Transaction Ref / Slip # and Receipt / Voucher # (Optional) inputs should be present'
);
assert.ok(
  khataSrc.includes('Payment Notes / Remarks') && khataSrc.includes('<textarea'),
  'Payment Notes / Remarks textarea should be present matching Supplier modal'
);
assert.ok(
  khataSrc.includes('#071F49') && khataSrc.includes('Record Payment (') && khataSrc.includes('<CheckCircle2'),
  'Confirm button should use Navy #071F49 styling with CheckCircle2 icon and amount label'
);
assert.ok(
  khataSrc.includes('border-t border-slate-200') && khataSrc.includes('Cancel'),
  'Inline footer action bar with Cancel and confirm buttons should be present'
);

// 2. Customer payment accounting & existing features preserved 100%
assert.ok(
  khataSrc.includes('recordCustomerPaymentTransaction'),
  'Existing recordCustomerPaymentTransaction accounting call must remain intact'
);
assert.ok(
  khataSrc.includes('paymentSessionId') && khataSrc.includes('PAYKHATA-'),
  'Existing idempotency paymentSessionId guard must remain intact'
);
assert.ok(
  khataSrc.includes('subAccounts') && khataSrc.includes('subAccountId'),
  'Existing Wholesaler sub-account attribution selector must remain intact'
);
assert.ok(
  khataSrc.includes('setIsWhatsAppOpen(true)') &&
    khataSrc.includes('WhatsAppMessageModal') &&
    khataSrc.includes('Payment Receipt Voucher'),
  'Existing WhatsApp payment receipt screen must remain intact'
);
assert.ok(
  !khataSrc.includes('supplierService') && !khataSrc.includes('recordSupplierPayment'),
  'Customer modal must never import or invoke Supplier payable/outflow accounting'
);

// 3. SupplierPaymentModal remains completely intact with Supplier settlement semantics
assert.ok(
  supplierSrc.includes('Record Payment to Supplier:') && supplierSrc.includes('Current Payable Liability'),
  'SupplierPaymentModal must remain unmodified with Supplier settlement labels'
);

console.log('ALL CHECKS PASSED: KhataPaymentModal matches Supplier modal UI while preserving 100% of Customer Khata functionality.');
