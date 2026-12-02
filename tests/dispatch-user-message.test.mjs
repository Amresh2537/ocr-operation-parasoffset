import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchUserMessage, dispatchUserMessages, dispatchSaveIssueTitle, dispatchDuplicateConflictMessage } from '../src/lib/dispatch-user-message.mjs';

test('the saved invoice message explains the challan difference without internal matching IDs', () => {
  const message = dispatchUserMessage('Invoice 1862/2026-27, JOB 921 / S.No 1956, quantity 250 already has ERP transaction #3075 / DN POPL/1032/26-27. Source challan 1149; ERP challan 2. Verify and reconcile the existing record; do not create another physical dispatch.');
  assert.match(message, /Invoice 1862\/2026-27 already exists in ERP against DN POPL\/1032\/26-27/);
  assert.match(message, /Tally 1149, ERP 2/);
  assert.doesNotMatch(message, /3075|job card ID|reconcile/);
  assert.equal(dispatchSaveIssueTitle([message]), 'Already in ERP - check details');
  assert.equal(dispatchSaveIssueTitle(['Dispatch already saved in ERP: 250 units. Check billing.']), 'Dispatch already saved - check billing');
  assert.equal(dispatchSaveIssueTitle(['Check S.No.']), 'Could not save in ERP');
});

test('product and buyer conflicts stay explicit rather than sounding like a completed entry', () => {
  const prefix = 'Invoice 1876/2026-27, JOB 757 / S.No 1694, quantity 1512 already has ERP transaction #3088. ';
  assert.match(dispatchUserMessage(prefix + 'Source product INDIA FIVE SENSES; ERP product CHITHIRAI. Verify and reconcile.'), /product is different.*Tally: INDIA FIVE SENSES.*ERP: CHITHIRAI/);
  assert.match(dispatchUserMessage(prefix + 'Source buyer Iris; ERP party Valeur. Verify and reconcile.'), /buyer is different.*Tally: Iris.*ERP: Valeur/);
});

test('serial errors give one correction instruction and omit the repeated item-not-matched warning', () => {
  const messages = dispatchUserMessages([
    'Cannot post due to an S.No mismatch: JC 921 / S.No 1944 does not match the ERP FMS items for this JC. Please correct it here and recheck.',
    'No verified ERP item could be resolved for this source line. Check the JC, S.No, buyer and product; a dispatch order is not required.',
    'The same S.No, job and quantity appear on another delivery document.',
  ]);
  assert.equal(messages.length, 2);
  assert.match(messages[0], /JC 921 and S.No 1944 do not match/);
  assert.match(messages[1], /another delivery document/);
  assert.equal(dispatchUserMessage('ERP connection timed out.'), 'ERP connection timed out.');
});

test('invoice 2598 duplicate feedback identifies the reused challan and the saved sibling without claiming 3085 is saved', () => {
  const source = { voucherNumber: '2598/2026-27', challanNo: '1985, 1986' };
  const message = dispatchDuplicateConflictMessage(source, [
    { invoiceNo: '2584/2026-27', itemName: 'Other product', jobCardNo: 994, dispatchQty: '960' },
    { invoiceNo: '2598/2026-27', itemName: '20X30/150', jobCardNo: 1610, dispatchQty: '6000' },
  ]);
  assert.match(message, /Challan 1985, 1986.*2584\/2026-27/);
  assert.match(message, /Existing items on invoice 2598\/2026-27: 20X30\/150, JC 1610, quantity 6000/);
  assert.match(message, /selected item has not been verified as already saved/);
  assert.equal(dispatchUserMessage(message), message);
  assert.match(dispatchDuplicateConflictMessage(source), /transaction details could not be verified/);
});
