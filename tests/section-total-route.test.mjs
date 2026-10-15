import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb, cloneDocument } from './helpers/memory-save-db.mjs';
import { groupReviewSnapshot } from '../src/lib/group-review.mjs';

function fixture() {
  const fileId = new ObjectId();
  const state = { files: [{ _id: fileId, name: 'printing.pdf', status: 'EXTRACTING', extractionClaimId: 'claim' }],
    entries: [100, 200, 300].map((quantity, i) => ({ _id: new ObjectId(), fileId, fileName: 'printing.pdf', rowIndex: i,
      jobNumber: 1182, page: 1, sourceRow: `Page 1 Section A Row ${i + 1}`, quantity, status: 'PENDING_REVIEW',
      workDate: '2026-09-28', processType: 'PRINTING', updatedAt: new Date('2026-10-13') })) };
  const db = memorySaveDb(state);
  db.client = { startSession: () => ({ async withTransaction(callback) {
    const before = cloneDocument(state);
    try { return await callback(); } catch (error) { Object.assign(state, before); throw error; }
  }, async endSession() {} }) };
  return { db, state, fileId };
}
async function endpoint(db) {
  globalThis.__sectionTotalRouteDb = db;
  return applicationModule('src/app/api/entries/section-total/route.js', {
    database: async () => globalThis.__sectionTotalRouteDb, requireErpSession: async () => ({ user: { userId: 'reviewer' } }),
  }, new Set(['src/lib/mongodb.js', 'src/lib/erp.js']));
}
const request = (rows, excludedRows = []) => new Request('http://localhost/api/entries/section-total', { method: 'POST',
  body: JSON.stringify({ rows: rows.map(row => ({ id: String(row._id), snapshot: groupReviewSnapshot(row) })), excludedRows }) });

test('a complete page can combine while other PDF pages are blocked by provider credits', async () => {
  const { db, state } = fixture();
  Object.assign(state.files[0], { status:'PARTIAL', documentComplete:false, completedPages:[1,2,3,4], totalPages:10 });
  state.entries.forEach(row => { row.documentComplete = false; });
  const { POST } = await endpoint(db);
  const response = await POST(request(state.entries));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).quantity, 600);
  assert.equal(state.files[0].documentComplete, false, 'Combining does not mark unfinished OCR complete');
});

test('an incomplete page stays blocked even with stale completion metadata on its rows', async () => {
  const { db, state } = fixture();
  Object.assign(state.files[0], { status:'PARTIAL', documentComplete:false, completedPages:[2], totalPages:10 });
  state.entries.forEach(row => { row.documentComplete = true; row.sourcePageComplete = true; });
  const before = cloneDocument(state.entries);
  const { POST } = await endpoint(db);
  const response = await POST(request(state.entries));
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /for this page/);
  assert.deepEqual(state.entries, before);
});

test('Front and Back combine independently while saved and unspecified-side rows remain intact', async () => {
  const { db, state } = fixture();
  const template = state.entries[0];
  state.entries = ['Front','F','Back','B',null,null,'Front'].map((side,i) => ({ ...cloneDocument(template),
    _id:new ObjectId(), sourceRow:`Page 1 Section A Row ${i+1}`, rowIndex:i, side, quantity:(i+1)*100,
    ...(i===6 ? {status:'SAVED',completionId:77} : {}) }));
  const original = cloneDocument(state.entries);
  const { POST } = await endpoint(db);
  const mixed = await POST(request([state.entries[0],state.entries[2]]));
  assert.equal(mixed.status,400);
  assert.deepEqual(state.entries,original);
  const front = await POST(request(state.entries.slice(0,2)));
  assert.equal(front.status,200);
  assert.equal((await front.json()).quantity,300);
  assert.equal(state.entries[0].side,'Front');
  assert.equal(state.entries[0].sectionTotal.side,'Front');
  const back = await POST(request(state.entries.slice(2,4)));
  assert.equal(back.status,200);
  assert.equal((await back.json()).quantity,700);
  assert.equal(state.entries[2].side,'Back');
  assert.deepEqual(state.entries.slice(4),original.slice(4));
});

test('combining creates one pending total, retires source rows, and re-extraction preserves them', async () => {
  const { db, state, fileId } = fixture();
  const { POST } = await endpoint(db);
  const response = await POST(request(state.entries));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).quantity, 600);
  assert.deepEqual(state.entries.map(row => row.status), ['PENDING_REVIEW', 'SUPERSEDED', 'SUPERSEDED']);
  assert.equal(state.entries[0].sectionTotal.rows.length, 3);
  const { completionPayload } = await applicationModule('src/lib/erp-mapping.js', {}, new Set());
  assert.equal(completionPayload({ ...state.entries[0], selectedOperationId: 5, actualMachineId: 7 }, 'attempt').completedQty, 600);
  const before = cloneDocument(state.entries);
  const { persistExtraction } = await applicationModule('src/lib/extraction-store.mjs', {}, new Set());
  const result = await persistExtraction(db, { fileId, claimId: 'claim',
    preparedEntries: before.map((row, i) => ({ entry: { page: row.page, sourceRow: row.sourceRow, jobNumber: 1182, quantity: (i + 1) * 100 }, rowIndex: i, fingerprint: `again-${i}` })),
    filePatch: { status: 'EXTRACTED', documentComplete: true, warnings: [], extractorVersion: 'test' } });
  assert.equal(result.replacementCount, 0);
  assert.deepEqual(state.entries, before);
});

