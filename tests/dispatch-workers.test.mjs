import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

let db, allowed = true, reads = 0, maintenance, automatic;
const services = {
  database: async () => { reads++; return db; }, canAccessDispatch: async () => allowed,
  authenticateBridgeRequest: () => allowed, companyKey: value => String(value || '').trim().toLowerCase(),
  errorResponse: error => Response.json({ error: error.message }, { status: error.status || 400 }),
  runDispatchMaintenance: async (_db, options) => { maintenance = options; return { verified: [] }; },
  runAutomaticReceivedPush: async (_db, scope) => { automatic = scope; return { run: { status: 'COMPLETED' } }; },
  scheduleReceivedProcessing: () => {},
};
const overrides = new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js', 'src/lib/dispatch-bridge.js', 'src/lib/dispatch-processing.js', 'src/lib/dispatch-received-push.js', 'src/lib/dispatch-hosted-worker.js']);
const sync = await applicationModule('src/app/api/dispatch/sync-request/route.js', services, overrides);
const worker = await applicationModule('src/app/api/dispatch/bridge/maintenance/route.js', services, overrides);
const req = mode => new Request('http://local/api/dispatch/sync-request', { method: 'POST', body: JSON.stringify({ bridgeId: 'bridge', mode }) });

test('dashboard can queue current sync while historical work is pending, and deduplicates within each lane', async () => {
  allowed = true;
  db = memorySaveDb({ dispatch_settings: [{ _id: 'tally:bridge', bridgeId: 'bridge', companyKey: 'paras' }],
    dispatch_sync_commands: [{ commandId: 'history', bridgeId: 'bridge', mode: 'RECONCILIATION', status: 'CLAIMED', requestedAt: new Date() }] });
  const live = await sync.POST(req('LIVE'));
  assert.equal(live.status, 202);
  const liveId = (await live.json()).commandId;
  assert.equal((await (await sync.POST(req('LIVE'))).json()).commandId, liveId);
  assert.equal((await (await sync.POST(req('BACKFILL'))).json()).commandId, 'history');
  assert.equal(db.state.dispatch_sync_commands.length, 2);
});

test('automatic maintenance requires authentication and an explicit company/bridge scope', async () => {
  reads = 0; allowed = false;
  assert.equal((await worker.POST(new Request('http://local?mode=BACKFILL&automatic=1'))).status, 401);
  allowed = true;
  assert.equal((await worker.POST(new Request('http://local?mode=BACKFILL&automatic=1'))).status, 400);
  assert.equal(reads, 0);
});

test('historical automatic worker verifies old intents before advancing its strict clean-record queue', async () => {
  maintenance = null; automatic = null;
  const company = process.env.TALLY_COMPANY_NAME || 'PARAS';
  const response = await worker.POST(new Request(`http://local?mode=BACKFILL&automatic=1&bridgeId=bridge&company=${encodeURIComponent(company)}`));
  assert.equal(response.status, 200);
  assert.equal(maintenance.evaluate, false);
  assert.equal(maintenance.allowPost, false);
  assert.equal(automatic.bridgeId, 'bridge');
  assert.equal(automatic.companyKey, company.toLowerCase());
  assert.equal(automatic.syncMode, 'BACKFILL');
  assert.equal(automatic.reportOnly, false);
});

test('report-only backfill cannot start the automatic write queue', async () => {
  maintenance = null; automatic = null;
  const company = process.env.TALLY_COMPANY_NAME || 'PARAS';
  assert.equal((await worker.POST(new Request(`http://local?mode=BACKFILL&automatic=0&company=${encodeURIComponent(company)}`))).status, 200);
  assert.equal(maintenance.allowPost, false);
  assert.equal(automatic, null);
});

test('an invalid maintenance mode cannot fall through to automatic LIVE posting', async () => {
  reads = 0; allowed = true;
  assert.equal((await worker.POST(new Request('http://local?mode=TYPO&company=PARAS'))).status, 400);
  assert.equal(reads, 0);
});

test('legacy maintenance uses the configured company instead of scanning every company', async t => {
  const previous = process.env.TALLY_COMPANY_NAME;
  process.env.TALLY_COMPANY_NAME = 'PARAS';
  t.after(() => { if (previous === undefined) delete process.env.TALLY_COMPANY_NAME; else process.env.TALLY_COMPANY_NAME = previous; });
  maintenance = null;
  assert.equal((await worker.POST(new Request('http://local?mode=LIVE'))).status, 200);
  assert.equal(maintenance.scope.companyKey, 'paras');
  delete process.env.TALLY_COMPANY_NAME;
  reads = 0;
  assert.equal((await worker.POST(new Request('http://local?mode=LIVE'))).status, 400);
  assert.equal(reads, 0);
});
