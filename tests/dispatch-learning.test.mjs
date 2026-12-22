import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applyDispatchLearning, assertDispatchLearningCurrent, dispatchLearningSource, listDispatchLearningRules, matchDispatchLearning, setDispatchLearningRule, teachDispatchLearningRule } from '../src/lib/dispatch-learning.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const actor = { type: 'mcp', userId: 'admin', connectionId: 'test' };
const order = { id: 12, jobCardNo: 1118, itemName: 'PREMIUM BOTTLE CARTON', partyName: 'RAMSONS INDUSTRIES', pendingQty: '1000', orderQty: '1000' };
const base = { companyKey: 'paras', partyName: 'RAMSONS INDUSTRIES', voucherTypeName: 'GST SALE', voucherNumber: 'INV/1', voucherGuid: 'v1',
  voucherDate: '2026-11-20', challanNo: '110', itemName: 'PRINTED BOX', description: 'PBC BOX', quantity: 100,
  sourcePresent: true, processingState: 'REVIEW_REQUIRED', version: 2, syncMode: 'LIVE', reportOnly: false };
const inputFor = row => ({ id: String(row._id), version: row.version, kind: 'product_alias', sourceText: 'PBC BOX', mode: 'automatic', note: 'For this buyer, PBC BOX means their premium bottle carton.' });
function setup() {
  const example = { ...base, _id: new ObjectId(), overrides: { values: { jobCardNo: '1118', orderId: 12 } } };
  const future = { ...base, _id: new ObjectId(), voucherGuid: 'v2', voucherNumber: 'INV/2', challanNo: '111' };
  return { example, future, db: memorySaveDb({ dispatch_lines: [example, future] }) };
}
const teach = (db, example, changes = {}, read = async () => [order]) => teachDispatchLearningRule(db, { ...inputFor(example), ...changes }, actor, read);

test('explicit teaching persists an auditable company/buyer rule verified against the example live ERP order', async () => {
  const { db, example, future } = setup(); let lookup;
  const rule = await teach(db, example, {}, async filters => { lookup = filters; return [order]; });
  assert.deepEqual(lookup, { jobCardNo: '1118' });
  assert.equal(rule.targetItemName, order.itemName);
  assert.equal(rule.exampleId, String(example._id));
  assert.equal(rule.version, 1);
  assert.equal(rule.mode, 'automatic');
  assert.equal('jobCardNo' in db.state.dispatch_learning_rules[0], false, 'Rules must not freeze the example JC');
  assert.deepEqual(db.state.dispatch_learning_rules[0].createdBy, actor);
  const preview = await applyDispatchLearning(db, dispatchLearningSource(future));
  assert.equal(preview.source.learnedProductName, order.itemName);
  assert.equal(preview.source.description, 'PBC BOX');
  assert.equal(preview.source.jobReference, '');
  assert.equal(future.automaticMatch, undefined, 'Preview never writes a row');
});

test('rules never cross companies/buyers, overwrite source JOB/serial/order, or match partial product words', async () => {
  const { db, example, future } = setup(); await teach(db, example);
  const rules = await listDispatchLearningRules(db);
  for (const changes of [{ companyKey: 'other' }, { partyName: 'OTHER BUYER' }, { jobReference: '2222' }, { jobCardNo: '2222' }, { serialReference: '123' }, { orderId: 15 }, { description: 'XPBC BOX' }, { description: 'PBC BOX 2' }, { description: 'PBC BOX 2027 EDITION' }]) {
    assert.equal(matchDispatchLearning({ ...future, ...changes }, rules).applied.length, 0, JSON.stringify(changes));
  }
  assert.equal(matchDispatchLearning({ ...future, partyName: ' ramsons industries ' }, rules).applied.length, 1);
});

test('teaching rejects stale/unconfirmed examples, absent phrases, wrong ERP orders and missing explanations', async () => {
  for (const changes of [{ version: 1 }, { sourceText: 'NOT PRINTED HERE' }, { note: '' }, { sourceText: 'BOX' }, { sourceText: 'PRINTED BOX' }]) {
    const { db, example } = setup(); await assert.rejects(teach(db, example, changes));
    assert.equal(db.state.dispatch_learning_rules?.length || 0, 0);
  }
  const { db, example } = setup();
  await assert.rejects(teach(db, example, {}, async () => [{ ...order, jobCardNo: 1119 }]), /live ERP/);
  delete example.overrides;
  await assert.rejects(teach(db, example), /Confirm the example JC/);
});

test('a concurrent source edit during ERP validation prevents teaching', async () => {
  const { db, example } = setup();
  await assert.rejects(teach(db, example, {}, async () => { example.version++; return [order]; }), /Example changed/);
  assert.equal(db.state.dispatch_learning_rules?.length || 0, 0);
});

