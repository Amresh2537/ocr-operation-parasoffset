import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { setTimeout as delay } from 'node:timers/promises';
import { createSaveQueue } from '../src/lib/save-queue.mjs';
import { acquireSaveLock, releaseSaveLock, operationLockKey, SAVE_LEASE_MS } from '../src/lib/save-lock.mjs';
import { saveBlock } from '../src/lib/save-eligibility.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
function setup(count = 10) {
  const state = { entries: Array.from({ length: count }, (_, index) => ({ _id: new ObjectId(), jobNumber: index + 1, jobCardNumber: 100, selectedOperationId: index < 4 ? 1 : index, processType: 'PRINTING', actualMachineId: 7, quantity: 10 + index, workDate: '2026-09-28', status: 'MATCHED', reviewed: true })) };
  const db = memorySaveDb(state); const ids = state.entries.map(row => String(row._id)); const calls = []; const skipped = [];
  const dependencies = { db, actor: 'reviewer', recordSkipped: async (id, failure) => skipped.push({ id, ...failure }), save: async id => { calls.push(id); return { status: 'VERIFICATION_REQUIRED', message: 'Needs Verify' }; } };
  return { state, db, ids, dependencies, calls, skipped, queue: createSaveQueue(dependencies) };
}
test('save-status polls scope completion history to unresolved operations and skip it for empty queues', async () => {
  const x = setup(1);
  const historyQueries = [];
  const tracedDb = { collection(name) {
    const target = x.db.collection(name);
    if (name === 'entries') {
      const find = target.find;
      target.find = (query, options) => {
        if (query.status?.$in?.includes('SAVED')) historyQueries.push(query);
        return find(query, options);
      };
    }
    return target;
  } };
  const queue = createSaveQueue({ ...x.dependencies, db: tracedDb });
  await queue.snapshot();
  assert.equal(historyQueries.length, 0, 'An empty queue must not read saved history');
  await queue.enqueue(x.ids);
  x.state.production_save_queue[0].status = 'BLOCKED';
  x.state.entries[0].saveQueue.status = 'BLOCKED';
  x.state.entries.push({ ...x.state.entries[0], _id: new ObjectId(), saveQueue: undefined,
    status: 'SAVED', completionId: 77, savedBy: 'original-reviewer' });
  x.state.entries.push({ ...x.state.entries[0], _id: new ObjectId(), jobCardNumber: 999,
    saveQueue: undefined, status: 'SAVED', completionId: 88 });
  const snapshot = await queue.snapshot();
  assert.equal(historyQueries.length, 1);
  assert.deepEqual(historyQueries[0].$or[0].jobCardNumber, { $in: [100, '100'] });
  assert.deepEqual(historyQueries[0].$or[0].$or[0], { selectedOperationId: { $in: [1, '1'] } });
  assert.equal(snapshot.entries[0].status, 'ALREADY_SAVED');
  assert.equal(snapshot.entries[0].existingCompletion.completionId, 77);
});
test('enqueue persists before any save, reload restores progress, and duplicate queue requests are blocked', async () => {
  const x = setup(2); const result = await x.queue.enqueue(x.ids);
  assert.equal(result.queued, 2); assert.equal(x.calls.length, 0);
  assert.equal(saveBlock(x.state.entries[0]).reasonCode, 'already_queued');
  const reopened = createSaveQueue(x.dependencies);
  assert.equal((await reopened.snapshot()).active, 2);
  assert.equal((await reopened.enqueue(x.ids)).queued, 0);
  await reopened.drain(); assert.equal(x.calls.length, 2);
  const snapshot = await reopened.snapshot(); assert.equal(snapshot.active, 0); assert.equal(snapshot.batches[0].completed, 2);
  assert.ok(snapshot.results.every(result => result.status === 'VERIFICATION_REQUIRED'));
});
test('three global slots; same JC+operation serializes across two workers and other operations progress', async () => {
  const x = setup(); let active = 0, max = 0; const operations = new Set(); const progress = [];
  x.dependencies.save = async (id, options) => {
    const row = x.state.entries.find(row => String(row._id) === id); assert.equal(saveBlock(row, options), null);
    const key = operationLockKey(row); const lock = await acquireSaveLock(x.db, key);
    if (!lock) throw Object.assign(Error('busy'), { reasonCode: 'operation_busy' });
    assert.equal(operations.has(key), false); operations.add(key); active++; max = Math.max(max, active);
    await delay(15); active--; operations.delete(key); await releaseSaveLock(x.db, lock);
    return { status: 'SAVED', completionId: 20 };
  };
  x.queue = createSaveQueue(x.dependencies); await x.queue.enqueue(x.ids);
  const polling = setInterval(async () => progress.push((await x.queue.snapshot()).batches[0].completed), 5);
  try { await Promise.all([x.queue.drain(), createSaveQueue(x.dependencies).drain()]); await x.queue.drain(); }
  finally { clearInterval(polling); }
  assert.equal(max, 3); assert.ok(progress.some(count => count > 0 && count < 10));
  const snapshot = await x.queue.snapshot(); assert.equal(snapshot.batches[0].completed, 10); assert.equal(snapshot.active, 0);
});
test('interrupted durable ERP intent is Needs Verify and never resent; confirmed readback stays Saved', async () => {
  const x = setup(3); await x.queue.enqueue(x.ids);
  for (const job of x.state.production_save_queue) { job.status = 'RUNNING'; job.leaseUntil = new Date(0); }
  Object.assign(x.state.entries[0], { attemptId: 'durable-intent', status: 'SENDING' });
  Object.assign(x.state.entries[1], { attemptId: 'verified-intent', status: 'SAVED', completionId: 77 });
  await createSaveQueue(x.dependencies).drain();
  assert.equal(x.calls.length, 1); assert.equal(x.calls[0], x.ids[2]); assert.equal(x.state.entries[0].status, 'VERIFICATION_REQUIRED');
  assert.deepEqual(x.state.production_save_queue.map(row => row.status), ['VERIFICATION_REQUIRED', 'SAVED', 'VERIFICATION_REQUIRED']);
  assert.equal(x.state.entries[1].completionId, 77);
});
test('changed approval is blocked before write; new warning challenge is persisted and can be requeued explicitly', async () => {
  const x = setup(2); await x.queue.enqueue(x.ids); x.state.entries[0].quantity++;
  x.dependencies.save = async () => { throw Object.assign(Error('Quantity confirmation required'), { requiresConfirmation: true, warnings: ['Qty exceeds pending'], warningConfirmationToken: 'mock-confirmation', overQuantity: { excessQty: 10 } }); };
  await createSaveQueue(x.dependencies).drain();
  assert.equal(x.state.production_save_queue[0].result.reasonCode, 'queue_state_changed');
  assert.equal(x.skipped[0].reasonCode, 'queue_state_changed');
  assert.equal(x.state.production_save_queue[1].status, 'CONFIRMATION_REQUIRED');
  assert.equal(x.state.entries[1].saveQueue.result.warningConfirmationToken, 'mock-confirmation');
  const result = await x.queue.enqueue([x.ids[1]], { warningConfirmationToken: 'mock-confirmation', overQuantityOverride: true });
  assert.equal(result.queued, 1); assert.equal(x.state.production_save_queue.at(-1).options.overQuantityOverride, true);
});
test('owner isolation and PREPARING crash recovery do not execute another reviewer jobs', async () => {
  const x = setup(2); await x.queue.enqueue(x.ids);
  const job = x.state.production_save_queue[0]; job.status = 'PREPARING'; job.createdAt = new Date(Date.now() - SAVE_LEASE_MS - 1);
  const other = createSaveQueue({ ...x.dependencies, actor: 'other' });
  assert.equal((await other.snapshot()).active, 0); await other.drain(); assert.equal(x.calls.length, 0);
  await createSaveQueue(x.dependencies).drain(); assert.equal(x.calls.length, 2);
});
test('expiring lock cannot be released by its previous owner', async () => {
  const x = setup(1); const first = await acquireSaveLock(x.db, 'operation:1:1', new Date(0));
  const second = await acquireSaveLock(x.db, 'operation:1:1', new Date(SAVE_LEASE_MS + 1));
  await releaseSaveLock(x.db, first); assert.equal(x.state.production_save_locks[0].owner, second.owner);
});

