import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

function reset() {
  delete globalThis.__parasPdfErpMasterCacheV3;
  delete globalThis.__parasPdfErpInteractiveMasterCacheV2;
}
beforeEach(reset); afterEach(reset);
const load = services => applicationModule('src/lib/pdf-erp-cache.js', services, new Set(['src/lib/erp.js']));

test('interactive machine deadlines never leak into background readiness or save reads', async () => {
  const calls = []; let completeInteractive;
  const api = await load({ requireErpSession: async () => {}, erpRequest: async (method, path, payload, options) => {
    calls.push({ method, path, payload, options });
    if (options) return new Promise(resolve => { completeInteractive = resolve; });
    return { code: 200, body: [{ id: 7, name: 'Machine' }] };
  } });
  const interactive = api.pdfErpMasterRequest('/api/schedule/machines', { interactive: true });
  await new Promise(resolve => setImmediate(resolve));
  const background = await api.pdfErpMasterRequest('/api/schedule/machines');
  assert.equal(background.body[0].id, 7);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.path === '/api/machines'));
  assert.deepEqual(calls[0].options, { readTimeoutMs: 12_000, readAttempts: 1 });
  assert.equal(calls[1].options, undefined);
  completeInteractive({ code: 200, body: [{ id: 7, name: 'Machine' }] }); await interactive;
  api.invalidatePdfErpMasterCache('/api/schedule/machines');
  await api.pdfErpMasterRequest('/api/schedule/machines');
  assert.equal(calls.length, 3);
});

test('interactive cache validates the session on cache hits and invalidation clears both profiles', async () => {
  let loggedIn = true, reads = 0;
  const api = await load({ requireErpSession: async () => { if (!loggedIn) throw Error('Login required'); },
    erpRequest: async () => { reads++; return { code: 200, body: [{ id: 7, name: 'Machine' }] }; } });
  await api.pdfErpMasterRequest('/api/schedule/machines', { interactive: true });
  await api.pdfErpMasterRequest('/api/schedule/machines', { interactive: true });
  assert.equal(reads, 1);
  loggedIn = false;
  await assert.rejects(api.pdfErpMasterRequest('/api/schedule/machines', { interactive: true }), /Login required/);
  assert.equal(reads, 1);
  loggedIn = true; api.invalidatePdfErpMasterCache();
  await api.pdfErpMasterRequest('/api/schedule/machines', { interactive: true });
  assert.equal(reads, 2);
});

test('review machine route opts into the short lookup deadline explicitly', async () => {
  let profile;
  const { GET } = await applicationModule('src/app/api/erp/machines/route.js', {
    pdfErpMasterRequest: async (_path, options) => { profile = options; return { code: 200, body: [] }; },
    erpError: () => Error('Unexpected ERP failure'),
  }, new Set(['src/lib/pdf-erp-cache.js', 'src/lib/erp.js']));
  assert.equal((await GET()).status, 200);
  assert.deepEqual(profile, { interactive: true });
});
