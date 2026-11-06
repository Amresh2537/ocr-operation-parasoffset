import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { NextRequest } from 'next/server.js';
import { proxy } from '../src/proxy.js';
import { automationAuthorized } from '../src/lib/pdf-automation-auth.mjs';
import { runPdfAutomation } from '../src/lib/pdf-automation.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { claudeHttpError } from '../src/lib/ai-provider.mjs';
import { temporaryFailure } from '../src/lib/processing-outcome.mjs';

const secret = 'test-automation-secret-with-at-least-32-characters';
const link = 'https://drive.google.com/drive/folders/test-folder';
let folderScanItems = [];
const request = (key = secret, stage = 'process') => new NextRequest(`https://test.invalid/api/automation/pdf?stage=${stage}`, { headers: { authorization: `Bearer ${key}` } });
function dbFor(state = {}) {
  const db = memorySaveDb(state), collection = db.collection.bind(db);
  db.collection = name => {
    const store = collection(name), update = store.updateOne.bind(store), findOne = store.findOne.bind(store);
    store.updateOne = async (query, change, options) => {
      const existing = await findOne(query);
      const { $setOnInsert, ...rest } = change;
      return update(query, { ...rest, $set: { ...(!existing ? $setOnInsert : {}), ...rest.$set } }, options);
    };
    store.findOne = async (query, options) => options?.sort ? (await store.find(query).sort(options.sort).limit(1).toArray())[0] || null : findOne(query);
    store.bulkWrite = async operations => {
      let upsertedCount = 0;
      for (const { updateOne } of operations) upsertedCount += (await store.updateOne(updateOne.filter, updateOne.update, { upsert: true })).upsertedCount || 0;
      return { upsertedCount };
    };
    return store;
  };
  return db;
}