test('uncontended save lock uses one database call and competing workers retain one owner',async()=>{
  const x=setup(1),operations=[];
  const collection=x.db.collection.bind(x.db);
  x.db.collection=name=>{
    const result=collection(name);
    if(name==='production_save_locks')for(const method of ['insertOne','deleteOne']){
      const original=result[method].bind(result);
      result[method]=(...args)=>{operations.push(method);return original(...args);};
    }
    return result;
  };
  const first=await acquireSaveLock(x.db,'operation:1:1');
  assert.deepEqual(operations,['insertOne']);
  const competing=await Promise.all([acquireSaveLock(x.db,'operation:1:1'),acquireSaveLock(x.db,'operation:1:1')]);
  assert.deepEqual(competing,[null,null]);
  assert.equal(x.state.production_save_locks.length,1);
  assert.equal(x.state.production_save_locks[0].owner,first.owner);
});

test('post-write audit failure remains Needs Verify and never becomes a retryable blocked row', async () => {
  const x = setup(1); await x.queue.enqueue(x.ids);
  x.dependencies.save = async () => { x.state.entries[0].attemptId = 'durable'; throw Error('audit failed'); };
  await createSaveQueue(x.dependencies).drain();
  assert.equal(x.state.production_save_queue[0].status, 'VERIFICATION_REQUIRED');
  assert.equal(saveBlock(x.state.entries[0]).reasonCode, 'needs_verification');
});

