import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

test('HTTP entry read returns saved corrections and recovered challan without modifying immutable source values', async () => {
  const row = { _id: '123456789012345678901234', voucherNumber: '2565/2026-27', jobReference: '9999', serialReference: '2686', challanNo: '', linkedDnNos: '',
    dispatchDocumentNumber: '1971', quantity: 3005, processingState: 'REVIEW_REQUIRED', version: 3,
    overrides: { values: { jobCardNo: '1310', serialReference: '2693', linkedDnNos: 'POPL/1402/26-27' } } };
  const before = structuredClone(row);
  let projection;
  const { GET } = await applicationModule('src/app/api/dispatch/lines/[id]/route.js', {
    canAccessDispatch: async () => true,
    database: async () => ({ collection: () => ({ findOne: async (_filter, options) => { projection = options.projection; return row; } }) }),
    errorResponse: error => Response.json({ error: error.message }, { status: 500 }),
  }, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js', 'src/lib/erp.js', 'src/lib/dispatch-processing.js']));
  const response = await GET(new Request('http://test/api/dispatch/lines/' + row._id), { params: Promise.resolve({ id: row._id }) });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.challanNo, '1971');
  assert.equal(body.jobReference, '1310');
  assert.equal(body.serialReference, '2693');
  assert.equal(body.linkedDnNos, 'POPL/1402/26-27');
  assert.equal(projection.dispatchDocumentNumber, 1);
  assert.deepEqual(row, before);
});
