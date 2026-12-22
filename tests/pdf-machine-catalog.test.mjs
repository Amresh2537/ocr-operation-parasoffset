import test from 'node:test';
import assert from 'node:assert/strict';
import { readPdfMachineCatalog } from '../src/lib/pdf-machine-catalog.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
const machines = [{ id: 5, name: 'CD-4C', type: 'printing' }, { id: 12, name: 'AUTO LAMINATION' }];

test('PDF catalogue reads the real ERP machine master without calling scheduling calculations', async () => {
  const calls = [];
  const result = await readPdfMachineCatalog(async path => {
    calls.push(path);
    if (path === '/api/schedule/machines') throw Error('Schedule endpoint is stalled');
    return { code: 200, body: machines };
  });
  assert.deepEqual(calls, ['/api/machines']);
  assert.equal(result.body, machines, 'retain the authoritative ERP IDs, labels and master metadata');
});

test('a genuinely absent master route retains older scheduling API compatibility', async () => {
  for (const missing of [404, 405]) {
    const calls = [];
    const result = await readPdfMachineCatalog(async path => {
      calls.push(path); return path === '/api/machines' ? { code: missing } : { code: 200, body: machines };
    });
    assert.equal(result.body, machines);
    assert.deepEqual(calls, ['/api/machines', '/api/schedule/machines']);
  }
});

test('denied access and server failures never fall back to another authorization path', async () => {
  for (const code of [401, 403, 429, 500, 503]) {
    const calls = [];
    assert.equal((await readPdfMachineCatalog(async path => { calls.push(path); return { code }; })).code, code);
    assert.deepEqual(calls, ['/api/machines']);
  }
});

test('invalid or ambiguous master records cannot become machine options or bypass save validation', async () => {
  for (const body of [null, {}, [], [{ id: 5 }], [{ id: 0, name: 'Bad ID' }],
    [{ id: '5x', name: 'Bad ID' }], [{ id: 5, name: ' ' }], [machines[0], { id: '5', name: 'Duplicate' }]]) {
    const calls = [];
    await assert.rejects(readPdfMachineCatalog(async path => { calls.push(path); return { code: 200, body }; }),
      error => error.status === 502 && error.reasonCode === 'erp_machine_catalog_invalid');
    assert.deepEqual(calls, ['/api/machines']);
  }
});

test('ERP connection test uses the responsive authenticated master rather than schedule calculations', async () => {
  const calls = [];
  const { GET } = await applicationModule('src/app/api/erp/test/route.js', {
    erpBaseUrl: () => 'https://erp.invalid', erpError: () => Error('Unexpected ERP error'),
    erpRequest: async (method, path) => { calls.push({ method, path }); return { code: 200, body: machines }; },
  }, new Set(['src/lib/erp.js']));
  const response = await GET();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).machineCount, 2);
  assert.deepEqual(calls, [{ method: 'GET', path: '/api/machines' }]);
});
