import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { processAutomaticGroup, automaticSourceBlock } from '../src/lib/automatic-group.mjs';
import { erpGroupKey } from '../src/lib/erp-groups.mjs';
import { rowIssues, unresolvedIssues } from '../src/lib/review-issues.mjs';
import { saveBlock } from '../src/lib/save-eligibility.mjs';
import { createSaveQueue } from '../src/lib/save-queue.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

function row(changes = {}) {
  return { _id: new ObjectId(), fileId: 'file-one', fileName: 'register.pdf', page: 1, sourceRow: 'Row 1', status: 'PENDING_REVIEW',
    jobNumber: 306, jobName: 'Dinosaur World', clientName: 'Publisher', sourceGroup: 'post', sourceMachineName: 'Laminator', processType: 'AUTO LAMINATION',
    quantity: 10, workDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()),
    rawHeaderText: 'Machine register Night', extractionConfidence: 96, documentComplete: true,
    autoReadiness: { suggestedJobCardNumber: 306 }, updatedAt: new Date('2026-10-01'), ...changes };
}
function setup(rows) {
  const db = memorySaveDb({ entries: rows });
  const reads = [], calls = [];
  const card = { jobCardNumber: 306, cardKey: 'jc-306', jobName: 'Dinosaur World', names: ['Dinosaur World'], clientName: 'Publisher', references: [], closed: false };
  const operation = { operationId: 10, jobCardNumber: 306, operationName: 'AUTO LAMINATION', pendingQty: 100, machineId: 12, machineName: 'AUTO LAMINATION', jobName: 'Dinosaur World' };
  const queue = createSaveQueue({ db, actor: 'reviewer', recordSkipped: async () => {}, save: async id => {
    calls.push(id); const entry = rows.find(row => String(row._id) === id);
    assert.equal(saveBlock(entry, { queueJobId: entry.saveQueue.jobId }), null);
    assert.equal(unresolvedIssues(entry, rowIssues(entry), Date.now() + 600000).length, 0);
    entry.status = 'SAVED'; entry.completionId = calls.length;
    return { status: 'SAVED', completionId: calls.length };
  } });
  const deps = { db, queue, key: erpGroupKey(rows[0]), actor: { id: 'reviewer', name: 'Reviewer' },
    read: async path => { reads.push(path); return { code: 200, body: path.includes('machines') ? [{ id: 12, name: 'AUTO LAMINATION' }] : [operation] }; },
    discover: async () => ({ autoSelected: true, suggested: card, cards: [card] }), skillsFor: async () => ({}),
    scopeOperations: operations => operations, mapCandidates: (operations, machines) => ({ operations, machines }),
    assess: async (source, options) => { assert.equal(options.freshOperations, true); assert.equal(options.confirmJobNumberMatch, true); return { canonical: { ...source, actualMachineName: 'AUTO LAMINATION', jobNumberMatchRequired: true }, warnings: [], selectedCard: card }; },
    semanticKey: source => JSON.stringify([source.jobNumber, source.quantity, source.workDate, source.shift]),
  };
  return { db, deps, reads, calls, queue, card };
}

test('automatic mixed group preserves Night, stamps validated alias/number evidence and saves only valid documents', async () => {
  const rows = [row(), row({ quantity: '?' }), row({ quantity: 20, sourceRow: 'Row 3' })];
  const x = setup(rows);
  const result = await processAutomaticGroup(x.deps);
  assert.equal(result.queued, 2); assert.equal(result.summary.failed, 1);
  assert.equal(result.results.find(result => result.status === 'BLOCKED').fileName, 'register.pdf');
  assert.equal(x.reads.length, 2, 'Shared machines and operation lookups are cached within the group');
  assert.ok(x.reads.includes('/api/machines'));
  assert.ok(!x.reads.includes('/api/schedule/machines'));
  assert.equal(rows[0].shift, 'Night'); assert.equal(rows[0].sourceReviewApproval.method, 'deterministic_auto_match');
  await x.queue.drain(); assert.equal(x.calls.length, 2);
  const retry = await processAutomaticGroup(x.deps);
  assert.equal(retry.queued, 0); assert.equal(retry.summary.alreadySaved, 2); assert.equal(x.calls.length, 2);
});

test('unmatched machine and ambiguous job/item mappings require review without enqueue', async () => {
  for (const change of ['machine', 'card', 'operation']) {
    const rows = [row()]; const x = setup(rows);
    if (change === 'machine') x.deps.read = async path => ({ code: 200, body: path.includes('machines') ? [{ id: 7, name: 'PRINTING' }] : [] });
    if (change === 'card') x.deps.discover = async () => ({ autoSelected: false, suggested: x.card, cards: [x.card] });
    if (change === 'operation') x.deps.mapCandidates = () => ({ operations: [], machines: [{ id: 12, name: 'AUTO LAMINATION' }] });
    const result = await processAutomaticGroup(x.deps);
    assert.equal(result.queued, 0); assert.equal(result.results[0].status, 'BLOCKED'); assert.equal(rows[0].reviewed, undefined);
  }
});

