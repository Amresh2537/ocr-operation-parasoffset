import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const card = { id: 100, jobCardNumber: 1443, date: '2026-12-01', jobName: 'Calendar', clientName: 'Publisher' };
const operation = { operationKey: 10, jobCardNumber: 1443, operationName: 'PRINTING', machineId: 4, unit: 'sheets', pendingQty: 100 };
async function route(machineRead) {
  const calls = [];
  const { GET } = await applicationModule('src/app/api/erp/job-cards/[jobCardNumber]/options/route.js', {
    pdfErpMasterRequest: async path => {
      calls.push(path);
      if (path === '/api/schedule/machines') return machineRead();
      return { code: 200, body: path.startsWith('/api/job-cards?') ? [card] : [operation] };
    },
    erpError: (_result, context) => Error(context),
  }, new Set(['src/lib/pdf-erp-cache.js', 'src/lib/erp.js']));
  return { calls, get: query => GET(new Request(`http://localhost/api/erp/job-cards/1443/options${query}`),
    { params: Promise.resolve({ jobCardNumber: '1443' }) }) };
}

test('operation-only review returns verified card and operations without requesting a stalled machine catalogue', async () => {
  const h = await route(() => { throw Error('Machine catalogue must not delay operations'); });
  const response = await h.get('?includeMachines=0');
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.card.jobCardNumber, 1443);
  assert.equal(body.operations[0].operationId, 10);
  assert.equal(body.machinesIncluded, false);
  assert.deepEqual(body.machines, []);
  assert.equal(h.calls.length, 2);
});

test('existing complete-options callers retain the verified machine catalogue contract', async () => {
  const h = await route(async () => ({ code: 200, body: [{ id: 4, name: 'PRINTING MACHINE' }] }));
  const response = await h.get('');
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).machines, [{ id: 4, name: 'PRINTING MACHINE' }]);
  assert.equal(h.calls.length, 3);
});

test('operation-only responses still reject a stale or wrong financial-year card key', async () => {
  const h = await route(() => { throw Error('No machine request'); });
  assert.equal((await h.get('?includeMachines=0&cardKey=another-year')).status, 400);
});
