import { pdfViewPaths, pdfViewForPath } from '../src/lib/pdf-navigation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { setTimeout as delay } from 'node:timers/promises';
import { erpGroupList, erpGroupKey, groupRowView, groupReviewToken, enqueueConfirmedGroup, loadGroupRows, loadGroupListEntries, groupListProjection } from '../src/lib/erp-groups.mjs';
import { completedSummary, resolveCompletedRows } from '../src/lib/completed-work.mjs';
import { loadWorkspaceEntries } from '../src/lib/workspace-entries.mjs';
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

test('compact list reads preserve pending groups and completion evidence including legacy Night shifts', async () => {
  const saved = row({status:'SAVED',completionId:4731,rawText:'Historical OCR'.repeat(1000)});
  const legacy = row({status:'SAVED',completionId:4732,quantity:20,shift:undefined,rawText:'Night | Section: print'});
  const pending = row({status:'PENDING_REVIEW',quantity:10});
  const nightCopy = row({status:'PENDING_REVIEW',quantity:20,shift:'Night'});
  const db = memorySaveDb({entries:[saved,legacy,pending,nightCopy,row({status:'IGNORED'}),row({status:'SUPERSEDED'}),row({status:'REJECTED'})]});
  const baseline = await loadWorkspaceEntries(db.collection('entries'), groupListProjection);
  const compact = await loadGroupListEntries(db);
  assert.equal(compact.length,4);
  assert.equal(compact.find(r=>String(r._id)===String(saved._id)).rawText,undefined);
  assert.equal(compact.find(r=>String(r._id)===String(legacy._id)).rawText,legacy.rawText);
  assert.equal(compact.find(r=>String(r._id)===String(pending._id)).rawText,pending.rawText);
  assert.deepEqual(erpGroupList(compact),erpGroupList(baseline));
  assert.deepEqual(completedSummary(resolveCompletedRows(compact)),completedSummary(resolveCompletedRows(baseline)));
});

test('group list is compact and covers lifecycle badges', () => {
  const rows = [row({ jobNumber: 1 }), row(), row({ jobName: 'Different name' }), row({ jobNumber: 2, selectedOperationId: 12, status: 'SAVED', completionId: 4731 }), row({ jobNumber: 3, saveQueue: { status: 'RUNNING' } }), row({ jobNumber: 4, quantity: '?' }), row({ jobNumber: 5, status: 'PENDING_REVIEW', reviewed: false })];
  const groups = erpGroupList(rows);
  const combined = groups.find(group => group.total === 2);
  assert.equal(combined.status, 'Confirmed');
  assert.equal(combined.pending, 2);
  assert.deepEqual(new Set(groups.map(group => group.status)), new Set(['Confirmed', 'Saved', 'Saving', 'Has issues', 'Needs decision']));
  assert.ok(!JSON.stringify(groups).includes('Private long source evidence'));
  assert.ok(groups.every(group => !('rawText' in group) && !('warnings' in group) && !('rows' in group)));
});

test('group row reads omit historical ERP inventories while preserving review evidence',async()=>{
  const selected=row({page:1,sourceRow:'Page 1 Row 1',originalSource:{quantity:10},
    autoReadiness:{suggestedJobCardNumber:1182,candidates:[{description:'x'.repeat(940000)}]}});
  const db=memorySaveDb({entries:[selected]});
  const loaded=await loadGroupRows(db,erpGroupKey(selected));
  assert.equal(loaded.length,1);
  assert.equal(loaded[0].autoReadiness.candidates,undefined);
  assert.equal(loaded[0].autoReadiness.suggestedJobCardNumber,1182);
  assert.deepEqual(loaded[0].originalSource,selected.originalSource);
  assert.deepEqual(loaded[0].groupConfirmation,selected.groupConfirmation);
  assert.ok(JSON.stringify(loaded).length<100000);
});

test('groups follow newest PDF then physical page/row order, unaffected by pending count or save timestamps', () => {
  const oldFile = new ObjectId(), newFile = new ObjectId();
  const files = [{ _id: oldFile, createdAt: '2026-10-10T00:00:00Z' }, { _id: newFile, createdAt: '2026-10-13T00:00:00Z' }];
  const rows = [row({ fileId: oldFile, jobNumber: 1, page: 1, sourceRow: 'Page 1 Row 1', updatedAt: '2026-10-14' }),
    row({ fileId: newFile, jobNumber: 2, quantity: 20, page: 2, sourceRow: 'Page 2 Row 1' }),
    row({ fileId: newFile, jobNumber: 3, quantity: 30, page: 1, sourceRow: 'Page 1 Row 10' }),
    row({ fileId: newFile, jobNumber: 4, quantity: 40, page: 1, sourceRow: 'Page 1 Row 2' }),
    row({ fileId: oldFile, jobNumber: 1, page: 1, sourceRow: 'Page 1 Row 3' })];
  const ordered = erpGroupList(rows, files);
  assert.deepEqual(ordered.map(group => group.sourceJobLabel), ['PDF Job 4', 'PDF Job 3', 'PDF Job 2', 'PDF Job 1']);
  rows[3].status = 'SAVED'; rows[3].completionId = 999;
  rows.push(row({ fileId: newFile, jobNumber: 4, quantity: 41, page: 1, sourceRow: 'Page 1 Row 12' }));
  assert.equal(erpGroupList(rows, files)[0].sourceJobLabel, 'PDF Job 4', 'Group keeps its original source position when its first row is saved');
});

