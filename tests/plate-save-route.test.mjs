import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
const id = 'd853ccea-5da9-47ad-ad52-2b9d12dbfc44';
let received, calls;
const record = { _id: 'register', status: 'review', approvedRowIds: [id], rows: [{ rowId: id }] };
const db = { collection: () => ({ findOne: async () => record }) };
const services = {
  database: async () => db,
  requireErpSession: async () => ({ user: { userId: 7, displayName: 'Reviewer' } }),
  plateId: value => value,
  publicPlateImport: value => value,
  submitApprovedPlates: async (value, actor, options) => { calls++; received = { value, actor, options }; return { erpStatus: 'partial' }; },
  errorResponse: error => Response.json({ error: error.message }, { status: 400 }),
};
const { POST } = await applicationModule('src/app/api/plates/imports/[id]/save/route.js', services, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/plate-processing.js', 'src/lib/plate-save.js', 'src/lib/http.js']));
test('save route forwards selected UUID scope for a partially approved register', async () => {
  calls = 0;
  const response = await POST(new Request('http://localhost/save', { method: 'POST', body: JSON.stringify({ rowIds: [id] }) }), { params: Promise.resolve({ id: 'register' }) });
  assert.equal(response.status, 200);
  assert.equal(calls, 1);
  assert.deepEqual(received.options.rowIds, [id]);
  assert.equal(received.value.status, 'review');
  assert.equal(received.options.db, db);
});
test('invalid save scope is rejected before any ERP service runs', async () => {
  calls = 0;
  const response = await POST(new Request('http://localhost/save', { method: 'POST', body: JSON.stringify({ rowIds: ['not-a-uuid'] }) }), { params: Promise.resolve({ id: 'register' }) });
  assert.equal(response.status, 400);
  assert.equal(calls, 0);
});
