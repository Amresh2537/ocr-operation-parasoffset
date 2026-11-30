import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { runDispatchAiReview, validateDispatchAiCorrections } from '../src/lib/dispatch-ai-review.mjs';
import { dispatchAiPostingAllowed, setDispatchAiPolicy } from '../src/lib/dispatch-ai-policy.mjs';

const hold = () => ({ decision: 'hold', confidence: 99, explanation: 'Quantity needs explicit user approval.',
  corrections: { jobCardNo: null, serialReference: null, orderId: null, linkedDnNos: null }, evidence: [] });
function setup(changes = {}) {
  const row = { _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'guid', voucherNumber: 'INV1', voucherTypeName: 'GST SALE',
    voucherDate: '2026-11-30', sourcePresent: true, sourceFingerprint: 'source1', processingState: 'REVIEW_REQUIRED', version: 1,
    jobReference: '900', serialReference: '100', quantity: 10, partyName: 'Client', itemName: 'Book', flags: [], attemptId: null, erpTransactionId: null, ...changes };
  const policy = { _id: 'ai-fallback', companyKey: 'paras', provider: 'anthropic', enabled: true, generation: 'one', autoPost: true,
    enabledBy: 'owner', dailyLimit: 20, minConfidence: 98, maxPerRun: 1 };
  const db = memorySaveDb({ dispatch_lines: [row], dispatch_settings: [policy] });
  let calls = 0, corrections = 0, posts = 0;
  const context = { sourceText: 'Book\nJ/C 901\nS.No 101', orders: [{ id: 1, jobCardNo: 901, partyName: 'Client' }], input: { source: { quantity: 10 }, standingInstructions: [] } };
  const io = {
    connection: async () => ({ provider: 'anthropic', model: 'test-claude' }), context: async () => context,
    generate: async () => { calls++; return hold(); },
    correct: async (current, values) => { corrections++; current.overrides = { values }; current.processingState = 'READY_TO_POST'; current.version++; return current; },
    recheck: async current => { current.processingState = 'READY_TO_POST'; current.version++; return current; },
    post: async (current, actor) => { assert.equal(await dispatchAiPostingAllowed(db, current, actor), true); posts++; current.processingState = 'POSTED'; return current; },
  };
  return { db, row, policy, context, io, counts: () => ({ calls, corrections, posts }) };
}

test('fallback is opt-in, uses Claude and never calls a provider while disabled or for the wrong company', async () => {
  const f = setup(); f.policy.enabled = false;
  assert.equal((await runDispatchAiReview(f.db, f.io)).status, 'OFF');
  assert.equal(f.counts().calls, 0);
  f.policy.enabled = true;
  assert.equal((await runDispatchAiReview(f.db, { ...f.io, companyKey: 'another' })).status, 'OFF');
  assert.equal((await runDispatchAiReview(f.db, { ...f.io, connection: async () => ({ provider: 'openai' }) })).status, 'UNAVAILABLE');
});

test('AI recheck can post a newly verified item with its own fresh authorization, without enabling the general queue', async () => {
  const f = setup();
  f.io.generate = async () => ({ ...hold(), decision: 'recheck', explanation: 'Live ERP now provides an exact match.' });
  const result = await runDispatchAiReview(f.db, f.io);
  assert.equal(result.posted, 1);
  assert.equal(f.counts().posts, 1);
  assert.equal(f.db.state.dispatch_ai_reviews[0].status, 'POSTED');
  assert.equal(f.row.quantity, 10);
  assert.equal(f.db.state.dispatch_settings.some(row => row._id === 'received-automation'), false);
});

test('identical held inputs and uncertain provider failures never trigger repeat paid calls', async () => {
  for (const fail of [false, true]) {
    const f = setup(); let count = 0;
    f.io.generate = async () => { count++; if (fail) throw Error('Provider error with secret header'); return hold(); };
    await runDispatchAiReview(f.db, f.io);
    await runDispatchAiReview(f.db, f.io);
    assert.equal(count, 1);
    assert.equal(f.counts().posts, 0);
    assert.equal(f.counts().corrections, 0);
    assert.doesNotMatch(JSON.stringify(f.db.state.dispatch_ai_reviews), /secret header/);
  }
});