test('PDFs scanned together sort by Drive modification time before source page order', () => {
  const a = new ObjectId(), b = new ObjectId();
  const createdAt = '2026-10-13T00:00:00Z';
  const files = [{ _id: a, createdAt, modifiedTime: '2026-10-12T10:00:00Z' }, { _id: b, createdAt, modifiedTime: '2026-10-12T11:00:00Z' }];
  assert.equal(erpGroupList([row({ fileId: a, page: 1 }), row({ fileId: b, page: 9 })], files)[0].sourceFileId, String(b));
});

test('saving groups stay in latest-PDF order among unfinished groups; completed groups follow', () => {
  const pendingFile = new ObjectId(), savingFile = new ObjectId(), doneFile = new ObjectId();
  const files = [{ _id: pendingFile, createdAt: '2026-10-10' }, { _id: savingFile, createdAt: '2026-11-05' }, { _id: doneFile, createdAt: '2026-11-06' }];
  const rows = [row({ fileId: pendingFile, jobNumber: 1, jobCardNumber: 1, status: 'PENDING_REVIEW' }),
    row({ fileId: savingFile, jobNumber: 2, jobCardNumber: 2, status: 'MATCHED', saveQueue: { status: 'RUNNING' } }),
    row({ fileId: doneFile, jobNumber: 3, jobCardNumber: 3, status: 'SAVED', completionId: 77 })];
  const ordered = erpGroupList(rows, files);
  assert.deepEqual(ordered.map(item => item.sourceJobLabel), ['PDF Job 2', 'PDF Job 1', 'PDF Job 3']);
  assert.deepEqual(ordered.map(item => item.pending), [1, 1, 0]);
});

test('group details read only selected full rows and scoped history, preserving cross-file verified duplicate checks', async () => {
  const selected = row({ jobNumber: 300 });
  const unrelated = row({ jobNumber: 301 });
  const prior = row({ fileId: new ObjectId(), jobNumber: 300, jobCardNumber: '1182', selectedOperationId: '10', status: 'SAVED', completionId: 77 });
  const db = memorySaveDb({ entries: [selected, unrelated, prior] });
  const original = db.collection.bind(db), reads = [];
  db.collection = name => {
    const collection = original(name), find = collection.find.bind(collection);
    collection.find = (query, options) => { reads.push({ query, options }); return find(query); };
    return collection;
  };
  const rows = await loadGroupRows(db, erpGroupKey(selected));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'ALREADY_SAVED');
  assert.equal(rows[0].existingCompletion.completionId, 77);
  assert.equal(reads.length, 3);
  assert.ok(reads[0].query.fileId.$in, 'File ID lookup uses its index rather than an OR with filename');
  assert.equal(reads[0].options.projection.rawText, undefined, 'Other groups do not load their full evidence');
  assert.deepEqual(reads[1].query._id.$in.map(String), [String(selected._id)]);
  assert.equal(reads[2].query.$or.length, 1);
  assert.deepEqual(reads[2].query.$or[0].jobCardNumber.$in, [1182, '1182']);
});

test('an unmapped group skips the global completion-history read', async () => {
  const selected = row({ jobCardNumber: null, selectedOperationId: null });
  const db = memorySaveDb({ entries: [selected] });
  const original = db.collection.bind(db); let reads = 0;
  db.collection = name => {
    const collection = original(name), find = collection.find.bind(collection);
    collection.find = query => { reads++; return find(query); };
    return collection;
  };
  assert.equal((await loadGroupRows(db, erpGroupKey(selected))).length, 1);
  assert.equal(reads, 2);
});

test('missing identity is individual-only; compact detail carries a digest rather than raw evidence', () => {
  const item = row({ jobNumber: null, jobName: '' });
  assert.equal(erpGroupList([item])[0].individual, true);
  const detail = groupRowView(item);
  assert.equal(detail.submitEligible, false);
  assert.match(detail.issue, /Job No and job name are missing/);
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

 test('history aggregation retains completed outcomes while queued or unverified writes remain pending', () => {
  const completed = row({ jobNumber: 901, status: 'SAVED', completionId: 4721 });
  const queued = row({ jobNumber: 902, saveQueue: { status: 'QUEUED' } });
  const uncertain = row({ jobNumber: 903, status: 'VERIFICATION_REQUIRED' });
  const groups = erpGroupList([completed, queued, uncertain]);
  assert.equal(groups.length, 3);
  const done = groups.find(group => group.sourceJobLabel === 'PDF Job 901');
  assert.equal(done.pending, 0);
  assert.equal(done.saved, 1);
  assert.equal(done.completed.records[0].completionId, 4721);
  for (const group of groups.filter(group => group !== done)) {
    assert.equal(group.pending, 1);
    assert.equal(group.saved, 0);
  }
  const mixed = erpGroupList([completed, row({ jobNumber: 901, quantity: 11 })])[0];
  assert.equal(mixed.pending, 1);
  assert.equal(mixed.saved, 1);
 });
