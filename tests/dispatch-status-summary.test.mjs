import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { dispatchStatusUrl } from '../src/lib/dispatch-navigation.mjs';

let allowed = true;
let failReads = false;
let reads = [];
let calls = [];
let historyAllowed = false;
let syncHistoryAllowed = false;
let workerRows = null;
const services = {
  canAccessDispatch: async () => allowed,
  isBridgeTokenConfigured: () => true,
  errorResponse: error => Response.json({ error: error.message }, { status: 500 }),
  database: async () => ({ collection(name) {
    reads.push(name);
    assert.ok((syncHistoryAllowed ? ['tally_sheet_sync_workers', 'tally_sheet_sync_audit'] : historyAllowed ? ['dispatch_settings', 'dispatch_sync_runs', 'dispatch_audit', 'dispatch_sync_commands'] : ['dispatch_settings', 'dispatch_sync_runs']).includes(name), 'summary cannot read source lines, counts or audit history');
    return { aggregate(pipeline, options) {
      calls.push({ name, pipeline, options });
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(options.maxTimeMS, 8000);
      return { async toArray() { return [{ _id: '2026-12-03', documentsReceived: 112, fromDate: '2026-10-01', toDate: '2026-12-02', reviewCount: 2 }]; } };
    }, async countDocuments(filter, options) { calls.push({ name, method: 'count', filter, options }); return 76; }, find(filter, options) {
      const call = { name, filter, options }; calls.push(call);
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(options.maxTimeMS, 8000);
      assert.ok(options.projection);
      return { sort(value) { call.sort = value; return this; }, skip(value) { call.skip = value; return this; }, limit(value) { call.limit = value; return this; }, async toArray() {
        if (failReads) throw Error('Connection query unavailable');
        if (name === 'tally_sheet_sync_workers') return workerRows || [{ _id: 'private-source', status: 'IDLE', heartbeatAt: new Date(), lastCompletedAt: new Date() }];
        if (name === 'tally_sheet_sync_audit') return [{ _id: 'source-update', at: new Date(), status: 'MATCHED', newRows: 1, changedRows: 2, conflictRows: 0 }];
        return name === 'dispatch_settings' ? [{ _id: 'tally:pc', bridgeId: 'pc', company: 'Paras', lastAttemptAt: new Date() }] : [{ _id: 'run1', status: 'RECORDED' }];
      } };
    } };
  } }),
};
const { GET } = await applicationModule('src/app/api/dispatch/bridge/status/route.js', services, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js', 'src/lib/dispatch-bridge.js']));

test('daily status is restricted to two bounded reads without downloading audit or source payloads', async () => {
  assert.equal(dispatchStatusUrl('daily'), '/api/dispatch/bridge/status?summary=1');
  assert.equal(dispatchStatusUrl('gaps'), '/api/dispatch/bridge/status?summary=1');
  assert.equal(dispatchStatusUrl('activity'), '/api/dispatch/bridge/status?view=activity&page=1&search=');
  const response = await GET(new Request(`http://local${dispatchStatusUrl('daily')}`));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(reads.sort(), ['dispatch_settings', 'dispatch_sync_runs']);
  assert.equal(body.connections[0].bridgeId, 'pc');
  assert.equal(body.connections[0].stale, false);
  assert.equal(body.lastRun.id, 'run1');
  assert.equal(body.stats, undefined, 'unqueried totals are not presented as zero');
  assert.equal(body.auditRows, undefined);
});

test('summary checks access first and reports database errors rather than fake disconnected status', async () => {
  allowed = false; reads = [];
  assert.equal((await GET(new Request('http://local/api/dispatch/bridge/status?summary=1'))).status, 403);
  assert.equal(reads.length, 0);
  allowed = true; failReads = true;
  const response = await GET(new Request('http://local/api/dispatch/bridge/status?summary=1'));
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, 'Connection query unavailable');
  failReads = false;
});


test('all screens select bounded status scopes and the legacy URL defaults to summary', async () => {
  for (const view of ['daily', 'gaps', 'entries', 'review', 'fetch-history', 'setup']) assert.equal(dispatchStatusUrl(view), '/api/dispatch/bridge/status?summary=1');
  assert.equal(dispatchStatusUrl('runs'), '/api/dispatch/bridge/status?view=runs');
  reads = []; calls = [];
  const body = await (await GET(new Request('http://local/api/dispatch/bridge/status'))).json();
  assert.deepEqual(reads.sort(), ['dispatch_settings', 'dispatch_sync_runs']);
  assert.equal(body.entryRows, undefined);
  assert.equal(calls.find(call => call.name === 'dispatch_sync_runs').limit, 1);
});

