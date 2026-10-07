import { pdfViewPaths, pdfViewForPath } from '../src/lib/pdf-navigation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { setTimeout as delay } from 'node:timers/promises';
import { erpGroupList, erpGroupKey, groupRowView, groupReviewToken, enqueueConfirmedGroup } from '../src/lib/erp-groups.mjs';
import { groupReviewSnapshot } from '../src/lib/group-review.mjs';
import { createSaveQueue } from '../src/lib/save-queue.mjs';
import { acquireSaveLock, releaseSaveLock, operationLockKey } from '../src/lib/save-lock.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

function row(changes = {}) {
  const row = { _id: new ObjectId(), fileId: new ObjectId('6abf4cd59fe5feba3318a037'), fileName: 'printing (6).pdf', jobNumber: 1182, jobName: 'Clinical Cases', jobCardNumber: 1182, jobCardKey: 'jc1182', selectedOperationId: 10, actualMachineId: 7, sourceMachineName: 'CD-6LX', processType: 'PRINTING', quantity: 10, unit: 'sheets', workDate: '2026-10-05', shift: 'Day', status: 'MATCHED', reviewed: true, rawText: 'Private long source evidence'.repeat(100), ...changes };
  row.jobNumberMatchReview = { confirmedBy: 'reviewer', confirmedAt: new Date(), sourceJobNumber: row.jobNumber, jobCardNumber: row.jobCardNumber, jobCardKey: row.jobCardKey };
  row.groupConfirmation = { reviewer: 'reviewer', at: new Date(), snapshot: groupReviewSnapshot(row) };
  return row;
}

test('group list is compact, largest first, and covers lifecycle badges', () => {
  const rows = [row({ jobNumber: 1 }), row(), row({ jobName: 'Different name' }), row({ jobNumber: 2, selectedOperationId: 12, status: 'SAVED', completionId: 4731 }), row({ jobNumber: 3, saveQueue: { status: 'RUNNING' } }), row({ jobNumber: 4, quantity: '?' }), row({ jobNumber: 5, status: 'PENDING_REVIEW', reviewed: false })];
  const groups = erpGroupList(rows);
  assert.equal(groups[0].total, 2);
  assert.equal(groups[0].status, 'Confirmed');
  assert.equal(groups[0].pending, 2);
  assert.deepEqual(new Set(groups.map(group => group.status)), new Set(['Confirmed', 'Saving', 'Has issues', 'Needs decision']));
  assert.ok(!JSON.stringify(groups).includes('Private long source evidence'));
  assert.ok(groups.every(group => !('rawText' in group) && !('warnings' in group) && !('rows' in group)));
});

