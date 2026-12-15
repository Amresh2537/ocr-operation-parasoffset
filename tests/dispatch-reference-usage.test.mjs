import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchUsageReferences, dispatchReferenceUsage } from '../src/lib/dispatch-reference-usage.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

test('reference usage finds exact tokens across jobs and linked invoices without substring collisions', () => {
  const refs = dispatchUsageReferences({ challanNo: '2329', dnNo: 'POPL/1536/26-27', linkedDnNos: 'popl/1536/26-27' });
  assert.equal(refs.length, 2);
  const usage = dispatchReferenceUsage(refs, [
    { id: 1, challanNo: '2328,2329', dnNo: 'POPL/1536/26-27', jobCardNo: 1483 },
    { id: 2, linkedDnNos: 'POPL/1534/26-27; POPL/1536/26-27', invoiceNo: '2819', jobCardNo: 999, partyName: 'Other buyer' },
    { id: 3, challanNo: '12329', dnNo: 'POPL/15360/26-27' },
    { id: 2, linkedDnNos: 'POPL/1536/26-27', invoiceNo: '2819', jobCardNo: 999, partyName: 'Other buyer' },
  ]);
  assert.deepEqual(usage.map(ref => ref.count), [1, 2]);
  assert.equal(usage[1].entries[1].invoiceNo, '2819');
  assert.equal(usage[1].entries[1].jobCardNo, 999);
  assert.equal(usage[1].entries[1].partyName, 'Other buyer');
  assert.equal(dispatchReferenceUsage(dispatchUsageReferences({ challanNo: '999' }), [])[0].count, 0);
});

test('usage route requires access, bounds input and propagates failed ERP reads instead of reporting unused', async () => {
  let allowed = false, calls = 0, fail = false;
  const app = await applicationModule('src/app/api/dispatch/reference-usage/route.js', {
    canAccessDispatch: async () => allowed,
    listDispatchTransactions: async () => { calls++; if (fail) throw new Error('ERP unavailable'); return [{ id: 4, challanNo: '2329', invoiceNo: '2819' }]; },
    errorResponse: error => Response.json({ error: error.message }, { status: 502 }),
  }, new Set(['src/lib/mode.js', 'src/lib/dispatch-erp-client.js', 'src/lib/http.js']));
  const get = query => app.GET(new Request(`http://local/api/dispatch/reference-usage?${query}`));
  assert.equal((await get('challanNo=2329')).status, 403);
  assert.equal(calls, 0);
  allowed = true;
  assert.equal((await get(`challanNo=${Array.from({ length: 21 }, (_, i) => i).join(',')}`)).status, 400);
  assert.equal(calls, 0);
  const response = await get('challanNo=2329');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal((await response.json()).references[0].entries[0].invoiceNo, '2819');
  fail = true;
  const unavailable = await get('challanNo=2329');
  assert.equal(unavailable.status, 502);
  assert.deepEqual(await unavailable.json(), { error: 'ERP unavailable' });
});

test('usage lookup retries a changing ERP ledger once and never reports incomplete scans as unused', async () => {
  let calls = 0, alwaysIncomplete = false, paginationRetried = false;
  const app = await applicationModule('src/app/api/dispatch/reference-usage/route.js', {
    canAccessDispatch: async () => true,
    listDispatchTransactions: async () => {
      calls++;
      if (alwaysIncomplete || calls === 1) throw Object.assign(new Error('Ledger changed during pagination'), { code: 'ERP_LIST_INCOMPLETE', paginationRetried });
      return [{ id: 4450, dnNo: 'POPL/1536/26-27', invoiceNo: '2819/2026-27' }];
    },
    errorResponse: error => Response.json({ error: error.message }, { status: 502 }),
  }, new Set(['src/lib/mode.js', 'src/lib/dispatch-erp-client.js', 'src/lib/http.js']));
  const get = () => app.GET(new Request('http://local/api/dispatch/reference-usage?dnNo=POPL/1536/26-27'));
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
  assert.equal((await response.json()).references[0].count, 1);
  calls = 0; alwaysIncomplete = true;
  const failed = await get();
  assert.equal(failed.status, 502);
  assert.equal(calls, 2);
  assert.equal((await failed.json()).references, undefined);
  calls = 0; paginationRetried = true;
  assert.equal((await get()).status, 502);
  assert.equal(calls, 1, 'An exhausted shared retry must not start another pair of full ledger scans');
});