test('concurrent workers claim an input once and reserve at most one paid call', async () => {
  const f = setup();
  await Promise.all([runDispatchAiReview(f.db, f.io), runDispatchAiReview(f.db, f.io)]);
  assert.equal(f.counts().calls, 1);
  assert.equal(f.db.state.dispatch_ai_daily_usage[0].used, 1);
});

test('a daily call limit prevents new requests but keeps previously held entries available', async () => {
  const f = setup(); f.policy.dailyLimit = 1;
  await runDispatchAiReview(f.db, f.io);
  f.row.sourceFingerprint = 'changed';
  assert.equal((await runDispatchAiReview(f.db, f.io)).status, 'LIMIT');
  assert.equal(f.counts().calls, 1);
  assert.equal(f.row.processingState, 'REVIEW_REQUIRED');
});

test('stopping the policy or changing source during Claude review prevents all corrections and writes', async () => {
  for (const change of [f => { f.policy.enabled = false; }, f => { f.row.version++; }, f => { f.row.quantity++; }]) {
    const f = setup();
    f.io.generate = async () => { change(f); return { ...hold(), decision: 'recheck' }; };
    await runDispatchAiReview(f.db, f.io);
    assert.equal(f.counts().posts, 0);
    assert.equal(f.counts().corrections, 0);
  }
});

test('attempted, source-held, cancelled, completed and nonphysical records cannot be automatically changed', async () => {
  for (const changes of [{ attemptId: 'unknown-write' }, { reviewHold: { reason: 'Review original' } }, { erpTransactionId: 1 },
    { processingState: 'VERIFICATION_REQUIRED' }, { processingState: 'POSTED' }, { sourcePresent: false }, { quantityRole: 'charge_only' }]) {
    const f = setup(changes);
    await runDispatchAiReview(f.db, f.io);
    assert.equal(f.counts().calls, 0);
  }
});

test('reference corrections need exact source quotations and current ERP order/customer evidence', () => {
  const f = setup();
  const decision = { ...hold(), decision: 'correct', corrections: { jobCardNo: '901', serialReference: '101', orderId: 1, linkedDnNos: null },
    evidence: [{ field: 'jobCardNo', quote: 'J/C 901' }, { field: 'serialReference', quote: 'S.No 101' }] };
  assert.deepEqual(validateDispatchAiCorrections(f.row, f.context, decision).values, { jobCardNo: '901', serialReference: '101', orderId: 1 });
  assert.throws(() => validateDispatchAiCorrections(f.row, f.context, { ...decision, evidence: [] }), /quotation/);
  assert.throws(() => validateDispatchAiCorrections(f.row, { ...f.context, sourceText: 'Invoice 901 and unit 101' }, { ...decision,
    evidence: [{ field: 'jobCardNo', quote: 'Invoice 901' }, { field: 'serialReference', quote: 'unit 101' }] }), /label/);
  assert.throws(() => validateDispatchAiCorrections(f.row, { ...f.context, orders: [{ id: 1, jobCardNo: 901, partyName: 'Wrong Buyer' }] }, decision), /customer/);
  assert.throws(() => validateDispatchAiCorrections(f.row, f.context, { ...decision, corrections: { ...decision.corrections, quantity: 9 } }));
  assert.equal(validateDispatchAiCorrections(f.row, { ...f.context, truncated: true }, decision).decision, 'hold');
  assert.equal(validateDispatchAiCorrections(f.row, f.context, { ...decision, confidence: 94 }).decision, 'hold');
});

test('fallback settings are versioned; disabling revokes the previous generation without changing dispatch automation', async t => {
  const old = process.env.TALLY_COMPANY_NAME; process.env.TALLY_COMPANY_NAME = 'PARAS';
  t.after(() => { if (old === undefined) delete process.env.TALLY_COMPANY_NAME; else process.env.TALLY_COMPANY_NAME = old; });
  const db = memorySaveDb(); const actor = { type: 'mcp', userId: 'owner' };
  const first = await setDispatchAiPolicy(db, { enabled: true, autoPost: true, dailyLimit: 20, version: 0 }, actor);
  const second = await setDispatchAiPolicy(db, { enabled: false, autoPost: false, dailyLimit: 20, version: 1 }, actor);
  assert.notEqual(first.generation, second.generation);
  assert.equal(second.version, 2);
  await assert.rejects(setDispatchAiPolicy(db, { enabled: true, version: 0 }, actor), /latest settings/);
  assert.equal(db.state.dispatch_settings.length, 1);
});
