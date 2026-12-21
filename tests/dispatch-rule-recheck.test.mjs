import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { recheckClientRules } from '../src/lib/dispatch-rule-recheck.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { listPostingRules, setPostingRule, postingCapacity } from '../src/lib/dispatch-posting-rules.mjs';

const oid = n => new ObjectId(n.toString(16).padStart(24, '0'));
const row = (n, patch = {}) => ({ _id: oid(n), companyKey: 'company', partyName: 'Client',
  processingState: 'REVIEW_REQUIRED', sourcePresent: true, syncMode: 'LIVE', voucherTypeName: 'Delivery Challan', ...patch });
const actor = { type: 'user', userId: 'reviewer' };
function fixture(rows) {
  const matches = (row, query) => Object.entries(query).every(([key, value]) => {
    const actual = row[key];
    if (value instanceof ObjectId) return String(actual) === String(value);
    if (value instanceof RegExp) return value.test(String(actual || ''));
    if (value && typeof value === 'object') return Object.entries(value).every(([op, expected]) => {
      if (op === '$in') return expected.includes(actual);
      if (op === '$nin') return !expected.includes(actual);
      if (op === '$lte') return String(actual) <= String(expected);
      if (op === '$gt') return String(actual) > String(expected);
      if (op === '$not') return !expected.test(String(actual || ''));
      throw Error(`Unexpected query operator ${op}`);
    });
    return actual === value;
  });
  const collection = {
    findOne: async query => rows.find(row => matches(row, query)),
    find(query) {
      let result = rows.filter(row => matches(row, query));
      return {
        sort(spec) { result.sort((a, b) => String(a._id).localeCompare(String(b._id)) * spec._id); return this; },
        limit(n) { result = result.slice(0, n); return this; },
        async toArray() { return result; },
      };
    },
  };
  return { collection: () => collection };
}

test('rechecks the complete client scope across batches, excluding other companies, buyers and completed items', async () => {
  const rows = [row(1), row(2), row(3), row(4), row(5, { partyName: 'Client Other' }),
    row(6, { companyKey: 'other' }), row(7, { processingState: 'POSTED' }), row(8, { quantityRole: 'charge_only' })];
  const db = fixture(rows), seen = [];
  const io = { prepare: async () => {}, evaluate: async (_db, id, options) => {
    assert.equal(options.autoPost, false); assert.equal(options.actor, actor);
    seen.push(String(id)); return { processingState: 'POSTED' };
  } };
  const first = await recheckClientRules(db, { id: String(oid(1)) }, actor, io);
  assert.equal(first.done, false);
  const second = await recheckClientRules(db, { id: String(oid(1)), after: first.after, through: first.through }, actor, io);
  assert.equal(second.done, true);
  assert.deepEqual(seen, [1, 2, 3, 4].map(n => String(oid(n))));
});

test('skips uncertain writes, removed sources and revisions without calling the posting path', async () => {
  const rows = [row(1, { attemptId: 'unknown' }), row(2, { processingState: 'VERIFICATION_REQUIRED' }),
    row(3, { sourcePresent: false }), row(4, { erpTransactionId: 42 }),
    row(5, { processingState: 'SOURCE_CHANGED_AFTER_POST' })];
  const db = fixture(rows);
  const io = { prepare: async () => assert.fail('must not prepare'), evaluate: async () => assert.fail('must not evaluate') };
  const first = await recheckClientRules(db, { id: String(oid(1)) }, actor, io);
  const second = await recheckClientRules(db, { id: String(oid(1)), after: first.after, through: first.through }, actor, io);
  assert.equal([...first.results, ...second.results].filter(item => item.skipped).length, 5);
});

test('one failed item does not prevent remaining items from being checked', async () => {
  const db = fixture([row(1), row(2)]);
  const batch = await recheckClientRules(db, { id: String(oid(1)) }, actor, {
    prepare: async (_db, id) => { if (String(id) === String(oid(1))) throw Error('Allocation needs review'); },
    evaluate: async () => ({ processingState: 'READY_TO_POST' }),
  });
  assert.deepEqual(batch.results.map(item => item.state), ['ERROR', 'READY_TO_POST']);
  assert.equal(batch.results[0].error, 'Allocation needs review');
});