test('same teaching is idempotent; replacing a target or mode requires the current rule version', async () => {
  const { db, example } = setup(); const rule = await teach(db, example);
  assert.equal((await teach(db, example)).id, rule.id);
  assert.equal(db.state.dispatch_learning_rules.length, 1);
  await assert.rejects(teach(db, example, { mode: 'review' }), /ruleVersion/);
  const updated = await teach(db, example, { mode: 'review', ruleVersion: 1 });
  assert.equal(updated.version, 2); assert.equal(updated.mode, 'review');
});

test('new and changed learning rules invalidate only matching unattempted pending work', async () => {
  const { db, example, future } = setup();
  future.evaluatedAt = new Date();
  const excluded = [
    { partyName: 'OTHER BUYER' }, { companyKey: 'other' }, { processingState: 'POSTED' },
    { processingState: 'VERIFICATION_REQUIRED' }, { attemptId: 'prior-write' }, { erpTransactionId: 12 },
    { sourcePresent: false },
  ].map(changes => ({ ...future, _id: new ObjectId(), ...changes }));
  db.state.dispatch_lines.push(...excluded);
  const rule = await teach(db, example);
  assert.equal(future.evaluatedAt, undefined);
  assert.ok(future.policyRecheckToken);
  excluded.forEach(row => { assert.ok(row.evaluatedAt); assert.equal(row.policyRecheckToken, undefined); });
  const initial = future.policyRecheckToken;
  future.evaluatedAt = new Date();
  await teach(db, example);
  assert.equal(future.policyRecheckToken, initial, 'idempotent teaching does not requeue unchanged work');
  assert.ok(future.evaluatedAt);
  await teach(db, example, { mode: 'review', ruleVersion: 1 });
  assert.notEqual(future.policyRecheckToken, initial);
  assert.equal(future.evaluatedAt, undefined);
  const replacement = future.policyRecheckToken;
  future.evaluatedAt = new Date();
  await setDispatchLearningRule(db, { ruleId: rule.id, version: 2, active: false }, actor);
  assert.notEqual(future.policyRecheckToken, replacement);
  assert.equal(future.evaluatedAt, undefined);
});

test('a learned label extracts each future printed JC and holds multiple competing numbers', async () => {
  const { db, example, future } = setup();
  example.description = 'PBC BOX\nProduction Ref: 1118';
  const rule = await teach(db, example, { kind: 'job_label', sourceText: 'Production Ref' });
  assert.equal(rule.targetItemName, undefined);
  const next = { ...future, description: 'Production Ref: 2222' };
  const preview = await applyDispatchLearning(db, next);
  assert.equal(preview.source.jobCardNo, 2222);
  assert.equal(next.jobReference, undefined);
  const conflict = await applyDispatchLearning(db, { ...next, description: 'Production Ref: 2222\nProduction Ref: 3333' });
  assert.equal(conflict.conflict, true); assert.equal(conflict.source.jobCardNo, undefined);
  await assert.rejects(teach(db, example, { kind: 'job_label', sourceText: 'PBC BOX' }), /exactly the confirmed JC/);
});

test('literal labels cannot become regex instructions or accept a truncated alphanumeric JC', async () => {
  const { db, example, future } = setup(); example.description = 'Card (ref): 1118';
  await teach(db, example, { kind: 'job_label', sourceText: 'Card (ref)' });
  assert.equal((await applyDispatchLearning(db, { ...future, description: 'Card (ref): 2255' })).source.jobCardNo, 2255);
  assert.equal((await applyDispatchLearning(db, { ...future, description: 'Card ref: 2255' })).applied.length, 0);
  assert.equal((await applyDispatchLearning(db, { ...future, description: 'Card (ref): 2255A' })).applied.length, 0);
  assert.equal((await applyDispatchLearning(db, { ...future, description: 'Card (ref): 2255/26' })).applied.length, 0);
});

test('disabling or changing a rule blocks previously prepared writes until a fresh recheck', async () => {
  const { db, example, future } = setup(); const rule = await teach(db, example);
  const preview = await applyDispatchLearning(db, future);
  const ready = { ...future, appliedLearningRules: preview.applied };
  await assertDispatchLearningCurrent(db, [ready]);
  await setDispatchLearningRule(db, { ruleId: rule.id, version: 1, active: false }, actor);
  assert.equal((await applyDispatchLearning(db, future)).applied.length, 0);
  await assert.rejects(assertDispatchLearningCurrent(db, [ready]), /changed or was disabled/);
  assert.equal((await listDispatchLearningRules(db)).length, 0);
  assert.equal((await listDispatchLearningRules(db, { includeInactive: true })).length, 1);
  await assert.rejects(setDispatchLearningRule(db, { ruleId: rule.id, version: 1, active: true }, actor), /changed/);
  const enabled = await setDispatchLearningRule(db, { ruleId: rule.id, version: 2, active: true, mode: 'review' }, actor);
  assert.equal(enabled.version, 3);
  await assert.rejects(assertDispatchLearningCurrent(db, [{ ...ready, appliedLearningRules: [{ ...preview.applied[0], version: 3 }] }]), /changed/);
});

