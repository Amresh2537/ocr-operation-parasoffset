import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchSaveFeedback } from '../src/lib/dispatch-save-feedback.mjs';

test('missing order feedback identifies the selected JOB and serial and explains manual resolution', () => {
  const feedback = dispatchSaveFeedback({ jobReference: '1483', serialReference: '2846' }, ['No unique ERP dispatch order could be resolved for this source line.']);
  assert.match(feedback.issues[0], /JOB 1483 \/ S.No 2846/);
  assert.match(feedback.nextStep, /select its existing ERP dispatch order/);
  assert.match(feedback.nextStep, /create the correct dispatch order in ERP first/);
});

test('other blockers remain explicit and original source fields are not silently editable', () => {
  const feedback = dispatchSaveFeedback({}, ['Dispatch quantity exceeds pending quantity.', 'Dispatch quantity exceeds pending quantity.']);
  assert.deepEqual(feedback.issues, ['Dispatch quantity exceeds pending quantity.']);
  assert.match(feedback.nextStep, /quantity correction needs the original document and a review note/);
});
