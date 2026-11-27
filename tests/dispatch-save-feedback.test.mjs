import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchSaveFeedback, dispatchOrderLookupMessage } from '../src/lib/dispatch-save-feedback.mjs';

test('missing order feedback identifies the selected JOB and serial and explains manual resolution', () => {
  const feedback = dispatchSaveFeedback({ jobReference: '1483', serialReference: '2846' }, ['No unique ERP dispatch order could be resolved for this source line.']);
  assert.match(feedback.issues[0], /JOB 1483 \/ S.No 2846/);
  assert.match(feedback.nextStep, /JC and S.No/);
  assert.doesNotMatch(feedback.nextStep, /create dispatch order/i);
});

test('creation advice requires a completed missing-order lookup, never an error or ambiguity', () => {
  for (const lookup of [null, { loading: true }, { error: 'Timeout' }, { status: 'ambiguous_orders' }, { status: 'fms_item_not_found' }])
    assert.doesNotMatch(dispatchOrderLookupMessage(lookup), /Please create dispatch order first/);
  assert.match(dispatchOrderLookupMessage({ status: 'order_not_found', jobCardNo: '1483', serialNumber: '2850' }), /Please create dispatch order first/);
  const found = dispatchSaveFeedback({}, ['No unique ERP dispatch order could be resolved for this source line.'], { status: 'matched', matchedOrderId: 99 });
  assert.match(found.issues[0], /order #99 found/);
  assert.doesNotMatch(found.nextStep, /create dispatch order/i);
});

test('other blockers remain explicit and original source fields are not silently editable', () => {
  const feedback = dispatchSaveFeedback({}, ['Dispatch quantity exceeds pending quantity.', 'Dispatch quantity exceeds pending quantity.']);
  assert.deepEqual(feedback.issues, ['Dispatch quantity exceeds pending quantity.']);
  assert.match(feedback.nextStep, /a review note is optional/);
});
