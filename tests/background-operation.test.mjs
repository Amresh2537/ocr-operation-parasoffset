import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { backgroundEligible, waitForOperation } from '../src/lib/background-operation-client.mjs';
import { requestJson } from '../src/lib/client-request.mjs';

function harness() {
  const state = { workspace_operations: [] }, callbacks = [];
  const db = memorySaveDb(state);
  globalThis.__operationTest = { db, callbacks };
  const services = {
    database: async () => globalThis.__operationTest.db,
    requireErpSession: async () => ({ user: { userId: 7 } }),
    after: callback => globalThis.__operationTest.callbacks.push(callback),
    errorResponse: error => Response.json({ error: error.message }, { status: error.status || 500 }),
  };
  const overrides = new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/http.js', 'next/server']);
  return { state, callbacks, services, overrides };
}
const allAccess = { enabled: true, admin: true, modes: ['pdf', 'plates', 'dispatch'] };
const request = () => new Request('http://local/api/imports/abc/extract', { method: 'POST', headers: { 'x-background-operation': '1' } });

test('slow operations acknowledge before work, persist results, isolate owners and execute once', async () => {
  const h = harness();
  const { backgroundOperation, operationSnapshot } = await applicationModule('src/lib/background-operation.js', h.services, h.overrides);
  let calls = 0;
  const response = await backgroundOperation(request(), async () => { calls++; return Response.json({ rows: ['latest'] }); });
  assert.equal(response.status, 202);
  assert.equal(calls, 0);
  const { operation } = await response.json();
  assert.equal((await operationSnapshot(operation.id, 8, allAccess)).status, 404);
  assert.equal((await (await operationSnapshot(operation.id, 7, allAccess)).json()).status, 'QUEUED');
  await h.callbacks[0]();
  await h.callbacks[0]();
  assert.equal(calls, 1);
  assert.deepEqual(await (await operationSnapshot(operation.id, 7, allAccess)).json(), { status: 'FINISHED', httpStatus: 200, result: { rows: ['latest'] } });
  assert.equal(h.state.workspace_operations.length, 1);
  assert.equal(h.state.workspace_operations[0].workspace, 'pdf');
  assert.equal(await backgroundOperation(new Request('http://local/work'), () => { throw Error('Must not run'); }), null);
});

test('worker errors and interrupted work remain explicit and are never replayed by polling', async () => {
  const h = harness();
  const { backgroundOperation, operationSnapshot } = await applicationModule('src/lib/background-operation.js', h.services, h.overrides);
  let calls = 0;
  const response = await backgroundOperation(request(), async () => { calls++; throw Object.assign(Error('Review required'), { status: 409 }); });
  const { operation } = await response.json();
  await h.callbacks[0]();
  const result = await (await operationSnapshot(operation.id, 7, allAccess)).json();
  assert.equal(result.httpStatus, 409);
  assert.equal(result.result.error, 'Review required');
  h.state.workspace_operations[0].status = 'RUNNING';
  h.state.workspace_operations[0].deadline = new Date(0);
  assert.equal((await operationSnapshot(operation.id, 7, allAccess)).status, 409);
  assert.equal((await operationSnapshot(operation.id, 7, allAccess)).status, 409);
  assert.equal(calls, 1);
});

