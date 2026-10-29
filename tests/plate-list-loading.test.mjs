import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { plateListProjection } from '../src/lib/plate-list.mjs';

let allowed = true, reads = 0;
const projections = [];
const full = { _id: 'register', name: 'Register', rows: [{ rowId: 'one', rawText: 'Full transcription' }], verified: [{ candidate: { items: ['ERP inventory'] } }] };
const db = { collection: () => ({
  find(_query, options) {
    projections.push(options.projection);
    const cursor = { sort: () => cursor, limit: () => cursor, toArray: async () => [{ _id: 'register', name: 'Register', rows: [{ rowId: 'one' }] }] };
    return cursor;
  },
  findOne: async () => { reads++; return full; },
}) };
const services = {
  requireErpSession: async () => { if (!allowed) throw Object.assign(Error('Login required'), { status: 401 }); },
  database: async () => db,
  plateId: id => id,
  publicPlateImport: ({ _id, ...record }) => ({ id: String(_id), ...record }),
  plateAutomationState: async () => ({}),
  plateWritesEnabled: () => false,
  errorResponse: error => Response.json({ error: error.message }, { status: error.status || 500 }),
};
const overrides = new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/drive.js', 'src/lib/plate-processing.js', 'src/lib/plate-import.js', 'src/lib/plate-automation.mjs', 'src/lib/plate-save.js', 'src/lib/config.js', 'src/lib/http.js']);
const list = await applicationModule('src/app/api/plates/imports/route.js', services, overrides);
const detail = await applicationModule('src/app/api/plates/imports/[id]/route.js', services, overrides);

test('plate summary reads only list fields and deduplicates partially saved registers', async () => {
  const response = await list.GET(new Request('http://local/api/plates/imports?summary=1'));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.imports.length, 1);
  assert.equal(body.imports[0].summary, true);
  assert.deepEqual(body.imports[0].rows, [{ rowId: 'one' }]);
  for (const projection of projections) assert.deepEqual(projection, plateListProjection);
  assert.equal(reads, 0);
});

test('selected plate register loads complete review data and requires authentication', async () => {
  const response = await detail.GET(null, { params: Promise.resolve({ id: 'register' }) });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.import.rows[0].rawText, 'Full transcription');
  assert.ok(body.import.verified[0].candidate.items.length);
  assert.equal(reads, 1);
  allowed = false;
  const denied = await detail.GET(null, { params: Promise.resolve({ id: 'register' }) });
  assert.equal(denied.status, 401);
  assert.equal(reads, 1, 'unauthenticated request cannot read the register');
});
