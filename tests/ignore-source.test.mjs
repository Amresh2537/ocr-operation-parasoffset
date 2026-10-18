import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { ignoreDocument } from '../src/lib/ignore-document.mjs';
import { needsWork, resolveCompletedRows } from '../src/lib/completed-work.mjs';
import { saveBlock } from '../src/lib/save-eligibility.mjs';
import { reportStatus } from '../src/lib/save-report.mjs';
import { canIgnoreEntry } from '../src/lib/handled-source.mjs';

let currentDb, loginDenied = false, aiCalls = 0;
const sessionForTest = async () => {
  if (loginDenied) throw Object.assign(Error('Login required'), { status: 401 });
  return { user: actor };
};
const actor = { userId: 'shivani', displayName: 'Shivani' };
const dbFor = state => {
  const db = memorySaveDb(state);
  db.client = { startSession: () => ({ withTransaction: callback => callback(), endSession: async () => {} }) };
  return db;
};
const context = id => ({ params: Promise.resolve({ id: String(id) }) });
const request = () => new Request('http://mock/ignore', { method: 'POST' });
const errorResponse = (error, status = 400) => Response.json({ error: error.message }, { status: error.status || status });

test('Ignore endpoint is idempotent, records reviewer/time, and never requires an ERP mapping', async () => {
  const row = { _id: new ObjectId(), fileId: new ObjectId(), status: 'PENDING_REVIEW', workDate: '2026-10-18', page: 2, sourceRow: 'Row 3', completionId: null };
  const db = dbFor({ entries: [row] });
  currentDb = db;
  const { POST } = await applicationModule('src/app/api/entries/[id]/ignore/route.js', {
    database: async () => currentDb, requireErpSession: sessionForTest, errorResponse,
  }, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/http.js']));
  for (let index = 0; index < 2; index++) assert.equal((await POST(request(), context(row._id))).status, 200);
  assert.equal(row.status, 'IGNORED');
  assert.equal(row.ignoredBy, 'shivani');
  assert.equal(row.ignoredByDisplayName, 'Shivani');
  assert.ok(row.ignoredAt instanceof Date);
  assert.equal(row.events.length, 1);
  assert.equal(needsWork(row), false);
  assert.equal(saveBlock(row).reasonCode, 'source_already_handled');
  assert.equal(reportStatus(row), 'ignored');
  assert.equal(row.completionId, null);
});

test('Ignore rejects active/preparing saves and historical ERP outcomes', async () => {
  const rows = [
    ...['SAVED', 'ALREADY_SAVED', 'SENDING', 'VERIFICATION_REQUIRED', 'ERP_REJECTED', 'TRIAL_SAVED', 'REJECTED', 'CANCELLED', 'DUPLICATE', 'SUPERSEDED'].map(status => ({ status })),
    ...['PREPARING', 'QUEUED', 'RUNNING'].map(status => ({ status: 'MATCHED', saveQueue: { status } })),
    { status: 'PENDING_REVIEW', attemptId: 'old-write' },
  ].map(row => ({ _id: new ObjectId(), ...row }));
  const db = dbFor({ entries: rows });
  currentDb = db;
  const { POST } = await applicationModule('src/app/api/entries/[id]/ignore/route.js', {
    database: async () => currentDb, requireErpSession: sessionForTest, errorResponse,
  }, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/http.js']));
  for (const row of rows) {
    assert.equal(canIgnoreEntry(row), false);
    assert.equal((await POST(request(), context(row._id))).status, 409);
    assert.notEqual(row.status, 'IGNORED');
  }
});

test('Ignore requires authentication before reading or mutating source history', async () => {
  loginDenied = true;
  const { POST } = await applicationModule('src/app/api/entries/[id]/ignore/route.js', {
    database: async () => currentDb, requireErpSession: sessionForTest, errorResponse,
  }, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/http.js']));
  try { assert.equal((await POST(request(), context(new ObjectId()))).status, 401); } finally { loginDenied = false; }
});

test('ignoring an entire document handles pending rows but preserves saved/cancelled outcomes', async () => {
  const file = { _id: new ObjectId(), status: 'EXTRACTED', updatedAt: new Date(0) };
  const rows = ['PENDING_REVIEW', 'MATCHED', 'SAVED', 'REJECTED', 'CANCELLED', 'IGNORED', 'SUPERSEDED'].map((status, index) => ({ _id: new ObjectId(), fileId: file._id, rowIndex: index, status, ...(status === 'SAVED' ? { completionId: 14 } : {}) }));
  const db = dbFor({ files: [file], entries: rows });
  const result = await ignoreDocument(db, file._id, { ...file }, 'pdf-hash', actor);
  assert.equal(result.ignoredCount, 2);
  assert.equal(file.contentHash, 'pdf-hash');
  assert.equal(file.status, 'IGNORED');
  assert.deepEqual(rows.map(row => row.status), ['IGNORED', 'IGNORED', 'SAVED', 'REJECTED', 'CANCELLED', 'IGNORED', 'SUPERSEDED']);
  assert.equal(rows[2].completionId, 14);
  assert.ok(rows.every(row => !needsWork(row)));
});

test('document ignore rejects changed content and active ERP work before any mutation', async () => {
  for (const status of ['SENDING', 'VERIFICATION_REQUIRED', 'ERP_REJECTED', 'PREPARING', 'QUEUED', 'RUNNING']) {
    const file = { _id: new ObjectId(), status: 'EXTRACTED' };
    const row = { fileId: file._id, status: ['PREPARING', 'QUEUED', 'RUNNING'].includes(status) ? 'MATCHED' : status,
      saveQueue: { status } };
    const db = dbFor({ files: [file], entries: [row] });
    await assert.rejects(ignoreDocument(db, file._id, file, 'hash', actor), /pending ERP/);
    assert.equal(file.status, 'EXTRACTED');
  }
  const file = { _id: new ObjectId(), status: 'EXTRACTED', contentHash: 'old-hash' };
  await assert.rejects(ignoreDocument(dbFor({ files: [file] }), file._id, file, 'changed-hash', actor), /Document changed/);
});

test('never-extracted PDF can be ignored; its content hash and reviewer survive without OCR or ERP calls', async () => {
  const file = { _id: new ObjectId(), status: 'QUEUED', driveFileId: 'source' };
  const db = dbFor({ files: [file], entries: [] });
  currentDb = db;
  let downloads = 0;
  const { POST } = await applicationModule('src/app/api/imports/[id]/ignore/route.js', {
    database: async () => currentDb, requireErpSession: sessionForTest, errorResponse,
    downloadDrivePdf: async () => { downloads++; return Buffer.from('same-pdf'); },
  }, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/http.js', 'src/lib/drive.js']));
  assert.equal((await POST(request(), context(file._id))).status, 200);
  assert.equal((await POST(request(), context(file._id))).status, 200);
  assert.equal(downloads, 1);
  assert.match(file.contentHash, /^[a-f0-9]{64}$/);
  assert.equal(file.ignoredBy, 'shivani');
});

test('completion reconciliation never resurrects an ignored or cancelled source', () => {
  const base = { jobCardNumber: 118, selectedOperationId: 4, quantity: 20, workDate: '2026-10-18', shift: 'Day' };
  const rows = ['IGNORED', 'REJECTED', 'CANCELLED'].map(status => ({ ...base, status }));
  assert.deepEqual(resolveCompletedRows(rows, [{ ...base, status: 'SAVED', completionId: 88 }]), rows);
});

test('re-extraction preserves handled row identities even if OCR values change', async () => {
  const fileId = new ObjectId();
  const rows = ['IGNORED', 'REJECTED', 'CANCELLED', 'SAVED'].map((status, rowIndex) => ({ _id: new ObjectId(), fileId, page: 1, sourceRow: `Row ${rowIndex + 1}`, rowIndex, status }));
  const db = dbFor({ files: [{ _id: fileId, status: 'EXTRACTING', extractionClaimId: 'claim' }], entries: rows });
  const { persistExtraction } = await applicationModule('src/lib/extraction-store.mjs', {}, new Set());
  const result = await persistExtraction(db, { fileId, claimId: 'claim', pageScope: 1,
    preparedEntries: rows.map(row => ({ entry: { ...row, quantity: 999 }, rowIndex: row.rowIndex, fingerprint: `changed-${row.rowIndex}` })),
    filePatch: { status: 'EXTRACTED', documentComplete: true } });
  assert.equal(result.protectedCount, 4);
  assert.equal(result.replacementCount, 0);
  assert.deepEqual(db.state.entries, rows);
});

test('duplicate extracted sources link to earlier actions without inserting repeated production entries', async () => {
  const fileId = new ObjectId(), oldFileId = new ObjectId();
  const prior = { _id: new ObjectId(), fileId: oldFileId, status: 'IGNORED' };
  const db = dbFor({ files: [{ _id: fileId, status: 'EXTRACTING', extractionClaimId: 'claim' }], entries: [prior] });
  const { persistExtraction } = await applicationModule('src/lib/extraction-store.mjs', {}, new Set());
  const result = await persistExtraction(db, { fileId, claimId: 'claim', pageScope: 1,
    preparedEntries: [{ entry: { page: 1, sourceRow: 'Row 1' }, rowIndex: 0, fingerprint: 'same-source', duplicate: prior, duplicateReason: 'Already ignored' }],
    filePatch: { status: 'EXTRACTED', documentComplete: true } });
  assert.equal(result.replacementCount, 0);
  assert.equal(result.allDuplicate, true);
  assert.equal(db.state.entries.length, 1);
  assert.equal(db.state.files[0].status, 'DUPLICATE');
  assert.equal(db.state.files[0].duplicateSources[0].previousAction, 'IGNORED');
});

test('re-uploaded PDF bytes skip OCR even when renamed, previously partial or explicitly re-extracted', async () => {
  const { pdfContentHash } = await applicationModule('src/lib/duplicate-detection.js', {}, new Set());
  const buffer = Buffer.from('exact-pdf-bytes');
  for (const previousStatus of ['IGNORED', 'CANCELLED', 'REJECTED', 'EXTRACTED', 'PARTIAL', 'QUEUED', 'FAILED', 'DUPLICATE']) {
    for (const reextract of [false, true]) {
      const original = { _id: new ObjectId(), status: previousStatus, name: 'original.pdf', contentHash: pdfContentHash(buffer) };
      const copy = { _id: new ObjectId(), driveFileId: 'new-drive-id', name: 'renamed-copy.pdf', status: reextract ? 'EXTRACTED' : 'QUEUED' };
      const db = dbFor({ files: [original, copy], entries: [] });
      currentDb = db; aiCalls = 0;
      const { POST } = await applicationModule('src/app/api/imports/[id]/extract/route.js', {
        database: async () => currentDb, hasErpSession: async () => true, errorResponse,
        automaticExtractionEligible: () => true, requireAiConnection: async () => { aiCalls++; throw Error('AI must not be required'); },
        acquireExtractionLock: async () => true, releaseExtractionLock: async () => {}, recoverStaleExtractions: async () => {},
        downloadDrivePdf: async () => buffer, getWorkspaceSkills: async () => ({}),
        createStepTimer: () => ({ mark() {}, finish() {}, measure: (_step, callback) => callback() }),
      }, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/ai-settings.js', 'src/lib/auto-extraction.mjs', 'src/lib/extraction-policy.js', 'src/lib/drive.js', 'src/lib/workspace-skills.js', 'src/lib/http.js', 'src/lib/step-timing.mjs']));
      const response = await POST(new Request('http://mock/extract', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reextract }) }), context(copy._id));
      assert.equal(response.status, 200, JSON.stringify(await response.json()));
      assert.equal(copy.status, 'DUPLICATE');
      assert.equal(String(copy.duplicateOfFileId), String(original._id));
      assert.equal(copy.previousAction, previousStatus);
      assert.equal(aiCalls, 0);
      assert.equal(db.state.entries.length, 0);
    }
  }
});