test('temporary master reads retry and report attempts; malformed fields and uncertain writes never auto-pass', async () => {
  const rows = [row()]; const x = setup(rows); let attempts = 0;
  const read = x.deps.read;
  x.deps.read = async path => { if (path.includes('machines') && ++attempts === 1) return { code: 503 }; return read(path); };
  const result = await processAutomaticGroup(x.deps);
  assert.equal(result.queued, 1); assert.equal(result.summary.retried, 1);
  for (const changes of [{ workDate: 'malformed' }, { sourceOperationMissing: true }, { dateNeedsConfirmation: true }, { extractionConfidence: 50 }, { attemptId: 'uncertain' }, { jobNumber: null }]) assert.ok(automaticSourceBlock(row(changes)));
});

test('bulk approval cannot overwrite a concurrent source edit', async () => {
  const rows = [row()]; const x = setup(rows);
  const assess = x.deps.assess;
  x.deps.assess = async (...args) => { const result = await assess(...args); rows[0].quantity = 44; rows[0].updatedAt = new Date(); return result; };
  const result = await processAutomaticGroup(x.deps);
  assert.equal(result.queued, 0); assert.equal(result.results[0].reasonCode, 'queue_state_changed'); assert.equal(rows[0].reviewed, undefined);
});

test('large group preparation checkpoints bounded batches and resumes excluding prior outcomes', async () => {
  const rows = Array.from({ length: 45 }, (_, index) => row({ quantity: index + 1 }));
  const x = setup(rows); const first = await processAutomaticGroup(x.deps);
  assert.equal(first.queued, 20); assert.equal(first.remaining, 25);
  const second = await processAutomaticGroup({ ...x.deps, excludeIds: first.results.map(result => result.id) });
  assert.equal(second.queued, 20); assert.equal(second.remaining, 5);
  const third = await processAutomaticGroup({ ...x.deps, excludeIds: [...first.results, ...second.results].map(result => result.id) });
  assert.equal(third.queued, 5); assert.equal(third.remaining, 0);
  await x.queue.drain(); assert.equal(x.calls.length, 45);
});

test('explicit bulk approval stamps source alias resolutions consumed by the real save validator', async () => {
  const rows = [row({ jobNumber: 305, autoReadiness: { state: 'READY', suggestedJobCardNumber: 306, suggestedJobCardKey: 'jc-306', suggestedOperationId: 10, suggestedMachineId: 12 } })];
  const x = setup(rows);
  const { POST } = await applicationModule('src/app/api/entries/bulk-review/route.js', {
    database: async () => x.db, requireErpSession: async () => ({ user: { userId: 'reviewer', name: 'Reviewer' } }),
    assessCanonicalEntry: async source => ({ canonical: { ...source, actualMachineName: 'AUTO LAMINATION' }, warnings: [], selectedCard: x.card }),
    semanticKey: x.deps.semanticKey,
  }, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/erp-entry.js', 'src/lib/erp-mapping.js']));
  const response = await POST(new Request('http://mock/bulk-review', { method: 'POST', body: JSON.stringify({ ids: [String(rows[0]._id)], reviewNote: 'Checked source document' }) }));
  const result = await response.json();
  assert.equal(result.approved, 1, JSON.stringify(result));
  assert.equal(unresolvedIssues(rows[0], rowIssues(rows[0]), Date.now() + 600000).length, 0);
});

test('automatic approval reaches the existing ERP save function and verifies readback without confirmation prompts', async () => {
  const rows = [row()]; const x = setup(rows);
  await processAutomaticGroup(x.deps);
  const methods = [];
  const { saveApprovedEntry } = await applicationModule('src/lib/pdf-save.js', {
    database: async () => x.db, requireErpSession: async () => ({ user: { userId: 'reviewer', name: 'Reviewer' } }), userNameForAudit: async () => 'Reviewer',
    assessCanonicalEntry: async source => ({ canonical: source, selectedCard: x.card, warnings: [] }),
    erpRequest: async method => { methods.push(method); return method === 'GET' ? { code: 200, body: { pendingQty: 100, completions: [] } } : { code: 200, body: { id: 900 }, excerpt: '{}' }; },
    findSavedCompletion: async () => ({ id: 900 }), invalidatePdfErpMasterCache: () => {},
  }, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/erp-entry.js', 'src/lib/saved-user-display.mjs', 'src/lib/pdf-erp-cache.js']));
  const previous = process.env.PDF_ERP_WRITE_MODE; process.env.PDF_ERP_WRITE_MODE = 'live';
  try {
    const result = await saveApprovedEntry(String(rows[0]._id), { queueJobId: rows[0].saveQueue.jobId });
    assert.equal(result.status, 'SAVED'); assert.deepEqual(methods, ['GET', 'POST']);
    await x.queue.recover();
    assert.equal(rows[0].completionId, 900);
  } finally { if (previous === undefined) delete process.env.PDF_ERP_WRITE_MODE; else process.env.PDF_ERP_WRITE_MODE = previous; }
});