test('stale snapshots, partial sections, saved members and repeated requests do not alter rows', async () => {
  for (const kind of ['stale', 'partial', 'repeat']) {
    const { db, state } = fixture();
    const { POST } = await endpoint(db);
    const submitted = cloneDocument(state.entries);
    if (kind === 'stale') state.entries[1].quantity = 201;
    if (kind === 'repeat') assert.equal((await POST(request(submitted))).status, 200);
    const before = cloneDocument(state.entries);
    assert.equal((await POST(request(kind === 'partial' ? submitted.slice(0, 2) : submitted))).status, 400);
    assert.deepEqual(state.entries, before);
  }
});

test('a concurrent row change rolls back the whole combination', async () => {
  const { db, state } = fixture();
  const original = db.collection.bind(db);
  db.collection = name => {
    const collection = original(name);
    if (name === 'entries') {
      const update = collection.updateOne.bind(collection);
      collection.updateOne = async (query, ...args) => String(query._id) === String(state.entries[1]._id)
        ? { modifiedCount: 0 } : update(query, ...args);
    }
    return collection;
  };
  const { POST } = await endpoint(db);
  const before = cloneDocument(state.entries);
  assert.equal((await POST(request(before))).status, 400);
  assert.deepEqual(state.entries, before);
});

test('matched unsaved members combine while already saved members stay unchanged', async () => {
  const { db, state } = fixture();
  state.entries[0].status = 'MATCHED';
  state.entries[0].reviewed = true;
  state.entries[0].selectedOperationId = 5;
  state.entries[2].status = 'SAVED';
  state.entries[2].completionId = 9;
  const saved = cloneDocument(state.entries[2]);
  const { POST } = await endpoint(db);
  const response = await POST(request(state.entries.slice(0, 2)));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).quantity, 300);
  assert.equal(state.entries[0].status, 'PENDING_REVIEW');
  assert.equal(state.entries[0].selectedOperationId, null);
  assert.deepEqual(state.entries[2], saved);
});

test('an explicitly confirmed blank non-production row is audited and excluded without inventing quantity', async () => {
  const { db, state } = fixture();
  state.entries[0].quantity = null;
  const { POST } = await endpoint(db);
  const before = cloneDocument(state.entries);
  assert.equal((await POST(request(state.entries))).status, 400);
  assert.deepEqual(state.entries, before);
  const response = await POST(request(state.entries, [{ id: String(state.entries[0]._id), confirmed: true }]));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).quantity, 500);
  assert.equal(state.entries[0].quantity, null);
  assert.equal(state.entries[0].status, 'SUPERSEDED');
  assert.equal(state.entries[1].sectionTotal.rowCount, 2);
  assert.equal(state.entries[1].sectionTotal.excludedRows[0].confirmedBy, 'reviewer');
  assert.equal(String(state.entries[0].aggregatedIntoEntryId), String(state.entries[1]._id));
});

test('exclusions cannot drop valid production, unconfirmed rows, or rows with ERP attempts', async () => {
  for (const kind of ['valid', 'unconfirmed', 'attempted']) {
    const { db, state } = fixture();
    if (kind !== 'valid') state.entries[0].quantity = null;
    if (kind === 'attempted') state.entries[0].attemptId = 'uncertain';
    const before = cloneDocument(state.entries);
    const { POST } = await endpoint(db);
    assert.equal((await POST(request(state.entries, [{ id: String(state.entries[0]._id), confirmed: kind !== 'unconfirmed' }]))).status, 400);
    assert.deepEqual(state.entries, before);
  }
});

test('a binding job without alphabet headers uses the same server aggregation and exclusion audit', async () => {
  const { db, state } = fixture();
  state.entries.forEach((row, index) => { row.sourceRow = `Row ${index + 1}`; row.processType = 'FOLDING'; });
  state.entries[2].quantity = null;
  const { POST } = await endpoint(db);
  const response = await POST(request(state.entries, [{ id: String(state.entries[2]._id), confirmed: true }]));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).quantity, 300);
  assert.equal(state.entries[0].sectionTotal.label, 'Job group');
  assert.equal(state.entries[0].sectionTotal.excludedRows.length, 1);
});