test('run history reads current automatic sync only, with bounded projections and no source identifiers', async () => {
  reads = []; calls = []; syncHistoryAllowed = true;
  const previous = process.env.TALLY_SPREADSHEET_ID;
  process.env.TALLY_SPREADSHEET_ID = 'private-source';
  try {
    const body = await (await GET(new Request('http://local' + dispatchStatusUrl('runs')))).json();
    assert.deepEqual(reads.sort(), ['tally_sheet_sync_audit', 'tally_sheet_sync_workers']);
    assert.equal(body.runs[0].id, '2026-12-03');
    assert.equal(body.runs[0].documentsReceived, 112);
    assert.equal(body.runs[0].fromDate, '2026-10-01');
    assert.equal(body.syncHealth.status, 'CONNECTED');
    assert.equal(JSON.stringify(body).includes('private-source'), false);
    const audit = calls.find(call => call.name === 'tally_sheet_sync_audit');
    assert.deepEqual(audit.pipeline[0], { $match: { spreadsheetId: 'private-source' } });
    assert.deepEqual(audit.pipeline.at(-1), { $limit: 30 });
  } finally {
    syncHistoryAllowed = false;
    if (previous === undefined) delete process.env.TALLY_SPREADSHEET_ID;
    else process.env.TALLY_SPREADSHEET_ID = previous;
  }
});

test('missing web source setting discovers the worker installed with a command argument', async () => {
  reads = []; calls = []; syncHistoryAllowed = true;
  const previous = process.env.TALLY_SPREADSHEET_ID;
  delete process.env.TALLY_SPREADSHEET_ID;
  try {
    const body = await (await GET(new Request('http://local' + dispatchStatusUrl('runs')))).json();
    assert.equal(body.syncHealth.status, 'CONNECTED');
    assert.equal(body.runs[0].id, '2026-12-03');
    assert.equal(calls.find(call => call.name === 'tally_sheet_sync_workers').limit, 2);
    assert.deepEqual(calls.find(call => call.name === 'tally_sheet_sync_audit').pipeline[0], { $match: { spreadsheetId: 'private-source' } });
    assert.equal(JSON.stringify(body).includes('private-source'), false);
    workerRows = [];
    const empty = await (await GET(new Request('http://local' + dispatchStatusUrl('runs')))).json();
    assert.equal(empty.syncHealth.status, 'WAITING');
    assert.deepEqual(empty.runs, []);
    workerRows = [{ _id: 'one' }, { _id: 'two' }];
    assert.equal((await GET(new Request('http://local' + dispatchStatusUrl('runs')))).status, 409);
  } finally {
    workerRows = null; syncHistoryAllowed = false;
    if (previous !== undefined) process.env.TALLY_SPREADSHEET_ID = previous;
  }
});

test('activity pages full audit details and searches older records on the server with literal text', async () => {
  reads = []; calls = []; historyAllowed = true;
  try {
    const body = await (await GET(new Request('http://local' + dispatchStatusUrl('activity', { page: 2, search: 'INV.42' })))).json();
    const audit = calls.find(call => call.name === 'dispatch_audit' && call.method !== 'count');
    assert.equal(audit.skip, 25); assert.equal(audit.limit, 25);
    assert.equal(audit.options.projection.apiResponse, 1);
    assert.equal(audit.filter.$or[0].docNo.$regex, String.raw`INV\.42`);
    assert.deepEqual(calls.find(call => call.method === 'count').filter, audit.filter);
    assert.equal(body.auditPage, 2); assert.equal(body.auditPages, 4); assert.equal(body.auditTotal, 76);
    assert.equal(reads.includes('dispatch_lines'), false);
  } finally { historyAllowed = false; }
});

test('invalid history filters fail before any database read', async () => {
  for (const query of ['view=other', 'view=activity&page=0', 'view=activity&page=1.5', 'search=' + 'x'.repeat(151)]) {
    reads = [];
    assert.equal((await GET(new Request('http://local/api/dispatch/bridge/status?' + query))).status, 400);
    assert.equal(reads.length, 0);
  }
});