test('PDF, plate and dispatch routes all acknowledge work without waiting for extraction or ERP checks', async () => {
  for (const [path, input] of [
    ['src/app/api/imports/[id]/extract/route.js', { automatic: true }],
    ['src/app/api/plates/automation/route.js', { stage: 'process' }],
    ['src/app/api/plates/imports/[id]/extract/route.js', null],
    ['src/app/api/dispatch/review/route.js', null],
    ['src/app/api/plates/match/route.js', { rows: [{ page: 1, rawText: 'Register row', action: 'made', uncertainties: [], ...Object.fromEntries(['jobNumber', 'jobDescription', 'component', 'sets', 'colours', 'writtenPlates', 'size', 'specifications', 'workDate'].map(key => [key, null])) }] }],
  ]) {
    const h = harness();
    if (path === 'src/app/api/dispatch/review/route.js') h.state.dispatch_lines = [{
      _id: new ObjectId(), sourcePresent: true, voucherDate: '2026-12-02', processingState: 'UNPROCESSED',
    }];
    let calls = 0;
    Object.assign(h.services, {
      hasErpSession: async () => true, canAccessDispatch: async () => true,
      extractQueuedPdf: async req => { calls++; assert.deepEqual(await req.json(), input); return Response.json({ message: 'Extracted' }); },
      automatePlates: async () => { calls++; return { status: 'completed' }; },
      extractPlateImport: async () => { calls++; return { _id: 'register' }; },
      plateId: id => id, publicPlateImport: record => record,
      erpSession: async () => ({ user: { userId: 7 } }),
      processDispatchLines: async () => { calls++; return []; },
      matchPlateRows: async () => { calls++; return [{ candidates: [] }]; },
    });
    ['src/lib/extract-queued-pdf.js', 'src/lib/mode.js', 'src/lib/plate-automation-service.js', 'src/lib/plate-import.js', 'src/lib/plate-processing.js', 'src/lib/dispatch-processing.js', 'src/lib/plate-matching.js'].forEach(value => h.overrides.add(value));
    const { POST } = await applicationModule(path, h.services, h.overrides);
    const response = await POST(new Request('http://local/api/work', { method: 'POST', headers: { 'x-background-operation': '1', 'Content-Type': 'application/json' }, body: input ? JSON.stringify(input) : undefined }), { params: Promise.resolve({ id: 'register' }) });
    assert.equal(response.status, 202, path);
    assert.equal(calls, 0, path);
    assert.equal(h.callbacks.length, 1, path);
    await h.callbacks[0](); assert.equal(calls, 1, path);
  }
});

test('polling preserves the original result and failure details without starting more work', async () => {
  const operation = { statusUrl: '/api/operations/11111111-1111-1111-1111-111111111111' };
  const snapshots = [{ status: 'QUEUED' }, { status: 'RUNNING' }, { status: 'FINISHED', httpStatus: 200, result: { import: { id: 'ready' } } }];
  assert.deepEqual(await waitForOperation(operation, async () => snapshots.shift(), { pause: async () => {} }), { import: { id: 'ready' } });
  await assert.rejects(waitForOperation(operation, async () => ({ status: 'FINISHED', httpStatus: 409, result: { error: 'Review required', issues: ['quantity'] } })), error => error.status === 409 && error.issues[0] === 'quantity');
  await assert.rejects(waitForOperation({ statusUrl: 'https://other.invalid' }, () => { throw Error('Must not fetch'); }), /Invalid processing status/);
  for (const url of ['/api/imports/abc/extract', '/api/plates/imports/abc/extract', '/api/plates/automation', '/api/plates/match', '/api/dispatch/review']) assert.equal(backgroundEligible(url, 'POST'), true);
  for (const url of ['/api/plates/imports/abc/save', '/api/dispatch/lines/abc', '/api/entries/abc/save']) assert.equal(backgroundEligible(url, 'POST'), false);
});

test('closing a page cancels polling without aborting or replaying accepted processing', async t => {
  let posts = 0, polls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options.method === 'POST') {
      posts++; assert.equal(options.headers.get('x-background-operation'), '1');
      return Response.json({ operation: { statusUrl: '/api/operations/11111111-1111-1111-1111-111111111111' } }, { status: 202 });
    }
    polls++;
    return Response.json({ status: 'RUNNING' });
  });
  const controller = new AbortController();
  const pending = requestJson('/api/imports/abc/extract', { method: 'POST', signal: controller.signal });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await new Promise(resolve => setTimeout(resolve, 10));
  controller.abort();
  await rejected;
  assert.equal(posts, 1);
  assert.equal(polls, 1);
});

test('logical view retirement stops polling without a native abort or another processing POST', async t => {
  let active = true, posts = 0, polls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal('isActive' in options, false, 'lifetime callback is not a transport option');
    if (options.method === 'POST') {
      posts++;
      return Response.json({ operation: { statusUrl: '/api/operations/11111111-1111-1111-1111-111111111111' } }, { status: 202 });
    }
    polls++; active = false;
    return Response.json({ status: 'RUNNING' });
  });
  assert.equal(await requestJson('/api/dispatch/review', { method: 'POST', isActive: () => active }), undefined);
  assert.equal(posts, 1); assert.equal(polls, 1);
  assert.equal(await requestJson('/api/dispatch/review', { method: 'POST', isActive: () => active }), undefined);
  assert.equal(posts, 1, 'an inactive view cannot start new work');
});

test('retiring while waiting between operation polls prevents another read', async () => {
  let active = true, polls = 0;
  const result = await waitForOperation({ statusUrl: '/api/operations/11111111-1111-1111-1111-111111111111' }, async () => {
    polls++; return { status: 'RUNNING' };
  }, { isActive: () => active, pause: async () => { active = false; } });
  assert.equal(result, undefined);
  assert.equal(polls, 1);
});