async function evaluator(db, orders = [order], writesEnabled = false) {
  const seen = [];
  let posts = 0;
  const processing = await applicationModule('src/lib/dispatch-processing.js', {
    listDispatchTransactions: async () => [], getDispatchTransaction: async () => null,
    lookupCandidatesForLine: async source => { seen.push(source); return { orders, jobCards: [], jobEntries: [] }; },
    findFmsEntries: async () => [], checkDispatchDuplicate: async () => null,
    appendDispatchAudit: async () => {}, dispatchWritesEnabled: () => writesEnabled,
    recordDispatchPayloads: async () => { posts++; throw Error('Unexpected ERP write'); },
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  return { evaluate: id => processing.evaluateDispatchLine(db, id, { autoPost: false }), post: id => processing.postDispatchLine(db, id), seen, posts: () => posts };
}

test('the real evaluator matches a learned product to a NEW live JC without changing original invoice data', async () => {
  const { db, example, future } = setup(); await teach(db, example);
  const { evaluate } = await evaluator(db, [{ ...order, jobCardNo: 2222, id: 22 }]);
  const result = await evaluate(future._id);
  assert.equal(result.processingState, 'READY_TO_POST');
  assert.equal(result.automaticMatch.jobCardNo, 2222);
  assert.equal(result.proposedPayloads[0].dispatchOrderId, 22);
  assert.equal(result.appliedLearningRules.length, 1);
  assert.equal(result.description, 'PBC BOX'); assert.equal(result.itemName, 'PRINTED BOX');
  assert.equal(result.quantity, 100); assert.equal(result.partyName, base.partyName);
  assert.ok(!result.jobReference, 'Learned mappings must not become printed source evidence');
});

test('review-mode learnings produce suggestions while keeping the missing-JC item held', async () => {
  const { db, example, future } = setup(); await teach(db, example, { mode: 'review' });
  const { evaluate } = await evaluator(db);
  const result = await evaluate(future._id);
  assert.equal(result.processingState, 'REVIEW_REQUIRED');
  assert.equal(result.automaticMatch, null);
  assert.equal(result.suggestedMatch.jobCardNo, 1118);
  assert.ok(result.flags.some(flag => flag.code === 'learned_rule_review' && flag.severity === 'block'));
});

test('ambiguous live orders and excess quantity cannot auto-post via learned product aliases', async () => {
  for (const orders of [[order, { ...order, id: 22, jobCardNo: 2222 }], [{ ...order, pendingQty: '99' }], []]) {
    const { db, example, future } = setup(); await teach(db, example);
    const { evaluate } = await evaluator(db, orders);
    const result = await evaluate(future._id);
    assert.equal(result.processingState, 'REVIEW_REQUIRED');
    assert.equal(result.automaticMatch, null);
  }
});

test('conflicting learned products stay held, and manual assignment bypasses learning suggestions', async () => {
  const { db, example, future } = setup(); await teach(db, example);
  const extra = { ...db.state.dispatch_learning_rules[0], _id: 'other', sourceText: 'PRINTED BOX', targetItemName: 'OTHER CARTON' };
  db.state.dispatch_learning_rules.push(extra);
  const { evaluate } = await evaluator(db);
  const held = await evaluate(future._id);
  assert.equal(held.processingState, 'REVIEW_REQUIRED');
  assert.ok(held.flags.some(flag => flag.code === 'learned_rule_conflict'));
  future.overrides = { values: { jobCardNo: '1118', orderId: 12 } };
  const confirmed = await evaluate(future._id);
  assert.equal(confirmed.processingState, 'READY_TO_POST');
  assert.deepEqual(confirmed.appliedLearningRules, []);
});

test('alternate JC labels reach the real ERP candidate lookup without becoming source JOB values', async () => {
  const { db, example, future } = setup(); example.description = 'Production Ref: 1118';
  await teach(db, example, { kind: 'job_label', sourceText: 'Production Ref' });
  future.description = 'PREMIUM BOTTLE CARTON\nProduction Ref: 2222';
  const { evaluate, seen } = await evaluator(db, [{ ...order, jobCardNo: 2222, id: 22 }]);
  const result = await evaluate(future._id);
  assert.equal(seen[0].jobCardNo, 2222);
  assert.equal(result.processingState, 'READY_TO_POST');
  assert.equal(result.proposedPayloads[0].jobCardNo, 2222);
  assert.ok(!result.jobReference);
});

test('the real writer rejects a ready item after its learning was disabled, before any intent or ERP request', async () => {
  const { db, example, future } = setup(); const rule = await teach(db, example);
  const worker = await evaluator(db, [order], true);
  assert.equal((await worker.evaluate(future._id)).processingState, 'READY_TO_POST');
  await setDispatchLearningRule(db, { ruleId: rule.id, version: 1, active: false }, actor);
  await assert.rejects(worker.post(future._id), /changed or was disabled/);
  assert.equal(worker.posts(), 0);
  assert.equal(future.attemptId, undefined);
  assert.equal(future.processingState, 'READY_TO_POST');
});
