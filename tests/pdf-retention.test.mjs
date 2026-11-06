import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb, cloneDocument } from './helpers/memory-save-db.mjs';
import { productionDuplicateKey } from '../src/lib/production-duplicate.mjs';
import { isCompletedWork } from '../src/lib/completed-work.mjs';

const { compactVerifiedPdf, pdfRetentionEligible } = await applicationModule('src/lib/pdf-retention.js', {
  erpRequest: async () => { throw Error('Tests must inject ERP reads'); },
}, new Set(['src/lib/erp.js']));

function setup() {
  const fileId = new ObjectId();
  const file = { _id: fileId, driveFileId: 'drive-pdf-original', name: 'register.pdf', sourceLink: 'folder', modifiedTime: '2026-05-01T00:00:00Z', contentHash: 'sha256-identity', contentMd5: 'md5-identity', sourceSignature: 'source-signature', entryCount: 1, status: 'EXTRACTED', documentComplete: true, extractionMode: 'page-checkpoint-v1', totalPages: 1, completedPages: [1], createdAt: new Date(), updatedAt: new Date(), warnings: ['old OCR warning'], largeExtractionCache: 'extraction cache' };
  const row = { _id: new ObjectId(), fileId, fileName: 'register.pdf', page: 1, status: 'SAVED', saveMode: 'live', completionId: 501,
    jobCardNumber: 11, selectedOperationId: 7, quantity: 100, actualMachineId: 9, workDate: '2026-05-01',
    rawHeaderText: 'Night', rawText: 'Night register text', attemptId: 'attempt-1', payload: { operationId: 7, completedQty: 100 },
    autoReadiness: { candidates: ['large ERP inventories'] }, savePrevalidation: { cache: 'large validation data' },
    sourceFingerprint: 'fingerprint', semanticKey: 'semantic-key', savedBy: 'operator', savedByDisplayName: 'Operator', savedAt: new Date(),
    reviewNote: 'Verified the source', issueResolutions: [{ code: 'quantity', remark: 'Checked' }], createdAt: new Date(), updatedAt: new Date() };
  const db = memorySaveDb({ files: [file], entries: [row], pdf_extraction_pages: [{ fileId, result: { entries: ['raw OCR checkpoint'] } }],
    ai_usage: [{ fileId: String(fileId), parsedResult: { entries: ['raw OCR copy'] }, rawOutput: 'raw output', inputTokens: 200, cost: 1 }],
    import_backups: [{ file: { _id: fileId }, entries: ['historical backup retained'] }] });
  const collection = db.collection.bind(db);
  db.collection = name => {
    const store = collection(name);
    if (name === 'entries') store.bulkWrite = async (operations, options) => {
      let matchedCount = 0;
      for (const { updateOne } of operations) matchedCount += (await store.updateOne(updateOne.filter, updateOne.update, options)).matchedCount;
      return { matchedCount };
    };
    return store;
  };
  db.client = { startSession: () => ({ async withTransaction(callback) {
    const before = cloneDocument(db.state);
    try { return await callback(); }
    catch (error) { for (const key of Object.keys(db.state)) delete db.state[key]; Object.assign(db.state, before); throw error; }
  }, async endSession() {} }) };
  const completion = { id: 501, operationId: 7, jobCardNumber: 11, completedQty: 100, workDate: '2026-05-01', shift: 'Night', actualMachineId: 9, remarks: 'attempt-1 Shift: Night' };
  const readOperation = async () => ({ code: 200, body: { completions: [completion] } });
  return { db, file, row, fileId, completion, readOperation };
}

test('only complete live ERP-verified documents qualify; pending, partial, trial, empty or duplicate-source PDFs retain their data', () => {
  const { file, row } = setup();
  assert.equal(pdfRetentionEligible(file, [row]), true);
  for (const change of [{ documentComplete: false }, { status: 'PARTIAL' }, { completedPages: [] }, { contentHash: null }, { entryCount: 2 }, { duplicateSources: [{}] }, { duplicateCount: 1 }]) {
    assert.equal(pdfRetentionEligible({ ...file, ...change }, [row]), false);
  }
  for (const status of ['PENDING_REVIEW', 'MATCHED', 'SENDING', 'VERIFICATION_REQUIRED', 'TRIAL_SAVED', 'IGNORED', 'REJECTED']) assert.equal(pdfRetentionEligible(file, [{ ...row, status }]), false);
  assert.equal(pdfRetentionEligible(file, [{ ...row, saveMode: 'trial' }]), false);
  assert.equal(pdfRetentionEligible(file, []), false);
  assert.equal(pdfRetentionEligible({ ...file, extractionMode: undefined, totalPages: 2, completedPages: [1] }, [row]), false);
  assert.equal(pdfRetentionEligible({ ...file, totalPages: Number.MAX_SAFE_INTEGER }, [row]), false);
});