test('temporary status request failures retry only polling and do not lose the extraction result', async () => {
  const operation = { statusUrl: '/api/operations/11111111-1111-1111-1111-111111111111' };
  let reads = 0;
  const read = async () => {
    if (++reads < 3) throw Object.assign(Error('Timed out'), { code: 'REQUEST_TIMEOUT' });
    return { status: 'FINISHED', httpStatus: 200, result: { message: 'Extracted' } };
  };
  assert.deepEqual(await waitForOperation(operation, read, { pause: async () => {} }), { message: 'Extracted' });
  assert.equal(reads, 3);
  reads = 0;
  await assert.rejects(waitForOperation(operation, async () => { reads++; throw Object.assign(Error('Busy'), { status: 503 }); }, { pause: async () => {} }), /Check the document or queue/);
  assert.equal(reads, 3);
  reads = 0;
  await assert.rejects(waitForOperation(operation, async () => { reads++; throw Object.assign(Error('Login required'), { status: 401 }); }, { pause: async () => {} }), /Login required/);
  assert.equal(reads, 1);
});

test('long operations back off status reads to ten seconds and preserve the final result', async () => {
  const pauses = [];
  let reads = 0;
  const result = await waitForOperation({ statusUrl: '/api/operations/11111111-1111-1111-1111-111111111111' },
    async () => ++reads <= 6 ? { status: 'RUNNING' } : { status: 'FINISHED', httpStatus: 200, result: { rows: ['done'] } },
    { pause: async ms => { pauses.push(ms); } });
  assert.deepEqual(pauses, [1500, 3000, 6000, 10000, 10000, 10000]);
  assert.deepEqual(result, { rows: ['done'] });
  assert.equal(reads, 7);
});

test('background tabs poll accepted work less often without cancelling or replaying it', async t => {
  const originalDocument = globalThis.document;
  globalThis.document = { hidden: true };
  t.after(() => { if (originalDocument === undefined) delete globalThis.document; else globalThis.document = originalDocument; });
  let reads = 0;
  const pauses = [];
  await waitForOperation({ statusUrl: '/api/operations/11111111-1111-1111-1111-111111111111' },
    async () => ++reads === 1 ? { status: 'RUNNING' } : { status: 'FINISHED', httpStatus: 200, result: {} },
    { pause: async ms => { pauses.push(ms); } });
  assert.deepEqual(pauses, [15000]);
  assert.equal(reads, 2);
});

test('empty dispatch review responds directly without creating or polling a background operation', async () => {
  const h = harness();
  let calls = 0;
  Object.assign(h.services, { canAccessDispatch: async () => true, processDispatchLines: async () => { calls++; return []; } });
  h.overrides.add('src/lib/mode.js'); h.overrides.add('src/lib/dispatch-processing.js');
  const { POST } = await applicationModule('src/app/api/dispatch/review/route.js', h.services, h.overrides);
  const response = await POST(new Request('http://local/api/dispatch/review', { method: 'POST', headers: { 'x-background-operation': '1' } }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { results: [] });
  assert.equal(h.callbacks.length, 0);
  assert.equal(h.state.workspace_operations.length, 0);
  assert.equal(calls, 0);
});

test('queued dispatch work rechecks access before processing and never posts automatically', async () => {
  const h = harness();
  h.state.dispatch_lines = [{ _id: new ObjectId(), sourcePresent: true, voucherDate: '2026-12-02', processingState: 'UNPROCESSED' }];
  let allowed = true, processed = 0;
  Object.assign(h.services, {
    canAccessDispatch: async () => allowed,
    erpSession: async () => ({ user: { userId: 7 } }),
    processDispatchLines: async (_db, ids, options) => { processed++; assert.equal(ids.length, 1); assert.equal(options.autoPost, false); return []; },
  });
  h.overrides.add('src/lib/mode.js'); h.overrides.add('src/lib/dispatch-processing.js');
  const { POST } = await applicationModule('src/app/api/dispatch/review/route.js', h.services, h.overrides);
  const response = await POST(new Request('http://local/api/dispatch/review', { method: 'POST', headers: { 'x-background-operation': '1' } }));
  assert.equal(response.status, 202);
  allowed = false;
  await h.callbacks[0]();
  assert.equal(processed, 0);
  assert.equal(h.state.workspace_operations[0].httpStatus, 403);
});
