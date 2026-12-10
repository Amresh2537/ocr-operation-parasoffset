import test from 'node:test';
import assert from 'node:assert/strict';
import { automaticDispatchFilter, automaticDispatchHistoryStages } from '../src/lib/dispatch-automatic-posting.mjs';
import { dispatchListQuery } from '../src/lib/dispatch-entry-list.mjs';
import { dispatchPostingProvenance } from '../src/lib/dispatch-payload-contract.mjs';
import { dispatchEntryPagePipeline } from '../src/lib/dispatch-entry-page.mjs';
import { dispatchRegisterCountsPipeline } from '../src/lib/dispatch-register-analytics.mjs';

const field = (row, path) => path.split('.').reduce((value, key) => value?.[key], row);
function expression(value, row, variables = {}) {
  if (typeof value === 'string' && value.startsWith('$$')) {
    const [name, ...path] = value.slice(2).split('.');
    return path.length ? field(variables[name], path.join('.')) : variables[name];
  }
  if (typeof value === 'string' && value.startsWith('$')) return field(row, value.slice(1));
  if (Array.isArray(value)) return value.map(item => expression(item, row, variables));
  if (!value || typeof value !== 'object') return value;
  const [op, args] = Object.entries(value)[0];
  if (op === '$eq') { const [a, b] = expression(args, row, variables); return a === b; }
  if (op === '$in') { const [item, values] = expression(args, row, variables); return values.includes(item); }
  if (op === '$and') return expression(args, row, variables).every(Boolean);
  if (op === '$ifNull') { const [a, b] = expression(args, row, variables); return a ?? b; }
  if (op === '$map') return expression(args.input, row, variables).map(item => expression(args.in, row, { ...variables, [args.as]: item }));
  if (op === '$anyElementTrue') return expression(args[0], row, variables).some(Boolean);
  throw Error(`Unexpected expression ${op}`);
}
// Evaluate the Mongo query operators used by this filter against fixture rows.
function matches(row, query) {
  return Object.entries(query).every(([key, expected]) => {
    if (key === '$and') return expected.every(part => matches(row, part));
    if (key === '$or') return expected.some(part => matches(row, part));
    if (key === '$nor') return !expected.some(part => matches(row, part));
    if (key === '$expr') return expression(expected, row);
    const value = field(row, key);
    if (expected && typeof expected === 'object') return Object.entries(expected).every(([op, operand]) => {
      if (op === '$in') return operand.some(item => item === value || item === null && value == null);
      if (op === '$nin') return !operand.includes(value);
      if (op === '$ne') return operand === null ? value != null : value !== operand;
      if (op === '$type') return typeof value === operand;
      if (op === '$elemMatch') return Array.isArray(value) && value.some(item => matches(item, operand));
      throw Error(`Unexpected operator ${op}`);
    });
    return value === expected;
  });
}
const fixture = () => ({ processingState: 'POSTED', attemptId: 'write-1', erpTransactionId: 456, verifiedAt: new Date(),
  postingProvenance: { actorType: 'received-push', initiatedByType: 'automatic-received', attemptId: 'write-1', at: new Date() },
  events: [{ state: 'POSTING', actor: { type: 'received-push' } }, { state: 'POSTED', actor: { type: 'received-push' } }] });

test('only confirmed automatic writes count; automatic matching or discovery of an existing ERP row does not', () => {
  const filter = automaticDispatchFilter();
  assert.equal(matches(fixture(), filter), true);
  for (const processingState of ['UNPROCESSED', 'READY_TO_POST', 'POSTING', 'VERIFICATION_REQUIRED', 'REVIEW_REQUIRED'])
    assert.equal(matches({ ...fixture(), processingState }, filter), false);
  for (const change of [{ postingProvenance: null }, { verifiedAt: null }, { erpTransactionId: null }, { attemptId: 'another-attempt' }, { events: [] }])
    assert.equal(matches({ ...fixture(), ...change }, filter), false);
  assert.equal(matches({ ...fixture(), processingState: 'ALREADY_RECORDED' }, filter), true, 'a verified retry of the same actual automatic attempt is included');
  assert.equal(matches({ processingState: 'ALREADY_RECORDED', automaticMatch: { jobCardNo: 1279 }, erpTransactionId: 456 }, filter), false);
});

test('manual saves, manually started runs, MCP, unknown history and manual intervention before automatic posting are excluded', () => {
  const filter = automaticDispatchFilter();
  for (const actorType of ['user', 'mcp', 'system', 'unknown']) {
    const row = fixture(); row.postingProvenance.actorType = actorType;
    assert.equal(matches(row, filter), false, actorType);
  }
  for (const initiatedByType of ['received-push', 'user', 'mcp', undefined]) {
    const row = fixture(); row.postingProvenance.initiatedByType = initiatedByType;
    assert.equal(matches(row, filter), false);
  }
  for (const change of [
    { manualSubmission: { status: 'VERIFIED' } }, { entryEdit: { status: 'VERIFIED' } },
    { overrides: { by: { type: 'user' }, values: { jobCardNo: '1279' } } },
    { overrides: { values: { jobCardNo: '1279' } } },
    { overrideHistory: [{ by: { type: 'user' } }], overrides: { by: { type: 'automatic-ai-review' } } },
    { sourceReviewApproval: { actor: { type: 'user' } } }, { postingApproval: { actor: { type: 'mcp' } } },
    { amendment: { actor: { type: 'user' } } },
    { billingAllocationHistory: [{ actor: { type: 'user' } }] },
    { invoiceQuantityRole: { actor: { type: 'user' } } },
    { invoiceBilling: { actor: { type: 'user' } } },
    { events: [...fixture().events, { state: 'MANUAL_REVIEW_APPROVED', actor: { type: 'user' } }] },
  ]) assert.equal(matches({ ...fixture(), ...change }, filter), false, JSON.stringify(change));
});

