import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { ObjectId } from 'mongodb';
import { readPdfStream } from '../src/lib/pdf-download.mjs';
import { memorySaveDb, cloneDocument } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { sessionSecret } from '../src/lib/session-secret.mjs';

test('production signing secret rejects short or reused service credentials', () => {
  const original = { NODE_ENV: process.env.NODE_ENV, ERP_SESSION_SECRET: process.env.ERP_SESSION_SECRET, ERP_AUTH_SERVICE_KEY: process.env.ERP_AUTH_SERVICE_KEY };
  try {
    process.env.NODE_ENV = 'production';
    process.env.ERP_SESSION_SECRET = 'short';
    assert.throws(sessionSecret, /at least 32/);
    process.env.ERP_AUTH_SERVICE_KEY = 'long-service-key-that-must-not-sign-user-sessions';
    process.env.ERP_SESSION_SECRET = process.env.ERP_AUTH_SERVICE_KEY;
    assert.throws(sessionSecret, /independent/);
    process.env.ERP_SESSION_SECRET = 'independent-test-secret-with-at-least-32-characters';
    assert.equal(sessionSecret(), process.env.ERP_SESSION_SECRET);
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('PDF streaming rejects oversized bodies without consuming the rest', async () => {
  let chunksRead = 0;
  const body = Readable.from((async function* () {
    for (const chunk of ['%PDF', ...Array(100).fill('12345')]) { chunksRead++; yield Buffer.from(chunk); }
  })(), { highWaterMark: 1 });
  await assert.rejects(readPdfStream(body, { maxBytes: 8 }), /exceeds/);
  assert.ok(chunksRead <= 3, 'Node may prefetch one chunk, but must not consume the rest');
  assert.equal(body.destroyed, true);
});

test('PDF streaming rejects declared oversize, empty and non-PDF; accepts a chunked PDF', async () => {
  for (const [data, options, message] of [
    ['%PDF', { contentLength: 100 }, /exceeds/], ['', {}, /empty/], ['html', {}, /valid PDF/],
  ]) await assert.rejects(readPdfStream(Readable.from([Buffer.from(data)]), { maxBytes: 16, ...options }), message);
  const pdf = await readPdfStream(Readable.from([Buffer.from('%P'), Buffer.from('DF-1.7')]), { maxBytes: 16 });
  assert.equal(pdf.toString(), '%PDF-1.7');
});

test('stalled PDF body is cancelled when the download deadline expires', async () => {
  let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; } });
  const controller = new AbortController();
  const pending = readPdfStream(body, { maxBytes: 16, signal: controller.signal });
  controller.abort(new Error('download deadline'));
  await assert.rejects(pending, /deadline/);
  assert.equal(cancelled, true);
});

test('Mongo connection failure is shared, cleared and followed by a successful reconnect', async () => {
  delete globalThis.__parasMongoPromise;
  delete globalThis.__parasMongoIndexPromise;
  const oldUri = process.env.MONGODB_URI;
  process.env.MONGODB_URI = 'mongodb://test.invalid';
  let connections = 0, closes = 0;
  const fakeDb = { collection: () => ({ createIndex: async () => 'index' }) };
  class MongoClient {
    async connect() { if (++connections === 1) throw Error('temporary outage'); return this; }
    async close() { closes++; }
    db() { return fakeDb; }
  }
  try {
    const { database } = await applicationModule('src/lib/mongodb.js', { MongoClient, ensureLiveSaveIndex: async () => {} }, new Set(['mongodb', 'src/lib/live-save-index.mjs']));
    const first = await Promise.allSettled([database(), database()]);
    assert.ok(first.every(result => result.status === 'rejected'));
    assert.equal(connections, 1); assert.equal(closes, 1);
    assert.equal(await database(), fakeDb); assert.equal(connections, 2);
  } finally {
    if (oldUri === undefined) delete process.env.MONGODB_URI; else process.env.MONGODB_URI = oldUri;
    delete globalThis.__parasMongoPromise; delete globalThis.__parasMongoIndexPromise;
  }
});

