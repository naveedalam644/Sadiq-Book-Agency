import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { CustomerSubAccount } from '../src/types/database';
import { applySubAccountProfileUpdate } from '../src/utils/subAccountHelpers.ts';

console.log('=== SUBSHOP CUSTOMER PROFILE EDIT VERIFICATION ===\n');

const sub1: CustomerSubAccount = {
  id: 'sub_1797110950555_ikthd',
  name: 'Pakistan Book Store',
  contactPerson: 'Haji sahib',
  phone: '0300-1111111',
  address: 'Main Bazar',
  city: 'Phir Baba Buner',
  openingBalance: 25000,
  createdAt: '2026-06-01T10:00:00.000Z',
};

const sub2: CustomerSubAccount = {
  id: 'sub_1797110950999_batkh',
  name: 'Batkhela Agency',
  phone: '0311-2222222',
  city: 'Batkhela',
  openingBalance: 10000,
  createdAt: '2026-06-02T10:00:00.000Z',
};

// 1. Update name, contactPerson, phone, address, city & preserve id / openingBalance / createdAt
const { updatedSubAccounts, updatedSubAccount } = applySubAccountProfileUpdate([sub1, sub2], sub1.id, {
  name: '  Pakistan Book Store & Stationers  ',
  contactPerson: '  Muhammad Ali  ',
  phone: ' 0345-9998887 ',
  address: '  Shop #4, College Road  ',
  city: '  Swat  ',
});

assert.equal(updatedSubAccount.id, sub1.id, 'Subshop ID must remain unchanged');
assert.equal(updatedSubAccount.createdAt, sub1.createdAt, 'createdAt must remain unchanged');
assert.equal(updatedSubAccount.openingBalance, 25000, 'Paper Khata openingBalance must remain unchanged');
assert.equal(updatedSubAccount.name, 'Pakistan Book Store & Stationers');
assert.equal(updatedSubAccount.contactPerson, 'Muhammad Ali');
assert.equal(updatedSubAccount.phone, '0345-9998887');
assert.equal(updatedSubAccount.address, 'Shop #4, College Road');
assert.equal(updatedSubAccount.city, 'Swat');

assert.equal(updatedSubAccounts.length, 2);
assert.deepEqual(updatedSubAccounts[1], sub2, 'Sibling sub-accounts must remain untouched');
console.log('[PASS] 1. Subshop profile fields updated while ID, openingBalance & createdAt stay intact.');

// 2. Clearing optional fields normalizes blank strings to undefined cleanly
const { updatedSubAccount: clearedOpt } = applySubAccountProfileUpdate([sub1], sub1.id, {
  name: 'Pakistan Book Store',
  contactPerson: '   ',
  phone: '',
  address: 'New Chowk',
  city: '',
});
assert.equal(clearedOpt.contactPerson, undefined);
assert.equal(clearedOpt.phone, undefined);
assert.equal(clearedOpt.address, 'New Chowk');
assert.equal(clearedOpt.city, undefined);
console.log('[PASS] 2. Optional field whitespace cleanup verified.');

// 3. Validation & safety checks
assert.throws(
  () => applySubAccountProfileUpdate([sub1], sub1.id, { name: '   ' }),
  /Sub-Shop name is required/
);
assert.throws(
  () => applySubAccountProfileUpdate([sub1], 'sub_unknown', { name: 'Valid' }),
  /Sub-Shop account not found/
);
console.log('[PASS] 3. Name validation and sub-account lookup guards verified.');

// 4. Service & UI safety checks
const root = process.cwd();
const svcSrc = fs.readFileSync(path.join(root, 'src', 'services', 'customerService.ts'), 'utf8');
const modalSrc = fs.readFileSync(
  path.join(root, 'src', 'components', 'customers', 'CustomerDetailModal.tsx'),
  'utf8'
);

assert.ok(svcSrc.includes('applySubAccountProfileUpdate('), 'customerService must use applySubAccountProfileUpdate');
assert.ok(svcSrc.includes('UPDATE_SUB_ACCOUNT'), 'Subshop edit must log audit event');

// Ensure updateCustomerSubAccount block never touches currentBalance / openingBalance
const updateFnStart = svcSrc.indexOf('export const updateCustomerSubAccount');
const updateFnEnd = svcSrc.indexOf('export const deleteCustomerSubAccount');
const updateFnBody = svcSrc.slice(updateFnStart, updateFnEnd);
assert.ok(!updateFnBody.includes('currentBalance') && !updateFnBody.includes('openingBalance'));

// UI checks in CustomerDetailModal
assert.ok(modalSrc.includes('handleOpenEditSubAccount(sub)'), 'Edit Profile button must trigger handleOpenEditSubAccount');
assert.ok(modalSrc.includes('title="Edit Profile"'), 'Subshop action button must have Edit Profile title');
assert.ok(modalSrc.includes('title={`Edit Profile: ${editingSubAccount.name}`}'));
assert.ok(modalSrc.includes('activeCustomer.subAccounts.map'), 'Sub-shops table must read from refreshed activeCustomer.subAccounts');
assert.ok(modalSrc.includes('value={editSubAddress}'), 'Edit Profile modal must expose existing Address field');
console.log('[PASS] 4. customerService & CustomerDetailModal UI wiring & accounting safety verified.');

console.log('\nALL SUBSHOP PROFILE EDIT VERIFICATION TESTS PASSED!');