test('AI and company-authorized automatic source approval do not become manual just because they record the policy owner', () => {
  const row = fixture(); row.postingProvenance.actorType = 'automatic-ai-review'; row.postingProvenance.actorId = 'policy-owner';
  row.overrides = { by: { type: 'automatic-ai-review', userId: 'policy-owner' } };
  row.postingApproval = { actor: { type: 'automatic-source-approval', userId: 'policy-owner' } };
  assert.equal(matches(row, automaticDispatchFilter()), true);
});

test('automatic list query applies filtering before pagination/counting and preserves search, date and buyer filters', () => {
  const query = dispatchListQuery(new URLSearchParams('posting=automatic&state=COMPLETED&showSuccessful=1&job=1279&client=Dreamland&from=2026-12-01&page=2'));
  assert.ok(query.filter.$and.some(part => JSON.stringify(part) === JSON.stringify(automaticDispatchFilter())));
  assert.deepEqual(query.sort, { verifiedAt: -1, _id: -1 });
  assert.equal(query.page, 2);
  assert.ok(query.filter.$and.some(part => part.partyName));
  assert.ok(query.filter.$and.some(part => part.voucherDate?.$gte === '2026-12-01'));
  assert.throws(() => dispatchListQuery(new URLSearchParams('posting=anything')), /posting method/);
  assert.equal(dispatchListQuery(new URLSearchParams()).sort.voucherDate, -1);
});

test('posting provenance retains the queue initiator so automatic and manually started runs stay distinguishable', () => {
  const automatic = dispatchPostingProvenance({}, { type: 'received-push', initiatedByType: 'automatic-received' }, 'attempt');
  const manual = dispatchPostingProvenance({}, { type: 'received-push', initiatedByType: 'received-push' }, 'attempt');
  assert.equal(automatic.initiatedByType, 'automatic-received');
  assert.equal(manual.initiatedByType, 'received-push');
});

const historical = () => ({ processingState: 'POSTED', attemptId: 'old-write', erpTransactionId: 3316, verifiedAt: new Date(),
  events: ['POSTING', 'POSTED'].map(state => ({ state, attemptId: 'old-write', actor: { type: 'received-push', runId: 'old-run' } })) });

test('historical successful queue postings are visible without newly added provenance or initiatedByType fields', () => {
  assert.equal(matches(historical(), automaticDispatchFilter()), true);
  const row = historical(); row.postingProvenance = { actorType: 'received-push', attemptId: 'old-write' };
  assert.equal(matches(row, automaticDispatchFilter()), true);
  assert.equal(matches({ ...row, processingState: 'ALREADY_RECORDED' }, automaticDispatchFilter()), true);
});

test('historical evidence must prove both write and success on the same attempt and cannot hide manual work', () => {
  for (const change of [
    { events: [historical().events[0]] }, { events: [historical().events[1]] },
    { attemptId: 'different-write' },
    { events: [historical().events[0], { ...historical().events[1], attemptId: 'another-write' }] },
    { postingProvenance: { actorType: 'user' } },
    { postingProvenance: { actorType: 'received-push', initiatedByType: 'user' } },
    { overrides: { by: { type: 'user' } } },
    { events: [...historical().events, { state: 'MANUAL_REVIEW_APPROVED', actor: { type: 'user' } }] },
  ]) assert.equal(matches({ ...historical(), ...change }, automaticDispatchFilter()), false, JSON.stringify(change));
});

test('retained run history excludes manual runs before list pagination and all counts, without changing ordinary lists', () => {
  const params = new URLSearchParams('posting=automatic');
  const stages = automaticDispatchHistoryStages(params);
  assert.equal(stages[0].$lookup.from, 'dispatch_push_runs');
  assert.ok(stages[0].$lookup.pipeline[0].$match['actor.type'].$nin.includes('automatic-received'));
  assert.deepEqual(stages[1], { $match: { '_automaticPostingRuns.0': { $exists: false } } });
  const query = dispatchListQuery(params);
  const page = dispatchEntryPagePipeline({ ...query, projection: { voucherNumber: 1 }, historyStages: stages });
  assert.ok(page.findIndex(stage => stage.$lookup?.from === 'dispatch_push_runs') < page.findIndex(stage => '$skip' in stage));
  const counts = dispatchRegisterCountsPipeline(query.filter, stages);
  assert.ok(counts.findIndex(stage => stage.$lookup) < counts.findIndex(stage => stage.$group));
  assert.deepEqual(automaticDispatchHistoryStages(new URLSearchParams()), []);
});