test('missing identity is individual-only; compact detail carries a digest rather than raw evidence', () => {
  const item = row({ jobNumber: null, jobName: '' });
  assert.equal(erpGroupList([item])[0].individual, true);
  const detail = groupRowView(item);
  assert.equal(detail.submitEligible, false);
  assert.match(detail.issue, /Job No aur name missing/);
  assert.match(detail.reviewSnapshot, /^sha256:[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(detail).includes('Private long source evidence'));
  const digest = groupReviewToken(item);
  item.quantity++;
  assert.notEqual(groupReviewToken(item), digest);
});

test('group enqueue excludes one invalid row and other rows finish through durable queue', async () => {
  const rows = [row(), row({ quantity: '?' }), row({ quantity: 20 })];
  const db = memorySaveDb({ entries: rows });
  const saved = [];
  const queue = createSaveQueue({ db, actor: 'reviewer', recordSkipped: async () => {}, save: async id => {
    saved.push(id);
    const item = rows.find(row => String(row._id) === id);
    item.status = 'SAVED'; item.completionId = saved.length;
    return { status: 'SAVED', completionId: item.completionId };
  } });
  const result = await enqueueConfirmedGroup({ db, queue, key: erpGroupKey(rows[0]) });
  assert.equal(result.queued, 2);
  assert.equal(result.blocked, 1);
  assert.match(result.results.find(item => item.status === 'BLOCKED').reason, /quantity/);
  assert.equal(saved.length, 0, 'Response is accepted before saves begin');
  await queue.drain();
  assert.equal(saved.length, 2);
  assert.equal(rows[1].status, 'MATCHED');
  assert.equal((await queue.snapshot()).batches[0].completed, 2);
});

test('group worker continues after a fresh pending block and retains Needs Verify', async () => {
  const rows = [row(), row({ quantity: 20 }), row({ quantity: 30 })];
  const db = memorySaveDb({ entries: rows });
  const calls = [];
  const queue = createSaveQueue({ db, actor: 'reviewer', recordSkipped: async () => {}, save: async id => {
    calls.push(id);
    if (id === String(rows[0]._id)) throw Object.assign(new Error('Fresh pending dropped: Qty 10, pending 5'), { reasonCode: 'quantity_exceeds_pending' });
    if (id === String(rows[1]._id)) { rows[1].attemptId = 'uncertain-intent'; rows[1].status = 'VERIFICATION_REQUIRED'; throw new Error('Mock readback unavailable'); }
    rows[2].status = 'SAVED'; rows[2].completionId = 900;
    return { status: 'SAVED', completionId: 900 };
  } });
  await enqueueConfirmedGroup({ db, queue, key: erpGroupKey(rows[0]) });
  await queue.drain();
  const snapshot = await queue.snapshot();
  assert.deepEqual(new Set(snapshot.results.map(item => item.status)), new Set(['BLOCKED', 'VERIFICATION_REQUIRED', 'SAVED']));
  assert.equal(snapshot.batches[0].completed, 3);
  const retry = await enqueueConfirmedGroup({ db, queue, key: erpGroupKey(rows[0]) });
  assert.equal(retry.results.find(item => item.id === String(rows[1]._id)).status, 'VERIFICATION_REQUIRED');
  assert.equal(calls.filter(id => id === String(rows[1]._id)).length, 1);
});

test('group queue uses three slots and serializes the same JC plus operation', async () => {
  const rows = [10, 10, 20, 30, 30, 40].map((operation, index) => row({ selectedOperationId: operation, quantity: index + 10 }));
  const db = memorySaveDb({ entries: rows });
  let active = 0, peak = 0;
  const operations = new Set();
  const queue = createSaveQueue({ db, actor: 'reviewer', recordSkipped: async () => {}, save: async id => {
    const item = rows.find(row => String(row._id) === id);
    const key = operationLockKey(item);
    const lock = await acquireSaveLock(db, key);
    if (!lock) throw Object.assign(Error('busy'), { reasonCode: 'operation_busy' });
    assert.equal(operations.has(key), false); operations.add(key);
    active++; peak = Math.max(peak, active);
    await delay(10);
    active--; operations.delete(key); await releaseSaveLock(db, lock);
    item.status = 'SAVED'; item.completionId = id;
    return { status: 'SAVED', completionId: id };
  } });
  await enqueueConfirmedGroup({ db, queue, key: erpGroupKey(rows[0]) });
  await queue.drain(); await queue.drain();
  assert.equal(peak, 3);
  assert.equal((await queue.snapshot()).active, 0);
  assert.ok(rows.every(item => item.status === 'SAVED'));
});

let db, callbacks, saves, mode;
const services = {
  database: async () => db, requireErpSession: async () => ({ user: { userId: 'reviewer' } }),
  pdfWriteMode: () => mode,
  after: callback => callbacks.push(callback),
  saveApprovedEntry: async id => { saves.push(id); return { status: 'SAVED', completionId: 100 }; },
  recordSkippedSave: async () => {},
  errorResponse: error => Response.json({ error: error.message }, { status: 400 }),
};
const overrides = new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/pdf-save.js', 'src/lib/http.js', 'next/server']);
const { GET } = await applicationModule('src/app/api/entries/groups/route.js', services, overrides);
const { POST } = await applicationModule('src/app/api/entries/groups/submit/route.js', services, overrides);

test('group API separates list, compact table and full individual detail; submit schedules worker', async () => {
  const rows = [row(), row({ quantity: null })];
  db = memorySaveDb({ entries: rows }); callbacks = []; saves = []; mode = 'live';
  const list = await (await GET(new Request('http://mock/groups'))).json();
  assert.equal(list.groups.length, 1);
  assert.ok(!JSON.stringify(list).includes(rows[0].rawText));
  const key = list.groups[0].key;
  const compact = await (await GET(new Request(`http://mock/groups?key=${encodeURIComponent(key)}`))).json();
  assert.equal(compact.rows.length, 2);
  assert.ok(!JSON.stringify(compact).includes(rows[0].rawText));
  const full = await (await GET(new Request(`http://mock/groups?rowId=${rows[0]._id}`))).json();
  assert.equal(full.row.rawText, rows[0].rawText);
  const response = await POST(new Request('http://mock/group-submit', { method: 'POST', body: JSON.stringify({ key }) }));
  assert.equal(response.status, 202);
  const result = await response.json();
  assert.equal(result.queued, 1); assert.equal(result.blocked, 1);
  assert.equal(saves.length, 0); assert.equal(callbacks.length, 1);
  await callbacks[0]();
  assert.equal(saves.length, 1);
});

test('group API rejects submission when live mode is disabled without queue or ERP writes', async () => {
  db = memorySaveDb({ entries: [row()] }); callbacks = []; saves = []; mode = 'trial';
  const response = await POST(new Request('http://mock/group-submit', { method: 'POST', body: JSON.stringify({ key: erpGroupKey(db.state.entries[0]) }) }));
  assert.equal(response.status, 400);
  assert.equal(callbacks.length, 0); assert.equal(saves.length, 0);
  assert.equal(db.state.production_save_queue, undefined);
});


test('By group has its own route and preserves the ERP mapping route', () => {
  assert.equal(pdfViewPaths.mapping, '/pdf/erp-mapping');
  assert.equal(pdfViewPaths['by-group'], '/pdf/by-group');
  assert.equal(pdfViewForPath('/pdf/erp-mapping'), 'mapping');
  assert.equal(pdfViewForPath('/pdf/by-group/'), 'by-group');
});
