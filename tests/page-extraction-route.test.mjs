import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

test('route saves incomplete rows, resumes one page, keeps earlier pages, and completes empty pages', async () => {
  const fileId = new ObjectId();
  const state = { files: [{ _id: fileId, name: 'printing-new.pdf', driveFileId: 'drive-id', status: 'FAILED', attempts: 3 }], entries: [] };
  const db = memorySaveDb(state);
  db.client = { startSession: () => ({ withTransaction: callback => callback(), endSession: async () => {} }) };
  let complete = false;
  const services = {
    database: async () => db, hasErpSession: async () => true,
    automaticExtractionEligible: () => false,
    requireAiConnection: async () => ({ provider: 'test', model: 'test' }),
    acquireExtractionLock: async () => true, releaseExtractionLock: async () => {}, recoverStaleExtractions: async () => {}, MAX_EXTRACTION_ATTEMPTS: 3,
    downloadDrivePdf: async () => Buffer.from('%PDF-test'), getWorkspaceSkills: async () => ({}),
    createStepTimer: () => ({ mark() {}, finish() {},measure:(_step,action)=>action() }),
    errorResponse: error => Response.json({ error: error.message }, { status: 500 }),
    async extractNextProductionPage(buffer, file) {
      const page = file.completedPages?.includes(1) ? 2 : 1;
      return { complete, page, totalPages: 2, completedPages: file.completedPages || [], warnings: complete ? [] : ['some rows remain'],
        entries: page === 2 ? [] : [
          { page: 1, sourceRow: 'Page 1 Section A Row 1', rawText: 'Header: SM102 Day | Section: Job No 961 | Row: 500', processType: 'PRINTING', quantity: 500 },
          { page: 1, sourceRow: 'Page 1 Row 2', rawText: 'Header: SM102 Day | Section: Job No 961 | Row: Ram Sewak 9 am to 9 pm', processType: 'PRINTING', jobNumber: 961, quantity: 500 },
        ] };
    },
  };
  const overrides = new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/ai-settings.js', 'src/lib/auto-extraction.mjs', 'src/lib/extraction-policy.js', 'src/lib/drive.js', 'src/lib/workspace-skills.js', 'src/lib/extractor.js', 'src/lib/http.js', 'src/lib/step-timing.mjs']);
  const { POST } = await applicationModule('src/app/api/imports/[id]/extract/route.js', services, overrides);
  const call = body => POST(new Request('http://mock/extract', { method: 'POST', ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) }), { params: Promise.resolve({ id: String(fileId) }) });
  let response = await call();
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  assert.equal(state.files[0].status, 'PARTIAL');
  assert.equal(state.entries.length, 1);
  assert.match(state.files[0].warnings.join(' '), /Excluded 1 worker/);
  assert.equal(state.pdf_extraction_pages[0].result.entries.length, 2, 'Raw checkpoint retains excluded evidence for audit');
  assert.deepEqual(state.files[0].completedPages, []);
  complete = true;
  response = await call();
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  assert.equal(state.files[0].status, 'QUEUED');
  assert.deepEqual(state.files[0].completedPages, [1]);
  assert.equal(state.entries.length, 1);
  state.files[0].status = 'PARTIAL';
  state.files[0].pageAttempts = 3;
  response = await call();
  assert.equal(response.status, 409);
  assert.deepEqual(state.files[0].completedPages, [1]);
  response = await call({ automatic: true, resetRetries: true });
  assert.equal(response.status, 409);
  assert.equal(state.files[0].pageAttempts, 3, 'automatic calls must not reset an exhausted retry budget');
  state.files.push({ _id: new ObjectId(), status: 'EXTRACTING', name: 'another.pdf' });
  response = await call({ queueRetry: true });
  assert.equal(response.status, 200);
  assert.equal(state.files[0].status, 'QUEUED');
  assert.equal(state.files[0].pageAttempts, 0);
  assert.deepEqual(state.files[0].completedPages, [1]);
  assert.equal(state.entries.length, 1);
  state.files.pop();
  state.files.push({ _id: new ObjectId(), status: 'DUPLICATE', contentHash: state.files[0].contentHash,
    duplicateOfFileId: fileId, name: 'reuploaded-copy.pdf' });
  response = await call();
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  assert.equal(state.files[0].status, 'EXTRACTED');
  assert.deepEqual(state.files[0].completedPages, [1, 2]);
  assert.equal(state.entries.length, 1, 'blank page must not erase saved rows');
  assert.equal(state.entries[0].documentComplete, true);
});
