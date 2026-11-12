import test from 'node:test';
import assert from 'node:assert/strict';
import { conflictingVoucherNumber } from '../src/lib/dispatch-voucher-identity.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

test('same voucher number under another GUID conflicts only within company, type and financial year', async () => {
  const original = { companyKey: 'paras', voucherGuid: 'old', voucherNumber: '110', voucherTypeName: 'Sales', voucherDate: '2026-04-01' };
  const db = memorySaveDb({ dispatch_documents: [original] });
  const replacement = { ...original, voucherGuid: 'new', voucherDate: '2027-03-31' };
  assert.equal((await conflictingVoucherNumber(db, replacement)).voucherGuid, 'old');
  for (const change of [{ voucherDate: '2027-04-01' }, { companyKey: 'other' }, { voucherTypeName: 'Delivery Note' }, { voucherNumber: '111' }, { voucherGuid: 'old' }]) {
    assert.equal(await conflictingVoucherNumber(db, { ...replacement, ...change }), null);
  }
});
