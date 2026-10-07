import test from 'node:test';
import assert from 'node:assert/strict';
import { machineSelectionReview, hasConfirmedMachineSelection } from '../src/lib/machine-review.mjs';
import { rankMachineCandidates } from '../src/lib/machine-matcher.mjs';

const approved = { reviewed: true, sourceMachineName: 'Bobst', actualMachineId: 11 };
const confirmation = machineSelectionReview(approved, 'reviewer', 'PDF machine checked');
test('manual machine confirmation is specific to the approved PDF name and ERP ID', () => {
 assert.equal(hasConfirmedMachineSelection({ ...approved, machineSelectionReview: confirmation }), true);
 for (const changes of [{ actualMachineId: 12 }, { sourceMachineName: 'Komori' }, { reviewed: false }, { machineSelectionReview: { ...confirmation, reviewedBy: '' } }, { machineSelectionReview: { ...confirmation, reviewNote: 'short' } }, { machineSelectionReview: { ...confirmation, at: null } }]) {
  assert.equal(hasConfirmedMachineSelection({ ...approved, machineSelectionReview: confirmation, ...changes }), false);
 }
});
test('Bobst alone is a similarity-only name match even when inventory has one Bobst machine', () => {
 const result = rankMachineCandidates([{ id: 11, name: 'BOBST DIE CUTTING' }], 'Bobst');
 assert.equal(result.autoSelected, null); assert.equal(result.ambiguous, false); assert.equal(result.confidence, 'medium');
});
