import test from "node:test";
import assert from "node:assert/strict";
import { bulkReviewEligibility, bulkReviewSource } from "../src/lib/bulk-review.mjs";

const ready = {
  status: "PENDING_REVIEW", extractionConfidence: 94, documentComplete: true,
  jobNumber: 960,
  workDate: "2026-09-18", processType: "FOLDING", sourceMachineName: "folding 28x40",
  quantity: 4668, jobName: "CBS General Anatomy", fileName: "binding-v2.pdf", page: 5, sourceRow: "Row 1",
  autoReadiness: { state: "READY", suggestedJobCardNumber: 961, suggestedOperationId: 10, suggestedMachineId: 3 },
};

test("only fully sourced high-confidence rows qualify for bulk review", () => {
  assert.equal(bulkReviewEligibility(ready), null);
  assert.match(bulkReviewEligibility({ ...ready, workDate: null }), /date/);
  assert.match(bulkReviewEligibility({ ...ready, extractionConfidence: 70 }), /below 90/);
  assert.match(bulkReviewEligibility({ ...ready, status: "SENDING", attemptId: "abc" }), /pending/);
  assert.match(bulkReviewEligibility({ ...ready, jobNumber: null }), /Job No/);
});

test("bulk review payload carries source facts and suggested ERP IDs without workflow fields", () => {
  const source = bulkReviewSource({ ...ready, _id: "database-id", events: [{ status: "PENDING_REVIEW" }] });
  assert.equal(source.jobCardNumber, 961);
  assert.equal(source.selectedOperationId, 10);
  assert.equal(source.actualMachineId, 3);
  assert.equal(source._id, undefined);
  assert.equal(source.events, undefined);
});


test("bulk review cannot bypass row JSON warning confirmation", () => {
  assert.match(bulkReviewEligibility({ ...ready, uncertainties: ['Job name unclear'] }), /individual reviewer confirmation/);
  assert.equal(bulkReviewEligibility({ ...ready, documentWarnings: ['Header unclear'] }), null);
});

import { applyProductionPolicy } from '../src/lib/production-policy.mjs';

test('bulk preparation preserves Night header and business context like individual review', () => {
  const entry = { ...ready, rawHeaderText: 'Machine register Night', sourceGroup: 'printing', sourceParty: 'CBS', sourceOperationMissing: false, dateNeedsConfirmation: true };
  const source = bulkReviewSource(entry);
  assert.equal(applyProductionPolicy(source).shift, 'Night');
  for (const field of ['rawHeaderText', 'sourceGroup', 'sourceParty', 'sourceOperationMissing', 'dateNeedsConfirmation']) assert.equal(source[field], entry[field]);
});
