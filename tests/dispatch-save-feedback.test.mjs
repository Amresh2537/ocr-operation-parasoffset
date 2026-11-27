import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchSaveFeedback, dispatchOrderLookupMessage, dispatchHasMismatch } from '../src/lib/dispatch-save-feedback.mjs';

test('missing order feedback identifies the selected JOB and serial and explains manual resolution', () => {
  const feedback = dispatchSaveFeedback({ jobReference: '1483', serialReference: '2846' }, ['No unique ERP dispatch order could be resolved for this source line.']);
  assert.match(feedback.issues[0], /JOB 1483 \/ S.No 2846/);
  assert.match(feedback.nextStep, /JC and S.No/);
  assert.doesNotMatch(feedback.nextStep, /create dispatch order/i);
});

test('manual order selection is optional and FMS preparation is explained only after verification', () => {
  for (const lookup of [null, { loading: true }, { error: 'Timeout' }, { status: 'ambiguous_orders' }, { status: 'fms_item_not_found' }])
    assert.doesNotMatch(dispatchOrderLookupMessage(lookup), /Please create dispatch order first/);
  assert.match(dispatchOrderLookupMessage({ status: 'order_not_found', jobCardNo: '1483', serialNumber: '2850' }), /Manual dispatch order selection is optional/);
  const found = dispatchSaveFeedback({}, ['No unique ERP dispatch order could be resolved for this source line.'], { status: 'matched', matchedOrderId: 99 });
  assert.match(found.issues[0], /order #99 found/);
  assert.doesNotMatch(found.nextStep, /create dispatch order/i);
});

test('other blockers remain explicit and original source fields are not silently editable', () => {
  const feedback = dispatchSaveFeedback({}, ['Dispatch quantity exceeds pending quantity.', 'Dispatch quantity exceeds pending quantity.']);
  assert.deepEqual(feedback.issues, ['Dispatch quantity exceeds pending quantity.']);
  assert.match(feedback.nextStep, /a review note is optional/);
});

test('serial mismatch feedback identifies both values and directs the user to correct the entry', () => {
  const lookup = { status: 'serial_mismatch', serialNumber: '2882', suggestedFmsItems: [{ serialNumber: 2886 }] };
  assert.match(dispatchOrderLookupMessage(lookup), /entered S.No 2882; ERP shows 2886/);
  assert.match(dispatchOrderLookupMessage(lookup), /Please correct it here/);
  assert.equal(dispatchHasMismatch({}, lookup), true);
  assert.equal(dispatchHasMismatch({ flags: [{ code: 'sno_discrepancy_doc_vs_erp', severity: 'block' }] }), true);
  assert.equal(dispatchHasMismatch({ flags: [{ code: 'sno_discrepancy_doc_vs_erp', severity: 'visibility' }] }), false);
});

test('corrected references replace a stale original-JC warning after FMS verification', () => {
  const feedback = dispatchSaveFeedback({ jobReference: '1217', serialReference: '2511' }, [
    'Cannot post due to an S.No mismatch: JC 1217 / S.No 2511 does not match the ERP FMS items for this JC. Please correct it here and recheck.',
  ], { confirmed: true, jobCardNo: '1271', serialNumber: '2511', status: 'order_not_found', fmsItem: { jobNo: 1271, serialNumber: 2511 } });
  assert.match(feedback.issues[0], /Corrected references verified in FMS: JC 1271 \/ S.No 2511/);
  assert.doesNotMatch(feedback.issues[0], /JC 1217/);
  assert.equal(dispatchHasMismatch({ flags: [
    { code: 'sno_discrepancy_doc_vs_erp', severity: 'block', reason: 'Cannot post due to an S.No mismatch: JC 1217 / S.No 2511 does not match.' },
    { code: 'missing_dispatch_order', severity: 'block' },
  ] }, { confirmed: true, jobCardNo: '1271', serialNumber: '2511', status: 'order_not_found', fmsItem: { jobNo: 1271, serialNumber: 2511 } }), false);
});
