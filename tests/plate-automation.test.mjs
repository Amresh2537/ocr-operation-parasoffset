import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server.js';
import { proxy } from '../src/proxy.js';
import { runPlateAutomation, plateAutomationEnabled, plateAutomationState } from '../src/lib/plate-automation.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const folder = 'https://drive.google.com/drive/folders/plate-folder';
const secret = 'plate-automation-test-secret-longer-than-32-characters';
const pdf = { id: 'register-one', name: 'register.pdf', mimeType: 'application/pdf', modifiedTime: '2026-10-15T00:00:00Z', size: 100 };
const actor = { userId: '7', displayName: 'Reviewer' };
function setup(state = {}) {
  const db = memorySaveDb(state), calls = [];
  return { db, calls, stage: 'scan', link: folder, actor,
    list: async () => [pdf], aiReady: async () => true,
    importFile: async file => { calls.push(['import', file.driveFileId]); const record = { _id: 'register', status: 'uploaded', automaticExtraction: true }; db.state.plate_imports = [record]; return record; },
    extract: async id => { calls.push(['extract', id]); db.state.plate_imports.find(r => r._id === id).status = 'review'; return { _id: id, status: 'review' }; },
  };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('a checked empty plate folder persists; supported registers queue once while unsupported/oversized files are excluded', async () => {
  const h = setup();
  await runPlateAutomation({ ...h, list: async () => [] });
  assert.equal(h.db.state.app_settings[0].folder, folder);
  const files = [pdf, { ...pdf, id: 'unsupported', mimeType: 'image/heic' }, { ...pdf, id: 'large', size: 16 * 1024 * 1024 }];
  const first = await runPlateAutomation({ ...h, link: undefined, list: async () => files });
  assert.equal(first.added, 1); assert.equal(first.skippedLarge, 1);
  assert.equal((await runPlateAutomation(h)).added, 0);
  assert.equal(h.db.state.plate_drive_queue.length, 1);
  assert.equal(h.calls.length, 0, 'scanning must never call AI');
  await runPlateAutomation({ ...h, list: async () => [{ ...pdf, modifiedTime: 'changed' }] });
  assert.equal(h.db.state.plate_drive_queue.length, 2);
});

test('JPEG, PNG and WebP images are queued and automatically extracted like PDFs without duplicate calls', async () => {
  for (const mimeType of ['image/jpeg', 'image/png', 'image/webp']) {
    const h = setup(), image = { ...pdf, id: 'image-register', name: 'register-image', mimeType };
    const scan = { ...h, list: async () => [image] };
    assert.equal((await runPlateAutomation(scan)).added, 1);
    assert.equal(h.db.state.plate_drive_queue[0].mimeType, mimeType);
    assert.equal((await runPlateAutomation(scan)).added, 0);
    assert.equal((await runPlateAutomation({ ...h, stage: 'process' })).status, 'completed');
    assert.deepEqual(h.calls, [['import', image.id], ['extract', 'register']]);
    assert.equal((await runPlateAutomation({ ...h, stage: 'process' })).status, 'idle');
  }
});

test('the plate service lists and downloads image bytes using plate mode before extraction', async () => {
  const h = setup(), boundary = [];
  const { automatePlates } = await applicationModule('src/lib/plate-automation-service.js', {
    database: async () => h.db,
    listDrivePdfs: async (link, options) => { boundary.push(['list', link, options]); return [{ ...pdf, id: 'photo', name: 'register.jpeg', mimeType: 'image/jpeg' }]; },
    downloadDrivePdf: async (id, options) => { boundary.push(['download', id, options]); return Buffer.from([0xff, 0xd8, 0xff]); },
    importPlateRegister: async (db, input) => { assert.equal(input.buffer[0], 0xff); assert.equal(input.automaticExtraction, true); return { record: await h.importFile({ driveFileId: input.driveFileId }) }; },
    extractPlateImport: async (db, id) => h.extract(id),
    getAiPublicState: async () => ({ enabled: true, model: 'test-model' }), MAX_PDF_BYTES: 15 * 1024 * 1024,
  }, new Set(['src/lib/mongodb.js', 'src/lib/drive.js', 'src/lib/plate-import.js', 'src/lib/ai-settings.js', 'src/lib/config.js']));
  assert.equal((await automatePlates({ stage: 'scan', link: folder, actor })).added, 1);
  assert.equal((await automatePlates({ stage: 'process' })).status, 'completed');
  assert.deepEqual(boundary, [['list', folder, { plates: true }], ['download', 'photo', { plates: true }]]);
  assert.deepEqual(h.calls, [['import', 'photo'], ['extract', 'register']]);
});

test('queued Drive PDFs import and extract automatically without approval or ERP writes', async () => {
  const h = setup(); await runPlateAutomation(h);
  const result = await runPlateAutomation({ ...h, stage: 'process', link: undefined });
  assert.equal(result.status, 'completed');
  assert.deepEqual(h.calls, [['import', pdf.id], ['extract', 'register']]);
  assert.equal(h.db.state.plate_drive_queue[0].status, 'imported');
  assert.equal(h.db.state.plate_imports[0].status, 'review');
  assert.equal((await runPlateAutomation({ ...h, stage: 'process' })).status, 'idle');
  assert.equal(h.calls.length, 2);
});

test('disconnected AI holds new files without consuming or downloading the queue', async () => {
  const h = setup(); await runPlateAutomation(h);
  assert.equal((await runPlateAutomation({ ...h, stage: 'process', aiReady: async () => false })).status, 'paused');
  assert.equal(h.calls.length, 0);
  assert.equal(h.db.state.plate_drive_queue[0].status, 'queued');
});

test('content duplicates already reviewed, failed or extracting never trigger another paid extraction', async () => {
  for (const status of ['review', 'approved', 'extraction_failed', 'extracting']) {
    const h = setup(); await runPlateAutomation(h);
    const result = await runPlateAutomation({ ...h, stage: 'process', importFile: async () => ({ _id: 'existing', status }) });
    assert.equal(result.duplicate, true);
    assert.equal(h.calls.length, 0);
  }
});

test('processing resumes an imported but unsent PDF and never retries failed AI calls', async () => {
  const h = setup({ plate_imports: [{ _id: 'failed', automaticExtraction: true, status: 'extraction_failed' },
    { _id: 'running', automaticExtraction: true, status: 'extracting' }, { _id: 'ready', automaticExtraction: true, status: 'uploaded' }] });
  assert.equal((await runPlateAutomation({ ...h, stage: 'process' })).importId, 'ready');
  assert.deepEqual(h.calls, [['extract', 'ready']]);
});

test('concurrent tabs and background processing share one worker claim', async () => {
  const h = setup(); await runPlateAutomation(h);
  let release;
  const options = { ...h, stage: 'process', extract: async () => { await new Promise(resolve => { release = resolve; }); return {}; } };
  const first = runPlateAutomation(options); await tick();
  assert.equal((await runPlateAutomation(options)).status, 'busy');
  assert.equal(h.calls.filter(call => call[0] === 'import').length, 1);
  release(); await first;
  assert.equal(h.db.state.plate_automation_locks.length, 0);
});

test('failed downloads surface their error and do not block another queued PDF', async () => {
  const h = setup(); await runPlateAutomation({ ...h, list: async () => [pdf, { ...pdf, id: 'second' }] });
  await assert.rejects(runPlateAutomation({ ...h, stage: 'process', importFile: async () => { throw Error('Drive unavailable'); } }), /Drive unavailable/);
  assert.equal(h.db.state.plate_automation_locks.length, 0);
  const state = await plateAutomationState(h.db);
  assert.equal(state.failures.length, 1); assert.equal(state.queued, 1);
  assert.equal((await runPlateAutomation({ ...h, stage: 'process' })).status, 'completed');
});

test('only stale downloads recover automatically; active downloads stay untouched', async () => {
  const now = new Date();
  const h = setup({ plate_drive_queue: [
    { _id: 'old', status: 'importing', driveFileId: 'old', startedAt: new Date(now - 7 * 60 * 1000), createdAt: new Date(0) },
    { _id: 'active', status: 'importing', driveFileId: 'active', startedAt: now, createdAt: now },
  ] });
  await runPlateAutomation({ ...h, stage: 'process', now });
  assert.deepEqual(h.calls[0], ['import', 'old']);
  assert.equal(h.db.state.plate_drive_queue.find(file => file._id === 'active').status, 'importing');
});

test('explicit Fetch & process retries only a failed download still present in the saved folder', async () => {
  const h = setup(); await runPlateAutomation(h);
  const file = h.db.state.plate_drive_queue[0]; file.status = 'failed'; file.error = 'Drive unavailable';
  await runPlateAutomation(h); assert.equal(file.status, 'failed', 'automatic scans do not retry');
  h.db.state.plate_drive_queue.push({ _id: 'unrelated', status: 'failed', driveFileId: 'removed-file', sourceLink: folder });
  h.db.state.plate_imports = [{ _id: 'failed-ai', status: 'extraction_failed', automaticExtraction: true }];
  await runPlateAutomation({ ...h, retryDownloads: true });
  assert.equal(file.status, 'queued'); assert.equal(file.error, undefined);
  assert.equal(h.db.state.plate_drive_queue.find(file => file._id === 'unrelated').status, 'failed');
  assert.equal(h.db.state.plate_imports[0].status, 'extraction_failed');
  assert.equal(h.calls.length, 0);
});

test('plate cron inherits the existing scheduler flag and supports an explicit override', () => {
  assert.equal(plateAutomationEnabled({ PDF_AUTOMATION_ENABLED: 'true' }), true);
  assert.equal(plateAutomationEnabled({ PDF_AUTOMATION_ENABLED: 'true', PLATE_AUTOMATION_ENABLED: 'false' }), false);
  assert.equal(plateAutomationEnabled({ PLATE_AUTOMATION_ENABLED: 'true' }), true);
  assert.equal(plateAutomationEnabled({}), false);
});

test('plate trigger secret is isolated from logged-in browser routes and rejects invalid stages', async () => {
  const oldSecret = process.env.CRON_SECRET, oldEnabled = process.env.PLATE_AUTOMATION_ENABLED;
  process.env.CRON_SECRET = secret; process.env.PLATE_AUTOMATION_ENABLED = 'true';
  const request = (key = secret, stage = 'scan') => new NextRequest(`https://test.invalid/api/automation/plates?stage=${stage}`, { headers: { authorization: `Bearer ${key}` } });
  let calls = 0;
  const { GET } = await applicationModule('src/app/api/automation/plates/route.js', {
    automatePlates: async () => { calls++; return { status: 'completed' }; }, errorResponse: error => Response.json({ error: error.message }, { status: 500 }),
  }, new Set(['src/lib/plate-automation-service.js', 'src/lib/http.js']));
  try {
    assert.equal((await proxy(request('wrong'))).status, 401);
    assert.equal((await proxy(request())).headers.get('x-middleware-next'), '1');
    assert.equal((await proxy(new NextRequest('https://test.invalid/api/plates/automation', { method: 'POST', headers: { authorization: `Bearer ${secret}` } }))).status, 401);
    assert.equal((await GET(request('wrong'))).status, 401);
    assert.equal((await GET(request(secret, 'bad'))).status, 400);
    process.env.PLATE_AUTOMATION_ENABLED = 'false'; assert.equal((await GET(request())).status, 503);
    process.env.PLATE_AUTOMATION_ENABLED = 'true'; assert.equal((await GET(request())).status, 200);
    assert.equal(calls, 1);
  } finally {
    if (oldSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = oldSecret;
    if (oldEnabled === undefined) delete process.env.PLATE_AUTOMATION_ENABLED; else process.env.PLATE_AUTOMATION_ENABLED = oldEnabled;
  }
});

test('browser automation requires OTP login and validates its request before invoking the worker', async () => {
  let loggedIn = false, options;
  const { POST } = await applicationModule('src/app/api/plates/automation/route.js', {
    requireErpSession: async () => { if (!loggedIn) throw Object.assign(Error('OTP login required'), { status: 401 }); return { user: { userId: 7, displayName: 'Reviewer' } }; },
    automatePlates: async input => { options = input; return { status: 'completed' }; },
    errorResponse: error => Response.json({ error: error.message }, { status: error.status || 400 }),
  }, new Set(['src/lib/erp.js', 'src/lib/plate-automation-service.js', 'src/lib/http.js']));
  const request = body => new Request('https://test.invalid/api/plates/automation', { method: 'POST', body: JSON.stringify(body) });
  assert.equal((await POST(request({ stage: 'scan', link: folder }))).status, 401);
  assert.equal(options, undefined);
  loggedIn = true;
  assert.equal((await POST(request({ stage: 'unknown' }))).status, 400);
  assert.equal(options, undefined);
  assert.equal((await POST(request({ stage: 'scan', link: folder }))).status, 200);
  assert.deepEqual(options, { stage: 'scan', link: folder, actor });
});