test('cleanup removes bulky OCR copies and checkpoints while retaining Drive identity, completion history and duplicate keys', async () => {
  const { db, fileId, row, readOperation } = setup();
  const key = productionDuplicateKey(row);
  assert.equal((await compactVerifiedPdf(db, fileId, { readOperation })).compacted, true);
  const saved = db.state.entries[0], file = db.state.files[0];
  assert.equal(saved.rawText, undefined);
  assert.equal(saved.rawHeaderText, undefined);
  assert.equal(saved.autoReadiness, undefined);
  assert.equal(saved.savePrevalidation, undefined);
  assert.equal(saved.completionId, 501);
  assert.equal(saved.savedBy, 'operator');
  assert.equal(saved.reviewNote, 'Verified the source');
  assert.equal(saved.issueResolutions.length, 1);
  assert.equal(saved.shift, 'Night');
  assert.equal(productionDuplicateKey(saved), key);
  assert.equal(isCompletedWork(saved), true);
  assert.equal(file.contentHash, 'sha256-identity');
  assert.equal(file.contentMd5, 'md5-identity');
  assert.equal(file.driveFileId, 'drive-pdf-original');
  assert.equal(file.sourceLink, 'folder');
  assert.equal(file.largeExtractionCache, undefined);
  assert.ok(file.storageCompactedAt);
  assert.equal(file.extractionMode, 'page-checkpoint-v1');
  assert.equal(db.state.pdf_extraction_pages.length, 0);
  assert.equal(db.state.ai_usage[0].parsedResult, undefined);
  assert.equal(db.state.ai_usage[0].rawOutput, undefined);
  assert.equal(db.state.ai_usage[0].inputTokens, 200);
  assert.equal(db.state.ai_usage[0].cost, 1);
  assert.equal(db.state.import_backups.length, 1, 'historical backups are not silently erased');
  assert.equal(db.state.pdf_extraction_locks.length, 0);
  assert.equal((await compactVerifiedPdf(db, fileId, { readOperation })).compacted, false, 'cleanup is idempotent');
});

test('a verified already-saved receipt can compact only when its ERP identity still matches', async () => {
  const { db, fileId, readOperation } = setup();
  const row = db.state.entries[0];
  row.status = 'ALREADY_SAVED'; row.existingCompletion = { verified: true, key: productionDuplicateKey(row), completionId: 501 };
  assert.equal((await compactVerifiedPdf(db, fileId, { readOperation })).compacted, true);
  assert.equal(isCompletedWork(db.state.entries[0]), true);
});

test('legacy operationId-only completion receipts remain verifiable', async () => {
  const { db, fileId, readOperation } = setup();
  const row = db.state.entries[0];
  row.operationId = row.selectedOperationId;
  delete row.selectedOperationId;
  assert.equal((await compactVerifiedPdf(db, fileId, { readOperation })).compacted, true);
});

test('verified supplied-JSON page evidence takes precedence over stale OCR checkpoints', async () => {
  const { db, fileId, readOperation } = setup();
  Object.assign(db.state.files[0], { suppliedJsonOnly: true, sourceDocument: 'verified-source.json', sourcePageCount: 1, sourcePageCountEvidence: 'reviewer-confirmed', totalPages: 4, completedPages: [1] });
  assert.equal((await compactVerifiedPdf(db, fileId, { readOperation })).compacted, true);
  assert.equal(db.state.files[0].sourcePageCount, 1);
  assert.equal(db.state.files[0].sourcePageCountEvidence, 'reviewer-confirmed');
});

test('a JSON-only label without page verification does not authorize cleanup', () => {
  const { file, row } = setup();
  assert.equal(pdfRetentionEligible({ ...file, suppliedJsonOnly: true }, [row]), false);
  assert.equal(pdfRetentionEligible({ ...file, suppliedJsonOnly: true, sourceDocument: 'source.json', sourcePageCount: 1, sourcePageCountEvidence: 'unverified' }, [row]), false);
});

test('remote ERP readback does not hold the OCR extraction queue', async () => {
  const { db, fileId, readOperation } = setup();
  const result = await compactVerifiedPdf(db, fileId, { readOperation: async id => {
    assert.equal(db.state.pdf_extraction_locks.length, 0);
    return readOperation(id);
  } });
  assert.equal(result.compacted, true);
});

test('an extraction starting during ERP readback wins the queue; cleanup waits safely', async () => {
  const { db, fileId, readOperation } = setup();
  const result = await compactVerifiedPdf(db, fileId, { readOperation: async id => {
    db.state.pdf_extraction_locks.push({ _id: 'queue', owner: 'extractor', expiresAt: new Date(Date.now() + 60000) });
    return readOperation(id);
  } });
  assert.equal(result.reason, 'extraction_busy');
  assert.ok(db.state.entries[0].rawText);
  assert.equal(db.state.pdf_extraction_locks[0].owner, 'extractor');
});

