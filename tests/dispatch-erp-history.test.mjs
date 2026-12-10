import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
const api = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
const tx = { id: 3660, challanNo: '1971', jobCardNo: 1310, dispatchDate: '2026-11-18', partyName: 'Penguin', itemName: 'Book',
  dispatchQty: '3005', effectiveQty: '3005', rate: '28.31', jobValue: '85071.55', dispatchType: 'Invoice', invoiceNo: '2565', dnNo: '1402', poNo: '4500052583' };
const native = { id: 3660, challan_no: '1971', job_card_no: 1310, dispatch_date: '2026-11-18', party_name: 'Penguin', item_name: 'Book',
  dispatch_qty: '3005', effective_qty: '3005', rate: '28.31', job_value: '85071.55', dispatch_type: 'Invoice', invoice_no: '2565', dn_no: '1402',
  po_no: '4500052583', linked_dn_nos: '1402', is_billable: true, is_adhoc: true };
test('native history supplies omitted flags only after the shared transaction identity matches', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/transactions/by-id/')) return Response.json({ error: 'Legacy endpoint' }, { status: 404 });
    assert.match(String(url), /\/api\/dispatch\/history\?jobCardNo=1310$/);
    return Response.json([native]);
  });
  const old = process.env.ERP_AUTH_SERVICE_KEY; process.env.ERP_AUTH_SERVICE_KEY = 'test-service-key';
  try { assert.deepEqual(await api.readDispatchTransactionDetails(tx), { ...tx, isBillable: true, isAdhoc: true, linkedDnNos: '1402' }); }
  finally { if (old === undefined) delete process.env.ERP_AUTH_SERVICE_KEY; else process.env.ERP_AUTH_SERVICE_KEY = old; }
});
test('history joins fail closed for changed billing, wrong quantity, missing flags and duplicate IDs', async t => {
  const old = process.env.ERP_AUTH_SERVICE_KEY; process.env.ERP_AUTH_SERVICE_KEY = 'test-service-key';
  let body;
  t.mock.method(globalThis, 'fetch', async url => String(url).includes('/transactions/by-id/')
    ? Response.json({ error: 'Legacy endpoint' }, { status: 404 }) : Response.json(body));
  try {
    for (body of [[{ ...native, effective_qty: '0' }], [{ ...native, invoice_no: 'other' }], [{ ...native, is_billable: undefined }], [native, native], []])
      await assert.rejects(api.readDispatchTransactionDetails(tx));
  } finally { if (old === undefined) delete process.env.ERP_AUTH_SERVICE_KEY; else process.env.ERP_AUTH_SERVICE_KEY = old; }
});

test('invoice mapping repair PATCH sends optional database DN IDs and leaves status untouched', async t => {
  const before = { writes: process.env.DISPATCH_WRITE_ENABLED, key: process.env.ERP_AUTH_SERVICE_KEY };
  process.env.DISPATCH_WRITE_ENABLED = 'true'; process.env.ERP_AUTH_SERVICE_KEY = 'test-service-key';
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url: String(url), method: options.method, body: JSON.parse(options.body) });
    return Response.json({ id: 3660 });
  });
  try {
    const patch = { invoiceNo: '1921/2026-27', linkedDnNos: 'DN-123,DN-124', linkedDnIds: [456, 457] };
    await api.patchDispatchTransaction(3660, patch);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/api\/dispatch-service\/transactions\/3660$/);
    assert.equal(calls[0].method, 'PATCH');
    assert.deepEqual(calls[0].body, patch);
    for (const linkedDnIds of [['DN-123'], [456, 456], [], [0], null])
      await assert.rejects(api.patchDispatchTransaction(3660, { ...patch, linkedDnIds }), /linkedDnIds/);
    await assert.rejects(api.patchDispatchTransaction(3660, { linkedDnIds: [456] }), /invoice number/);
    assert.equal(calls.length, 1, 'invalid mapping IDs never reach the ERP');
    await api.patchDispatchTransaction(3660, { invoiceNo: patch.invoiceNo, linkedDnNos: patch.linkedDnNos });
    assert.equal(Object.hasOwn(calls[1].body, 'linkedDnIds'), false);
  } finally {
    if (before.writes === undefined) delete process.env.DISPATCH_WRITE_ENABLED; else process.env.DISPATCH_WRITE_ENABLED = before.writes;
    if (before.key === undefined) delete process.env.ERP_AUTH_SERVICE_KEY; else process.env.ERP_AUTH_SERVICE_KEY = before.key;
  }
});