const { persistExtraction } = await applicationModule('src/lib/extraction-store.mjs', {}, new Set());
function extractionFixture(failure) {
  const fileId = new ObjectId();
  const state = { files: [{ _id: fileId, name: 'register.pdf', status: 'EXTRACTING', extractionClaimId: 'owner' }], entries: [
    { _id: new ObjectId(), fileId, rowIndex: 0, page: 1, sourceRow: 'Row 1', status: 'SAVED', completionId: 123 },
    { _id: new ObjectId(), fileId, rowIndex: 1, page: 1, sourceRow: 'Row 2', status: 'PENDING_REVIEW' },
  ] };
  const db = memorySaveDb(state);
  const collection = db.collection.bind(db);
  db.collection = name => {
    const result = collection(name);
    if (failure === 'insert' && name === 'entries') result.insertMany = async () => { throw Error('injected insert failure'); };
    if (failure === 'file' && name === 'files') result.updateOne = async () => { throw Error('injected file failure'); };
    return result;
  };
  // Protocol mock only; real rollback and indexes are checked by the Mongo suite.
  db.client = { startSession: () => ({
    async withTransaction(callback) {
      const before = cloneDocument(state);
      try { return await callback(); } catch (error) { Object.assign(state, before); throw error; }
    }, async endSession() {},
  }) };
  return { db, state, input: { fileId, claimId: 'owner',
    preparedEntries: [{ entry: { page: 1, sourceRow: 'Row 3', quantity: 7 }, rowIndex: 0, fingerprint: 'new' }],
    filePatch: { status: 'EXTRACTED', documentComplete: true, warnings: [], extractorVersion: 'test' },
  } };
}

test('extraction replacement preserves saved identity when the new array index collides', async () => {
  const { db, state, input } = extractionFixture();
  const saved = cloneDocument(state.entries[0]);
  const result = await persistExtraction(db, input);
  assert.equal(result.protectedCount, 1); assert.equal(result.replacementCount, 1);
  assert.deepEqual(state.entries[0], saved);
  assert.equal(state.entries[1].rowIndex, 1);
  assert.equal(state.files[0].status, 'EXTRACTED');
});

test('one AI page repeating the same physical row does not create duplicate stored rows',async()=>{
  const {db,state,input}=extractionFixture();
  const first=input.preparedEntries[0];
  const repeated={...first,rowIndex:1};
  const separate={entry:{...first.entry,sourceRow:'Row 4'},rowIndex:2,fingerprint:'separate-row'};
  const result=await persistExtraction(db,{...input,preparedEntries:[first,repeated,separate]});
  assert.equal(result.replacementCount,2);
  assert.equal(state.entries.filter(row=>row.sourceRow==='Row 3').length,1);
  assert.equal(state.entries.filter(row=>row.sourceRow==='Row 4').length,1,'Equal quantities on distinct physical rows must survive');
});

test('extraction rollback preserves old rows on insert or file-update failure', async () => {
  for (const failure of ['insert', 'file']) {
    const { db, state, input } = extractionFixture(failure);
    const before = cloneDocument(state);
    await assert.rejects(persistExtraction(db, input), /injected/);
    assert.deepEqual(state, before);
  }
});

test('extraction rejects a stale owner before replacing any rows', async () => {
  const { db, state, input } = extractionFixture();
  const before = cloneDocument(state);
  await assert.rejects(persistExtraction(db, { ...input, claimId: 'expired' }), error => error.status === 409);
  assert.deepEqual(state, before);
});

test('page checkpoints keep other pages and saved rows; partial-page retry deduplicates without losing earlier output', async () => {
  const { db, state, input } = extractionFixture();
  const original = cloneDocument(state.entries);
  const pageRow = { entry: { page: 2, sourceRow: 'Page 2 Row 1', quantity: 7 }, rowIndex: 0, fingerprint: 'page-two' };
  await persistExtraction(db, { ...input, preparedEntries: [pageRow], pageScope: 2, partialPage: true,
    filePatch: { ...input.filePatch, status: 'PARTIAL', documentComplete: false } });
  assert.equal(state.entries.length, 3);
  assert.deepEqual(state.entries.slice(0, 2), original);
  assert.equal(state.files[0].status, 'PARTIAL');
  state.files[0].status = 'EXTRACTING'; state.files[0].extractionClaimId = 'owner';
  await persistExtraction(db, { ...input, preparedEntries: [pageRow], pageScope: 2, partialPage: true,
    filePatch: { ...input.filePatch, status: 'PARTIAL', documentComplete: false } });
  assert.equal(state.entries.length, 3, 'same physical row must not be duplicated on resume');
  state.files[0].status = 'EXTRACTING'; state.files[0].extractionClaimId = 'owner';
  await persistExtraction(db, { ...input, preparedEntries: [pageRow], pageScope: 2 });
  assert.equal(state.entries.length, 3);
  assert.deepEqual(state.entries[0], { ...original[0], documentComplete: true, documentWarnings: [] });
  assert.ok(state.entries.every(row => row.documentComplete));
});

test('memory helper returns detached documents and fails on unsupported updates', async () => {
  const state = { entries: [{ _id: 'row', nested: { value: 1 } }] };
  const entries = memorySaveDb(state).collection('entries');
  const row = await entries.findOne({ _id: 'row' }); row.nested.value = 2;
  assert.equal(state.entries[0].nested.value, 1);
  await assert.rejects(entries.updateOne({ _id: 'row' }, { $rename: { nested: 'other' } }), /Unsupported/);
});