test('missing client scope is rejected before processing', async () => {
  await assert.rejects(recheckClientRules(fixture([row(1, { partyName: '' })]), { id: String(oid(1)) }, actor, {}),
    /needs a company and client/);
});

test('live recheck explicitly posts only its checked item after evaluation and retains version checks', async () => {
  const db = fixture([row(1), row(2)]), posted = [];
  const result = await recheckClientRules(db, { id: String(oid(1)) }, actor, {
    writesEnabled: true, prepare: async () => {},
    evaluate: async (_db, _id, options) => {
      assert.equal(options.autoPost, false);
      return { processingState: 'READY_TO_POST', version: 5, syncMode: 'LIVE', reportOnly: false };
    },
    post: async (_db, id, options) => {
      assert.deepEqual(options, { actor, expectedVersion: 5, manualPost: true });
      posted.push(String(id));
      return { processingState: 'POSTED', syncMode: 'LIVE', reportOnly: false };
    },
  });
  assert.deepEqual(posted, [String(oid(1)), String(oid(2))]);
  assert.deepEqual(result.results.map(row => row.state), ['POSTED', 'POSTED']);
});

test('report-only and disabled-write rechecks expose restrictions and alias failures without posting', async () => {
  for (const writesEnabled of [false, true]) {
    const db = fixture([row(1, { reportOnly: true })]);
    const result = await recheckClientRules(db, { id: String(oid(1)) }, actor, {
      writesEnabled, prepare: async () => {}, post: async () => assert.fail('must not post'),
      evaluate: async () => ({ processingState: 'READY_TO_POST', reportOnly: true, syncMode: 'LIVE', clientAliasEvidence: { status: 'unavailable' },
        flags: [{ severity: 'block', reason: 'Buyer needs verification' }] }),
    });
    assert.equal(result.results[0].reportOnly, true);
    assert.equal(result.results[0].aliasesUnavailable, true);
    assert.deepEqual(result.results[0].blockers, ['Buyer needs verification']);
  }
  const result = await recheckClientRules(fixture([row(1)]), { id: String(oid(1)) }, actor, {
    writesEnabled: false, prepare: async () => {}, post: async () => assert.fail('must not post'),
    evaluate: async () => ({ processingState: 'READY_TO_POST' }),
  });
  assert.equal(result.results[0].state, 'READY_TO_POST');
});

test('a live item that becomes report-only during evaluation cannot use the explicit posting action', async () => {
  const result = await recheckClientRules(fixture([row(1)]), { id: String(oid(1)) }, actor, {
    writesEnabled: true, prepare: async () => {}, post: async () => assert.fail('must not post'),
    evaluate: async () => ({ processingState: 'READY_TO_POST', reportOnly: true, syncMode: 'LIVE' }),
  });
  assert.equal(result.results[0].state, 'READY_TO_POST');
  assert.equal(result.results[0].reportOnly, true);
});

test('new-rule click finishes all delivery batches before an older-ID invoice and excludes later uploads', async () => {
  const rows = [row(1, { voucherTypeName: 'GST SALE' }), row(2), row(3), row(4), row(5)];
  const db = fixture(rows), posted = [];
  const io = { writesEnabled: true, prepare: async () => {},
    evaluate: async (_db, id, options) => {
      assert.equal(options.strictDocument, true);
      if (String(id) === String(oid(1))) assert.deepEqual(posted, [2, 3, 4, 5]);
      return { processingState: 'READY_TO_POST', version: 2, syncMode: 'LIVE' };
    },
    post: async (_db, id) => {
      const current = rows.find(row => String(row._id) === String(id));
      current.processingState = 'POSTED'; posted.push(parseInt(String(id), 16));
      return { ...current };
    },
  };
  let cursor = { phase: 'deliveries' }, batches = 0;
  for (;;) {
    assert.ok(++batches <= 5, 'cursor must finish after bounded delivery and invoice passes');
    const batch = await recheckClientRules(db, { id: String(oid(1)), ...cursor }, actor, io);
    if (batches === 1) rows.push(row(6));
    if (batch.done) break;
    cursor = { phase: batch.phase, after: batch.after, through: batch.through };
  }
  assert.deepEqual(posted, [2, 3, 4, 5, 1]);
  assert.equal(rows.at(-1).processingState, 'REVIEW_REQUIRED');
});

