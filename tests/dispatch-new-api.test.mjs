import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const api = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
function environment(t) {
  for (const [key, value] of Object.entries({ ERP_AUTH_SERVICE_KEY: 'test', DISPATCH_WRITE_ENABLED: 'true' })) {
    const old = process.env[key]; process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
}
const tx = () => ({ id: 3660, challanNo: '1971', jobCardNo: 1310, jobCardId: 1411, dispatchOrderId: 1996,
  partyName: 'Penguin', itemName: 'Book', dispatchDate: '2026-11-18', dispatchQty: '3005', effectiveQty: '3005',
  orderQty: '3000', rate: '28.31', jobValue: '85071.55', poNo: '4500052583', dispatchType: 'Invoice',
  invoiceNo: '2565/2026-27', dnNo: 'POPL/1402/26-27', linkedDnNos: 'POPL/1402/26-27', isBillable: false, isAdhoc: true });

test('new transaction readback uses immutable ID and preserves false billing flags', async t => {
  environment(t);
  const paths = [];
  t.mock.method(globalThis, 'fetch', async url => { paths.push(new URL(url).pathname); return Response.json(tx()); });
  const row = await api.readDispatchTransactionDetails(tx());
  assert.equal(row.isBillable, false);
  assert.deepEqual(paths, ['/api/dispatch-service/transactions/by-id/3660']);
});
test('by-ID reads reject wrong IDs and stale physical snapshots without history fallback', async t => {
  environment(t); let row = { ...tx(), id: 1 }, calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json(row); });
  await assert.rejects(api.getDispatchTransactionById(3660), /different transaction ID/);
  row = { ...tx(), effectiveQty: '0' };
  await assert.rejects(api.readDispatchTransactionDetails(tx()), /snapshots differ/);
  row = { ...tx(), dispatchOrderId: 9999 };
  await assert.rejects(api.readDispatchTransactionDetails(tx()), /snapshots differ/);
  assert.equal(calls, 3);
});
test('billing boolean PATCH and identity PATCH use distinct requests; invalid inputs never reach ERP', async t => {
  environment(t); const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => { calls.push({ path: new URL(url).pathname, body: JSON.parse(options.body) }); return Response.json(tx()); });
  await api.patchDispatchTransaction(3660, { isBillable: false });
  await api.patchDispatchTransaction(3660, { challanNo: '1972', jobCardNo: 1310, jobCardId: 1411 });
  for (const patch of [{ isBillable: 'true' }, { isBillable: null }, { challanNo: '1972', isBillable: true },
    { jobCardId: '1411' }, { jobCardNo: 0 }, { challanNo: '' }, { serialNumber: 2582 }, {}])
    await assert.rejects(api.patchDispatchTransaction(3660, patch));
  for (const id of [0, -1, 1.5, '9007199254740992']) await assert.rejects(api.patchDispatchTransaction(id, { isBillable: true }));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { path: '/api/dispatch-service/transactions/3660', body: { isBillable: false } });
});
test('FMS S.No update uses its own endpoint and invalidates fiscal-year lookup cache', async t => {
  environment(t); const calls = [];
  globalThis.__dispatchFmsYearCache = new Map([['old', { entries: [] }]]);
  t.after(() => { delete globalThis.__dispatchFmsYearCache; });
  t.mock.method(globalThis, 'fetch', async (url, options) => { calls.push({ path: new URL(url).pathname, body: JSON.parse(options.body) }); return Response.json({ id: 16552, serialNumber: 2582 }); });
  await api.patchFmsSerialNumber(16552, 2582);
  for (const serial of ['2582', 0, -1, 1.5, null]) await assert.rejects(api.patchFmsSerialNumber(16552, serial));
  assert.deepEqual(calls, [{ path: '/api/fms-service/entries/16552/serial-number', body: { serialNumber: 2582 } }]);
  assert.equal(globalThis.__dispatchFmsYearCache.size, 0);
});

