import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

let allowed = true, admin = true, calls = [];
const services = {
  canAccessDispatch: async () => allowed,
  erpSession: async () => ({ user: { userId: 7 } }),
  isErpAdminSession: async () => admin,
  database: async () => ({ collection: () => ({ findOne: async () => null }) }),
  receivedPushPreview: async () => { calls.push('preview'); return { queue: [{ secret: 'server-only plan' }], candidates: 3, writesEnabled: false }; },
  receivedPushSnapshot: () => null,
  startReceivedPush: async (_db, actor) => { calls.push(actor); return { status: 'RUNNING' }; },
  stepReceivedPush: async (_db, runId) => { calls.push(runId); return { status: 'COMPLETED' }; },
  endReceivedPush: async () => ({ status: 'STOPPED' }),
  errorResponse: error => Response.json({ error: error.message }, { status: error.status || 400 }),
};
const { GET, POST } = await applicationModule('src/app/api/dispatch/received-push/route.js', services,
  new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/erp.js', 'src/lib/http.js', 'src/lib/dispatch-received-push.js']));
const request = body => new Request('http://local/api/dispatch/received-push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('received-data push preview and writes require dispatch administrator access', async () => {
  for (const access of [{ allowed: false, admin: true }, { allowed: true, admin: false }]) {
    allowed = access.allowed; admin = access.admin; calls = [];
    assert.equal((await GET()).status, 403);
    assert.equal((await POST(request({ action: 'start' }))).status, 403);
    assert.equal(calls.length, 0);
  }
  allowed = true; admin = true;
});

test('preview does not write, hides server plan, and supplied flags cannot authorize posting', async () => {
  calls = [];
  const response = await GET();
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.queue, undefined);
  assert.equal(body.writesEnabled, false);
  assert.deepEqual(calls, ['preview']);
  assert.equal((await POST(request({ action: 'start', reportOnly: false }))).status, 400);
  assert.equal((await POST(request({ action: 'step', runId: 'invalid' }))).status, 400);
  assert.deepEqual(calls, ['preview']);
});

test('explicit start records its operator; subsequent steps reference an existing run', async () => {
  calls = [];
  assert.equal((await POST(request({ action: 'start' }))).status, 200);
  assert.deepEqual(calls[0], { userId: '7', type: 'received-push' });
  const runId = '11111111-1111-4111-8111-111111111111';
  assert.equal((await POST(request({ action: 'step', runId }))).status, 200);
  assert.equal(calls[1], runId);
});