test('a client with no pending deliveries advances to invoices without looping', async () => {
  const db = fixture([row(1, { voucherTypeName: 'GST SALE' })]);
  const io = { prepare: async () => {}, evaluate: async () => ({ processingState: 'REVIEW_REQUIRED' }) };
  const first = await recheckClientRules(db, { id: String(oid(1)), phase: 'deliveries' }, actor, io);
  assert.equal(first.phase, 'invoices'); assert.equal(first.after, undefined); assert.equal(first.done, false);
  const second = await recheckClientRules(db, { id: String(oid(1)), through: first.through, phase: first.phase }, actor, io);
  assert.equal(second.done, true); assert.equal(second.results.length, 1);
});

test('an MCP-saved tolerance takes effect on the next click without code changes and remains cumulative', async () => {
  const rows = [row(1, { quantity: 105 }), row(2, { quantity: 1 })];
  const lines = fixture(rows), rules = memorySaveDb(), ledger = [];
  const mutableLines = memorySaveDb({ dispatch_lines: rows });
  const db = { collection: name => name === 'dispatch_lines'
    ? { ...lines.collection(name), updateMany: mutableLines.collection(name).updateMany }
    : rules.collection(name) };
  const order = () => ({ id: 42, partyName: 'Client', itemName: 'Book', jobCardNo: 42, orderQty: 100,
    pendingQty: Math.max(0, 100 - ledger.reduce((sum, tx) => sum + tx.effectiveQty, 0)) });
  const io = { writesEnabled: true, prepare: async () => {},
    evaluate: async (_db, id) => {
      const current = rows.find(row => String(row._id) === String(id));
      try {
        postingCapacity(current, order(), current.quantity, await listPostingRules(db, { companyKey: current.companyKey }), ledger);
        return { ...current, processingState: 'READY_TO_POST', version: 1 };
      } catch (error) { return { ...current, flags: [{ severity: 'block', reason: error.message }] }; }
    },
    post: async (_db, id) => {
      const current = rows.find(row => String(row._id) === String(id));
      postingCapacity(current, order(), current.quantity, await listPostingRules(db, { companyKey: current.companyKey }), ledger);
      ledger.push({ id: ledger.length + 1, dispatchOrderId: 42, effectiveQty: current.quantity });
      return { ...current, processingState: 'POSTED' };
    },
  };
  const before = await recheckClientRules(db, { id: String(oid(1)), phase: 'deliveries' }, actor, io);
  assert.equal(before.results[0].state, 'REVIEW_REQUIRED');
  assert.match(before.results[0].blockers[0], /allowed 100/);
  ledger.length = 0;
  await setPostingRule(db, { companyKey: 'company', partyName: 'Client', tolerancePercent: 5,
    active: true, version: 0, note: 'User taught Claude a 5% cumulative client tolerance.' }, { type: 'mcp', userId: 'claude-operator' });
  const after = await recheckClientRules(db, { id: String(oid(1)), phase: 'deliveries' }, actor, io);
  assert.deepEqual(after.results.map(result => result.state), ['POSTED', 'REVIEW_REQUIRED']);
  assert.match(after.results[1].blockers[0], /projected 106; allowed 105/);
  assert.equal(ledger.reduce((sum, tx) => sum + tx.effectiveQty, 0), 105);
});