test('background trigger needs its own secret, never an OTP session or a partial token', async () => {
  const old = process.env.CRON_SECRET;
  process.env.CRON_SECRET = secret;
  try {
    assert.equal(automationAuthorized(request(), ''), false);
    assert.equal(automationAuthorized(request(), 'short'), false);
    assert.equal((await proxy(request('wrong'))).status, 401);
    assert.equal((await proxy(request())).headers.get('x-middleware-next'), '1');
    assert.equal((await proxy(new NextRequest('https://test.invalid/api/imports', { headers: { authorization: `Bearer ${secret}` } }))).status, 401);
    assert.equal((await proxy(new NextRequest('https://test.invalid/api/automation/pdf?stage=process', { method: 'POST', headers: { authorization: `Bearer ${secret}` } }))).status, 401);
  } finally { if (old === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = old; }
});

test('trigger rejects disabled automation and invalid stages before touching the database', async () => {
  const oldSecret = process.env.CRON_SECRET, oldEnabled = process.env.PDF_AUTOMATION_ENABLED;
  const services = { database: async () => assert.fail('Must not access DB') };
  const { GET } = await applicationModule('src/app/api/automation/pdf/route.js', services,
    new Set(['src/lib/mongodb.js', 'src/lib/scan-drive-folder.js', 'src/lib/extract-queued-pdf.js']));
  process.env.CRON_SECRET = secret;
  try {
    process.env.PDF_AUTOMATION_ENABLED = 'false';
    assert.equal((await GET(request('wrong'))).status, 401);
    assert.equal((await GET(request())).status, 503);
    process.env.PDF_AUTOMATION_ENABLED = 'true';
    assert.equal((await GET(request(secret, 'other'))).status, 400);
  } finally {
    if (oldSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = oldSecret;
    if (oldEnabled === undefined) delete process.env.PDF_AUTOMATION_ENABLED; else process.env.PDF_AUTOMATION_ENABLED = oldEnabled;
  }
});

test('an empty approved folder stays registered and later uploads queue exactly once', async () => {
  folderScanItems = [];
  const { scanDriveFolder } = await applicationModule('src/lib/scan-drive-folder.js', {
    listDrivePdfs: async () => folderScanItems, MAX_PDF_BYTES: 15 * 1024 * 1024, EXTRACTION_VERSION: 'test',
  }, new Set(['src/lib/drive.js', 'src/lib/config.js', 'src/lib/prompt.js']));
  const db = dbFor();
  assert.equal((await scanDriveFolder(db, link)).added, 0);
  assert.equal(db.state.pdf_automation_sources[0]._id, link);
  folderScanItems = [{ id: 'new-pdf', name: 'new.pdf', modifiedTime: 'today', size: 10 }];
  assert.equal((await scanDriveFolder(db, link)).added, 1);
  assert.equal((await scanDriveFolder(db, link)).added, 0);
  assert.equal(db.state.files.length, 1);
  assert.equal(db.state.files[0].status, 'QUEUED');
});

test('completed PDF markers skip unchanged Drive files and renamed same-content copies without requeueing', async () => {
  folderScanItems = [
    { id: 'original', name: 'register.pdf', modifiedTime: 'version-1', md5Checksum: 'same-bytes', size: 10 },
    { id: 'copied', name: 'renamed-copy.pdf', modifiedTime: 'version-2', md5Checksum: 'same-bytes', size: 10 },
  ];
  const { scanDriveFolder } = await applicationModule('src/lib/scan-drive-folder.js', {
    listDrivePdfs: async () => folderScanItems, MAX_PDF_BYTES: 15 * 1024 * 1024, EXTRACTION_VERSION: 'test',
  }, new Set(['src/lib/drive.js', 'src/lib/config.js', 'src/lib/prompt.js']));
  const db = dbFor({ files: [{ driveFileId: 'original', name: 'register.pdf', modifiedTime: 'version-1', status: 'EXTRACTED', storageCompactedAt: new Date(), contentMd5: 'same-bytes' }] });
  const result = await scanDriveFolder(db, link);
  assert.equal(result.added, 0);
  assert.equal(result.skippedCompleted, 2);
  assert.equal(db.state.files.length, 1);
  folderScanItems = [{ id: 'original', name: 'register-updated.pdf', modifiedTime: 'version-3', md5Checksum: 'genuinely-new-bytes', size: 11 }];
  assert.equal((await scanDriveFolder(db, link)).added, 1, 'genuinely revised content remains eligible');
  assert.equal(db.state.files.length, 2);
  assert.equal(db.state.files[1].status, 'QUEUED');
});

test('a changed checksum cannot silently match an already completed Drive version', async () => {
  folderScanItems = [{ id: 'original', name: 'changed.pdf', modifiedTime: 'version-1', md5Checksum: 'new-bytes' }];
  const { scanDriveFolder } = await applicationModule('src/lib/scan-drive-folder.js', {
    listDrivePdfs: async () => folderScanItems, MAX_PDF_BYTES: 15 * 1024 * 1024, EXTRACTION_VERSION: 'test',
  }, new Set(['src/lib/drive.js', 'src/lib/config.js', 'src/lib/prompt.js']));
  const db = dbFor({ files: [{ driveFileId: 'original', modifiedTime: 'version-1', status: 'EXTRACTED', storageCompactedAt: new Date(), contentMd5: 'old-bytes' }] });
  await assert.rejects(scanDriveFolder(db, link), error => error.status === 409 && error.reasonCode === 'completed_source_changed');
  assert.equal(db.state.files.length, 1);
  assert.equal(db.state.files[0].contentMd5, 'old-bytes');
});

test('a null cleanup marker does not mark unfinished source content as handled', async () => {
  folderScanItems = [{ id: 'copy', name: 'copy.pdf', modifiedTime: 'version-2', md5Checksum: 'same-bytes' }];
  const { scanDriveFolder } = await applicationModule('src/lib/scan-drive-folder.js', {
    listDrivePdfs: async () => folderScanItems, MAX_PDF_BYTES: 15 * 1024 * 1024, EXTRACTION_VERSION: 'test',
  }, new Set(['src/lib/drive.js', 'src/lib/config.js', 'src/lib/prompt.js']));
  const db = dbFor({ files: [{ driveFileId: 'original', status: 'EXTRACTED', modifiedTime: 'version-1', storageCompactedAt: null, contentMd5: 'same-bytes' }] });
  const result = await scanDriveFolder(db, link);
  assert.equal(result.added, 1);
  assert.equal(result.skippedCompleted, 0);
});

test('scheduled scan restores existing folders, excludes file links, and records status', async () => {
  const db = dbFor({ files: [{ sourceLink: link }, { sourceLink: 'https://drive.google.com/file/d/file-id/view' }] });
  let calls = 0;
  const result = await runPdfAutomation({ db, stage: 'scan', scan: async (receivedDb, folder) => {
    assert.equal(receivedDb, db); assert.equal(folder, link); calls++; return { added: 1 };
  } });
  assert.equal(result.added, 1); assert.equal(calls, 1);
  assert.equal(db.state.pdf_automation_sources.length, 1);
  assert.equal(db.state.app_settings[0].scan.status, 'completed');
  assert.equal(db.state.pdf_extraction_locks.length, 0);
});

test('a failed folder rotates so it cannot starve another source and failures release the trigger lock', async () => {
  const db = dbFor({ pdf_automation_sources: [{ _id: link, lastCheckedAt: new Date(0) }, { _id: `${link}-two`, lastCheckedAt: new Date(0) }] });
  const visited = [];
  await assert.rejects(runPdfAutomation({ db, stage: 'scan', scan: async (db, folder) => { visited.push(folder); throw Error('Drive unavailable'); } }), /Drive unavailable/);
  assert.equal(db.state.app_settings[0].scan.status, 'failed');
  assert.equal(db.state.pdf_extraction_locks.length, 0);
  await runPdfAutomation({ db, stage: 'scan', scan: async (db, folder) => { visited.push(folder); return { added: 0 }; } });
  assert.notEqual(visited[0], visited[1]);
});

test('scheduled processing selects a queued PDF without browser login, passes automatic mode, and preserves blocked files', async () => {
  const id = new ObjectId();
  const db = dbFor({ files: [{ _id: new ObjectId(), name: 'printing (6).pdf', status: 'QUEUED' },
    { _id: new ObjectId(), name: 'bad.pdf', status: 'FAILED', extractionRetryable: false },
    { _id: id, name: 'new.pdf', status: 'QUEUED' }] });
  let recovered = false;
  const result = await runPdfAutomation({ db, stage: 'process', recover: async () => { recovered = true; }, extract: async (req, { params }) => {
    assert.equal(recovered, true); assert.deepEqual(await req.json(), { automatic: true });
    assert.equal((await params).id, String(id)); return Response.json({ message: 'Page saved' });
  } });
  assert.equal(result.status, 'completed'); assert.equal(result.fileId, String(id));
});

test('overlapping trigger invocations cannot process two pages concurrently', async () => {
  const db = dbFor({ files: [{ _id: new ObjectId(), name: 'new.pdf', status: 'QUEUED' }] });
  let resolve, calls = 0;
  const options = { db, stage: 'process', recover: async () => {}, extract: async () => { calls++; await new Promise(done => { resolve = done; }); return Response.json({ message: 'Saved' }); } };
  const first = runPdfAutomation(options);
  await new Promise(done => setImmediate(done));
  assert.equal((await runPdfAutomation(options)).status, 'busy'); assert.equal(calls, 1);
  resolve(); await first;
});

test('transient Claude rate limits remain retryable; invalid schemas do not retry automatically', async () => {
  assert.equal(temporaryFailure(await claudeHttpError(Response.json({ error: { message: 'Rate limited' } }, { status: 429 }), 'test-key')), true);
  assert.equal(temporaryFailure(await claudeHttpError(Response.json({ error: { message: 'Bad schema' } }, { status: 400 }), 'test-key')), false);
});