let record, fms, patches, enabled, outcome, readFailure, orders, cards, ledger;
const services = {
  dispatchWritesEnabled: () => enabled,
  getDispatchTransactionById: async () => { if (readFailure) throw Error('Unavailable'); return structuredClone(record); },
  getFmsEntryById: async () => structuredClone(fms),
  findErpJobCards: async () => cards,
  listDispatchOrders: async () => structuredClone(orders),
  listDispatchTransactions: async () => ledger,
  patchDispatchTransaction: async (id, patch) => {
    patches.push({ id, patch });
    if (outcome === 'reject') throw Object.assign(Error('Duplicate challan'), { status: 409 });
    if (outcome === 'timeout') throw Error('Timeout');
    Object.assign(record, patch);
    if ('jobCardId' in patch) Object.assign(record, { dispatchOrderId: orders[0].id });
    if (outcome === 'wrongQuantity') record.effectiveQty = '6010';
    if (outcome === 'lostRead') readFailure = true;
  },
  patchFmsSerialNumber: async (id, serialNumber) => { patches.push({ id, serialNumber }); fms.serialNumber = serialNumber; },
};
const corrections = await applicationModule('src/lib/dispatch-erp-correction.js', services, new Set(['src/lib/dispatch-erp-client.js']));
const actor = { type: 'mcp', userId: 'reviewer' };
function setup() {
  record = tx(); fms = { id: 16552, jobNo: 1310, jobCardId: 1411, serialNumber: 2582, partyName: 'Penguin', itemName: 'Book' };
  patches = []; enabled = true; outcome = ''; readFailure = false; orders = []; cards = []; ledger = [];
  return memorySaveDb();
}
async function input(patch = { isBillable: true }, kind = 'transaction') {
  const preview = await corrections.previewErpCorrection({ kind, erpId: kind === 'fms' ? 16552 : 3660, patch });
  return { kind, erpId: preview.erpId, patch, token: preview.token, approved: true, note: 'Verified correction', companyKey: 'paras' };
}
test('billing correction audits the original row and verifies unchanged physical quantity; retry never resends', async () => {
  const db = setup(), approved = await input();
  const result = await corrections.applyErpCorrection(db, approved, actor);
  assert.equal(result.status, 'VERIFIED');
  assert.equal(result.baseline.isBillable, false);
  assert.equal(result.verified.isBillable, true);
  assert.equal(result.verified.effectiveQty, '3005');
  assert.equal(db.state.dispatch_erp_corrections[0].actor.userId, 'reviewer');
  assert.equal(db.state.dispatch_erp_correction_locks.length, 0);
  assert.equal((await corrections.applyErpCorrection(db, approved, actor)).status, 'VERIFIED');
  assert.equal(patches.length, 1);
});
test('stale preview, missing authorization, disabled writes and mixed corrections cannot write', async () => {
  const db = setup(), approved = await input();
  record.invoiceNo = 'other';
  await assert.rejects(corrections.applyErpCorrection(db, approved, actor), /changed since/);
  await assert.rejects(corrections.applyErpCorrection(db, approved, {}), /authenticated reviewer/);
  await assert.rejects(corrections.applyErpCorrection(db, { ...approved, approved: false }, actor), /explicit approval/);
  enabled = false;
  await assert.rejects(corrections.applyErpCorrection(db, approved, actor), /disabled/);
  await assert.rejects(input({ isBillable: true, challanNo: 'new' }), /only a JSON boolean/);
  await assert.rejects(input({ dispatchQty: '6010' }), /supports billing/);
  assert.equal(patches.length, 0);
});
test('unknown PATCH outcomes retain the persisted intent and lock; verification never resends', async () => {
  const db = setup(), approved = await input(); outcome = 'timeout';
  const first = await corrections.applyErpCorrection(db, approved, actor);
  assert.equal(first.status, 'VERIFICATION_REQUIRED');
  assert.equal(db.state.dispatch_erp_correction_locks.length, 1);
  await corrections.applyErpCorrection(db, approved, actor);
  const other = await input({ challanNo: 'new' });
  await assert.rejects(corrections.applyErpCorrection(db, other, actor), /Another correction/);
  record.isBillable = true;
  assert.equal((await corrections.verifyErpCorrection(db, first.operationId)).status, 'VERIFIED');
  assert.equal(patches.length, 1);
  assert.equal(db.state.dispatch_erp_correction_locks.length, 0);
});
test('successful responses with altered quantities or unavailable readback cannot be marked verified', async () => {
  for (const failure of ['wrongQuantity', 'lostRead']) {
    const db = setup(), approved = await input(); outcome = failure;
    const result = await corrections.applyErpCorrection(db, approved, actor);
    assert.equal(result.status, 'VERIFICATION_REQUIRED');
    assert.equal(patches.length, 1);
  }
});
test('definite API rejection is recorded without releasing the operation for replay', async () => {
  const db = setup(), approved = await input({ challanNo: 'duplicate' }); outcome = 'reject';
  assert.equal((await corrections.applyErpCorrection(db, approved, actor)).status, 'REJECTED');
  await corrections.applyErpCorrection(db, approved, actor);
  assert.equal(patches.length, 1);
  assert.equal(db.state.dispatch_erp_correction_locks.length, 0);
});
test('FMS serial correction keeps its own primary key, JOB, party and item', async () => {
  const db = setup(), approved = await input({ serialNumber: 2693 }, 'fms');
  const result = await corrections.applyErpCorrection(db, approved, actor);
  assert.equal(result.status, 'VERIFIED');
  assert.equal(result.verified.jobNo, 1310);
  assert.equal(record.isBillable, false);
  assert.deepEqual(patches, [{ id: 16552, serialNumber: 2693 }]);
});
test('unchanged corrections verify without sending a PATCH', async () => {
  const db = setup();
  const result = await corrections.applyErpCorrection(db, await input({ isBillable: false }), actor);
  assert.equal(result.status, 'VERIFIED');
  assert.equal(patches.length, 0);
});
test('audit persistence failure prevents the PATCH and releases the unstarted lock', async () => {
  const db = setup(), approved = await input();
  const collection = db.collection.bind(db);
  db.collection = name => name === 'dispatch_erp_corrections'
    ? { ...collection(name), insertOne: async () => { throw Error('Audit unavailable'); } } : collection(name);
  await assert.rejects(corrections.applyErpCorrection(db, approved, actor), /Audit unavailable/);
  assert.equal(patches.length, 0);
  assert.equal(db.state.dispatch_erp_correction_locks.length, 0);
});
test('concurrent correction attempts send at most one PATCH', async () => {
  const db = setup(), approved = await input();
  const results = await Promise.allSettled([corrections.applyErpCorrection(db, approved, actor), corrections.applyErpCorrection(db, approved, actor)]);
  assert.ok(results.some(result => result.status === 'fulfilled' && result.value.status === 'VERIFIED'));
  assert.equal(patches.length, 1);
});
function destination() {
  record.isAdhoc = false; record.dispatchQty = '100'; record.effectiveQty = '100';
  cards = [{ id: 1500, jobCardNumber: 1400, clientName: 'Penguin', jobNames: [{ name: 'Book' }] }];
  orders = [{ id: 2000, jobCardNo: 1400, jobCardId: 1500, partyName: 'Penguin', itemName: 'Book', orderQty: '1000', dispatchQty: '100', pendingQty: '900' }];
}
test('JOB reassignment validates party/item and destination capacity, then preserves quantity on the same row', async () => {
  const db = setup(); destination();
  const result = await corrections.applyErpCorrection(db, await input({ jobCardNo: 1400, jobCardId: 1500 }), actor);
  assert.equal(result.status, 'VERIFIED');
  assert.equal(result.verified.id, 3660);
  assert.equal(result.verified.effectiveQty, '100');
  assert.equal(result.verified.dispatchOrderId, 2000);
  assert.equal(db.state.dispatch_order_locks.length, 0);
});
test('wrong party, inconsistent JOB ID, exhausted capacity and adhoc reassignment cannot bypass guards', async () => {
  for (const failure of ['party', 'id', 'capacity', 'ledger', 'adhoc']) {
    setup(); destination();
    if (failure === 'party') cards[0].clientName = 'Other buyer';
    if (failure === 'id') cards[0].id = 999;
    if (failure === 'capacity') orders[0].pendingQty = '50';
    if (failure === 'ledger') ledger = [{ id: 1, dispatchOrderId: 2000, effectiveQty: '950' }];
    if (failure === 'adhoc') record.isAdhoc = true;
    await assert.rejects(input({ jobCardNo: 1400, jobCardId: 1500 }));
    assert.equal(patches.length, 0);
  }
});
