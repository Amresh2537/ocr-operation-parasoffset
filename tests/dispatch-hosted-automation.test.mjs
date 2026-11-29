import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

let allowed = true, admin = true, enabled = true, scheduled = 0, db;
const services = {
  database: async () => db,
  canAccessDispatch: async () => allowed,
  erpSession: async () => ({ user: { userId: 7 } }),
  isErpAdminSession: async () => admin,
  companyKey: value => String(value || '').trim().toLowerCase(),
  dispatchWritesEnabled: () => enabled,
  receivedPushSnapshot: value => value,
  scheduleReceivedProcessing: () => { scheduled++; },
  errorResponse: error => Response.json({ error: error.message }, { status: error.status || 400 }),
};
const { GET, POST } = await applicationModule('src/app/api/dispatch/automation/route.js', services,
  new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/erp.js', 'src/lib/dispatch-bridge.js',
    'src/lib/dispatch-erp-client.js', 'src/lib/dispatch-received-push.js', 'src/lib/dispatch-hosted-worker.js', 'src/lib/http.js']));
const request = body => new Request('http://local/api/dispatch/automation', { method: 'POST', body: JSON.stringify(body) });
function setup(t) {
  allowed = true; admin = true; enabled = true; scheduled = 0;
  db = memorySaveDb({ dispatch_settings: [] });
  const previous = process.env.TALLY_COMPANY_NAME;
  process.env.TALLY_COMPANY_NAME = 'PARAS';
  t.after(() => { if (previous === undefined) delete process.env.TALLY_COMPANY_NAME; else process.env.TALLY_COMPANY_NAME = previous; });
}

test('all automation status reads share a bounded request cancellation signal', async t => {
  setup(t);
  const optionsSeen = [];
  db = { collection() { return { async findOne(_query, options) {
    optionsSeen.push(options);
    options.signal.throwIfAborted();
    return null;
  } }; } };
  const controller = new AbortController();
  assert.equal((await GET(new Request('http://local/api/dispatch/automation', { signal: controller.signal }))).status, 200);
  assert.equal(optionsSeen.length, 4, 'Policy, heartbeat and both run summaries have limits');
  assert.ok(optionsSeen.every(options => options.maxTimeMS === 8000 && options.signal === optionsSeen[0].signal));
  controller.abort();
  assert.equal(optionsSeen[0].signal.aborted, true);
  assert.equal((await GET(new Request('http://local/api/dispatch/automation', { signal: controller.signal }))).status, 400);
});

test('dashboard reads return structured errors when workspace authorization cannot reach MongoDB', async () => {
  for (const name of ['progress', 'pipeline', 'automation']) {
    const route = await applicationModule(`src/app/api/dispatch/${name}/route.js`, {
      ...services,
      canAccessDispatch: async () => { throw Object.assign(new Error('Database temporarily unavailable.'), { status: 503 }); },
    }, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/erp.js', 'src/lib/dispatch-bridge.js',
      'src/lib/dispatch-erp-client.js', 'src/lib/dispatch-received-push.js', 'src/lib/dispatch-hosted-worker.js', 'src/lib/http.js']));
    const response = await route.GET(new Request(`http://local/api/dispatch/${name}`));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'Database temporarily unavailable.' });
  }
});

test('only dispatch administrators can inspect or enable hosted automatic writes', async t => {
  setup(t);
  for (const role of [{ allowed: false, admin: true }, { allowed: true, admin: false }]) {
    allowed = role.allowed; admin = role.admin;
    assert.equal((await GET()).status, 403);
    assert.equal((await POST(request({ enabled: true }))).status, 403);
  }
  assert.equal(db.state.dispatch_settings.length, 0);
  assert.equal(scheduled, 0);
});

test('activation requires configured company and writes; request fields cannot broaden the source scope', async t => {
  setup(t); enabled = false;
  assert.equal((await POST(request({ enabled: true }))).status, 503);
  enabled = true; delete process.env.TALLY_COMPANY_NAME;
  assert.equal((await POST(request({ enabled: true }))).status, 503);
  process.env.TALLY_COMPANY_NAME = 'PARAS';
  assert.equal((await POST(request({ enabled: true, companyKey: 'another' }))).status, 400);
  assert.equal(db.state.dispatch_settings.length, 0);
});

test('activation records operator and company, schedules work, and stop revokes existing generations', async t => {
  setup(t);
  assert.equal((await POST(request({ enabled: true }))).status, 200);
  const policy = db.state.dispatch_settings[0];
  const firstGeneration = policy.generation;
  assert.equal(policy.companyKey, 'paras');
  assert.equal(policy.enabledBy, '7');
  assert.equal(scheduled, 1);
  assert.equal((await (await GET()).json()).enabled, true);
  enabled = false;
  assert.equal((await POST(request({ enabled: false }))).status, 200, 'Stopping works even when server writes are disabled');
  assert.equal(policy.enabled, false);
  assert.notEqual(policy.generation, firstGeneration);
  assert.equal(scheduled, 1);
});

test('post-response worker catches failures without changing an acknowledged source response', async () => {
  let callback;
  const events = [];
  const worker = await applicationModule('src/lib/dispatch-hosted-worker.js', {
    after: fn => { callback = fn; }, runHostedDispatchWorkers: async () => { throw new Error('Unavailable'); },
  }, new Set(['next/server', 'src/lib/dispatch-received-push.js']));
  const original = console.error;
  console.error = value => events.push(JSON.parse(value));
  try {
    worker.scheduleReceivedProcessing({});
    assert.equal(events.length, 0);
    await callback();
    assert.equal(events[0].event, 'dispatch_received_worker_deferred');
  } finally { console.error = original; }
});

test('status polling requests queue summaries rather than all source fingerprints', async t => {
  setup(t);
  const base = db;
  const reads = [];
  db = { collection(name) {
    if (name !== 'dispatch_push_runs') return base.collection(name);
    return { async findOne(query, options) {
      reads.push({ query, options });
      assert.equal(options.projection.queue, undefined);
      assert.deepEqual(options.projection.queueLength, { $size: { $ifNull: ['$queue', []] } });
      assert.deepEqual(options.projection.nextType, { $arrayElemAt: ['$queue.voucherTypeName', '$cursor'] });
      return query._id.endsWith(':HISTORY') ? { cursor: 276, queueLength: 863, nextType: 'Delivery Challan' } : null;
    } };
  } };
  const response = await GET();
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.runs.HISTORY.queueLength, 863);
  assert.equal(result.runs.CURRENT, null);
  assert.equal(reads.length, 2);
});

test('scheduled dispatch processing requires the cron credential and cannot accept a caller-selected company', async t => {
  setup(t);
  let calls = 0;
  const secretBefore = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'test-cron-secret-with-at-least-32-characters';
  t.after(() => { if (secretBefore === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = secretBefore; });
  const route = await applicationModule('src/app/api/automation/dispatch/route.js', {
    ...services, runHostedDispatchWorkers: async (...args) => { calls++; assert.equal(args.length, 1); return { CURRENT: { disabled: true }, HISTORY: { disabled: true } }; },
  }, new Set(['src/lib/mongodb.js', 'src/lib/dispatch-received-push.js', 'src/lib/http.js']));
  assert.equal((await route.GET(new Request('http://local/api/automation/dispatch'))).status, 401);
  assert.equal(calls, 0);
  const response = await route.GET(new Request('http://local/api/automation/dispatch?company=another', { headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` } }));
  assert.equal(response.status, 200);
  assert.equal(calls, 1);
});
