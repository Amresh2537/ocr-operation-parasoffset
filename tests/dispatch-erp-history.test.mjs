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
