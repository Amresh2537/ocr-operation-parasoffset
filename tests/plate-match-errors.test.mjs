import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

test('synchronous plate matching returns JSON on asynchronous ERP failure and preserves successful matching', async t => {
  t.mock.method(console, 'error', () => {});
  let fail = true;
  const { POST } = await applicationModule('src/app/api/plates/match/route.js', {
    requireErpSession: async () => ({ user: { userId: 7 } }),
    backgroundOperation: async () => null,
    matchPlateRows: async () => {
      if (fail) throw Object.assign(Error('ERP lookup unavailable'), { status: 503, reasonCode: 'erp_lookup_unavailable' });
      return [{ candidates: [], selection: { autoSelected: false } }];
    },
  }, new Set(['src/lib/erp.js', 'src/lib/background-operation.js', 'src/lib/plate-matching.js']));
  const row = { page: 1, rawText: 'Plate register row', action: 'made', uncertainties: [],
    ...Object.fromEntries(['jobNumber', 'jobDescription', 'component', 'sets', 'colours', 'writtenPlates', 'size', 'specifications', 'workDate'].map(key => [key, null])) };
  const request = body => new Request('http://local/api/plates/match', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const failure = await POST(request({ rows: [row] }));
  assert.equal(failure.status, 503);
  assert.deepEqual(await failure.json(), { error: 'ERP lookup unavailable', reasonCode: 'erp_lookup_unavailable' });
  fail = false;
  const response = await POST(request({ rows: [row] }));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).matches, [{ candidates: [], selection: { autoSelected: false } }]);
});