test('old active jobs remain visible beyond 200 newer terminal jobs; progress counts full batches', async () => {
  const x = setup(1); await x.queue.enqueue(x.ids);
  x.state.production_save_queue.push(...Array.from({ length: 205 }, (_, index) => ({ _id: `terminal-${index}`, batchId: 'later', entryId: x.ids[0], actor: 'reviewer', status: 'SAVED', createdAt: new Date(Date.now() + index + 1) })));
  const snapshot = await x.queue.snapshot(); assert.equal(snapshot.active, 1);
  assert.equal(snapshot.batches.find(batch => batch.batchId === 'later').completed, 205);
});

test('a crash between durable queue outcome and row mirror repairs only the active mirror', async () => {
  const x = setup(1); await x.queue.enqueue(x.ids);
  Object.assign(x.state.entries[0], { status: 'SAVED', completionId: 77 });
  Object.assign(x.state.production_save_queue[0], { status: 'SAVED', result: { id: x.ids[0], status: 'SAVED', completionId: 77 }, finishedAt: new Date() });
  await createSaveQueue(x.dependencies).drain();
  assert.equal(x.calls.length, 0); assert.equal(x.state.entries[0].saveQueue.status, 'SAVED');
});

test('temporary pre-write failure retries twice at most and preserves document-level outcomes', async () => {
  const x = setup(2); let firstCalls = 0;
  x.dependencies.save = async id => {
    if (id === x.ids[0] && ++firstCalls < 3) throw Object.assign(new Error('ERP read unavailable'), { httpCode: 503, reasonCode: 'erp_request_failed' });
    return { status: 'SAVED', completionId: 99 };
  };
  await x.queue.enqueue(x.ids); await createSaveQueue(x.dependencies).drain();
  const snapshot = await x.queue.snapshot();
  assert.equal(snapshot.active, 0); assert.equal(snapshot.summary.successful, 2); assert.equal(snapshot.summary.retried, 1);
  const retried = snapshot.results.find(row => row.id === x.ids[0]);
  assert.equal(retried.attempts, 3); assert.equal(retried.stage, 'save');
});

test('exhausted transient failure does not stop other documents; uncertain POST never retries', async () => {
  const x = setup(3); const counts = new Map();
  x.dependencies.save = async id => {
    counts.set(id, (counts.get(id) || 0) + 1);
    if (id === x.ids[0]) throw Object.assign(new Error('Read timeout'), { retryable: true });
    if (id === x.ids[1]) { x.state.entries[1].attemptId = 'durable-post'; throw Object.assign(new Error('Post timeout'), { retryable: true }); }
    return { status: 'SAVED', completionId: 88 };
  };
  await x.queue.enqueue(x.ids); await createSaveQueue(x.dependencies).drain();
  assert.equal(counts.get(x.ids[0]), 3); assert.equal(counts.get(x.ids[1]), 1); assert.equal(counts.get(x.ids[2]), 1);
  const snapshot = await x.queue.snapshot();
  assert.equal(snapshot.results.find(row => row.id === x.ids[1]).reason, 'Post timeout');
  assert.equal(snapshot.results.find(row => row.id === x.ids[1]).status, 'VERIFICATION_REQUIRED');
});

test('one queue insert database failure returns its ID and allows remaining documents to enqueue', async () => {
  const x = setup(3); const collection = x.db.collection.bind(x.db); let inserts = 0;
  x.db.collection = name => { const target = collection(name); if (name === 'production_save_queue') {
    const insert = target.insertOne;
    target.insertOne = async document => { if (++inserts === 2) throw new Error('Database insert failed'); return insert(document); };
  } return target; };
  const result = await createSaveQueue(x.dependencies).enqueue(x.ids);
  assert.equal(result.queued, 2); assert.equal(result.results[1].id, x.ids[1]);
  assert.equal(result.results[1].reason, 'Database insert failed'); assert.equal(result.results[1].stage, 'queue');
});


test('queue polling recognizes legacy saved operations without matching a different selected operation', async () => {
  const x = setup(1); await x.queue.enqueue(x.ids);
  x.state.production_save_queue[0].status = 'BLOCKED'; x.state.entries[0].saveQueue.status = 'BLOCKED';
  const original = { ...x.state.entries[0], _id: new ObjectId(), saveQueue: undefined, status: 'SAVED', completionId: 93, operationId: 1 };
  delete original.selectedOperationId;
  x.state.entries.push({ ...original, _id: new ObjectId(), completionId: 94, selectedOperationId: 2 });
  let snapshot = await x.queue.snapshot();
  assert.equal(snapshot.entries[0].status, 'MATCHED', 'An explicit different selected operation must win over the legacy fallback');
  x.state.entries.push(original);
  snapshot = await x.queue.snapshot();
  assert.equal(snapshot.entries[0].status, 'ALREADY_SAVED');
  assert.equal(snapshot.entries[0].existingCompletion.completionId, 93);
});
