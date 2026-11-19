import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

let allowed = true, record = null, calls = 0, pipeline;
const services = {
  canAccessDispatch: async () => allowed,
  database: async () => ({ collection: name => name === 'dispatch_reconciliation_imports'
    ? { findOne: async () => { calls++; return record; } }
    : { aggregate: value => { pipeline = value; return { toArray: async () => [{ _id: 'REVIEW_REQUIRED', count: 8 }] }; } } }),
  errorResponse: error => Response.json({ error: error.message }, { status: 500 }),
};
const { GET } = await applicationModule('src/app/api/dispatch/reconciliation/route.js', services, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js']));
test('reconciliation totals require dispatch access and report no import before readback verification', async () => {
  allowed = false;
  assert.equal((await GET(new Request('http://local/api/dispatch/reconciliation'))).status, 403);
  assert.equal(calls, 0);
  allowed = true;
  assert.deepEqual(await (await GET(new Request('http://local/api/dispatch/reconciliation'))).json(), { import: null });
});
test('verified import totals omit backup paths and use the exact reconciliation scope for live state counts', async () => {
  record = { _id: 'reco:1', fileName: 'source.xlsx', summary: { filledCells: 20, backup: '/private/backup', details: ['private'] } };
  const response = await GET(new Request('http://local/api/dispatch/reconciliation'));
  const body = await response.json();
  assert.equal(body.import.summary.filledCells, 20);
  assert.equal(body.import.summary.backup, undefined);
  assert.equal(body.import.summary.details, undefined);
  assert.deepEqual(pipeline[0], { $match: { tallyRecoImportId: record._id, sourcePresent: true } });
  assert.equal(body.states.REVIEW_REQUIRED, 8);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});