test('missing/mismatched ERP completion evidence leaves every source byte untouched', async () => {
  for (const changes of [{ id: 999 }, { completedQty: 90 }, { workDate: '2026-05-02' }, { shift: 'Day', remarks: 'attempt-1 Shift: Day' }, { actualMachineId: 10 }, { remarks: 'different attempt' }]) {
    const { db, fileId, completion } = setup();
    const result = await compactVerifiedPdf(db, fileId, { readOperation: async () => ({ code: 200, body: { completions: [{ ...completion, ...changes }] } }) });
    assert.equal(result.compacted, false);
    assert.ok(db.state.entries[0].autoReadiness);
    assert.equal(db.state.pdf_extraction_pages.length, 1);
    assert.equal(db.state.files[0].storageCompactedAt, undefined);
  }
});

test('concurrent source edits between ERP readback and transaction prevent cleanup', async () => {
  const { db, fileId, completion } = setup();
  const result = await compactVerifiedPdf(db, fileId, { readOperation: async () => {
    db.state.entries[0].reviewNote = 'Concurrent correction';
    return { code: 200, body: { completions: [completion] } };
  } });
  assert.equal(result.reason, 'source_changed');
  assert.ok(db.state.entries[0].rawText);
});

test('transaction failures roll back cleared fields and deleted checkpoints', async () => {
  const { db, fileId, readOperation } = setup();
  const collection = db.collection.bind(db);
  db.collection = name => name === 'ai_usage' ? { updateMany: async () => { throw Error('Simulated transaction failure'); } } : collection(name);
  await assert.rejects(compactVerifiedPdf(db, fileId, { readOperation }), /Simulated transaction failure/);
  assert.ok(db.state.entries[0].rawText);
  assert.equal(db.state.pdf_extraction_pages.length, 1);
  assert.equal(db.state.files[0].storageCompactedAt, undefined);
  assert.equal(db.state.pdf_extraction_locks.length, 0);
});

test('missing row matches or file completion marker abort the entire cleanup transaction', async () => {
  for (const target of ['entries', 'files']) {
    const { db, fileId, readOperation } = setup();
    const collection = db.collection.bind(db);
    db.collection = name => {
      const store = collection(name);
      if (name === target) {
        const method = target === 'entries' ? 'bulkWrite' : 'updateOne';
        const execute = store[method].bind(store);
        store[method] = async (...args) => { await execute(...args); return { matchedCount: 0 }; };
      }
      return store;
    };
    await assert.rejects(compactVerifiedPdf(db, fileId, { readOperation }), /rolled back/);
    assert.ok(db.state.entries[0].rawText);
    assert.equal(db.state.pdf_extraction_pages.length, 1);
    assert.equal(db.state.files[0].storageCompactedAt, undefined);
  }
});

test('an active extraction lock defers cleanup without any ERP calls', async () => {
  const { db, fileId } = setup();
  db.state.pdf_extraction_locks = [{ _id: 'queue', owner: 'extractor', expiresAt: new Date(Date.now() + 60000) }];
  let calls = 0;
  const result = await compactVerifiedPdf(db, fileId, { readOperation: async () => { calls++; } });
  assert.equal(result.reason, 'extraction_busy');
  assert.equal(calls, 0);
  assert.ok(db.state.entries[0].rawText);
});

test('a compacted PDF rejects explicit re-extraction before any PDF download or AI call', async () => {
  const { db, fileId } = setup();
  db.state.files[0].storageCompactedAt = new Date();
  let downloads = 0, aiCalls = 0;
  const { extractQueuedPdf } = await applicationModule('src/lib/extract-queued-pdf.js', {
    database: async () => db,
    recoverStaleExtractions: async () => {},
    downloadDrivePdf: async () => { downloads++; throw Error('Must not download'); },
    requireAiConnection: async () => { aiCalls++; throw Error('Must not extract'); },
    createStepTimer: () => ({ mark() {}, finish() {}, measure: (_label, work) => work() }),
    errorResponse: error => Response.json({ error: error.message }, { status: 500 }),
  }, new Set(['src/lib/mongodb.js', 'src/lib/extraction-policy.js', 'src/lib/drive.js', 'src/lib/ai-settings.js', 'src/lib/step-timing.mjs', 'src/lib/http.js']));
  const response = await extractQueuedPdf(new Request('http://local/extract', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reextract: true }) }), { params: Promise.resolve({ id: String(fileId) }) });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /verified in ERP/);
  assert.equal(downloads, 0);
  assert.equal(aiCalls, 0);
});
