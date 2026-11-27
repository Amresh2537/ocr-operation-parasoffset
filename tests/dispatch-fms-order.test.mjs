import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const item = { id: 16325, jobNo: 1271, serialNumber: 2511, jobCardId: 1372, date: '03/10/2026',
  partyName: 'SANSON PROMO INNOVATIONS LLP', itemName: 'ZOO ANIMAL BOOKLET LOT NO. S2610409 (ELEPHANT)', qty: '12000', poNumber: 'PL139-000102' };
function fixture() {
  const line = { _id: 'selected-line', companyKey: 'paras', voucherNumber: '2269/2026-27', voucherTypeName: 'GST SALE',
    voucherDate: '2026-10-21', jobReference: '1217', serialReference: '2511', quantity: 5600, unit: 'pcs', challanNo: '2000',
    partyName: 'SANSON PROMO INNOVATIONS LLP (PL-139)', itemName: 'PRINTED BOOKS', description: `${item.itemName}\n2CRTNX2800`,
    processingState: 'REVIEW_REQUIRED', sourcePresent: true, overrides: { values: { jobCardNo: '1271' } } };
  const state = { orders: [], creates: 0, entries: [item], duplicate: {}, transactions: [], records: new Map(), error: null, readbackMissing: false };
  const services = {
    dispatchWritesEnabled: () => true,
    findFmsEntries: async query => { assert.equal(query.jobNo, '1271'); return state.entries; },
    listDispatchOrders: async () => state.orders,
    listDispatchTransactions: async () => state.transactions,
    checkDispatchDuplicate: async () => state.duplicate,
    createDispatchOrder: async (payload, options) => {
      state.creates++; state.payload = payload; state.options = options;
      if (state.error) throw state.error;
      const created = { id: 9000, ...payload, pendingQty: payload.orderQty, dispatchQty: '0' };
      state.orders.push(created); return created;
    },
    getDispatchOrder: async id => state.readbackMissing ? null : state.orders.find(order => order.id === id),
  };
  const db = { collection: name => {
    assert.equal(name, 'dispatch_fms_order_links');
    return {
      findOne: async ({ _id }) => state.records.get(_id),
      insertOne: async row => { if (state.records.has(row._id)) throw Object.assign(Error('Duplicate key'), { code: 11000 }); state.records.set(row._id, row); },
      updateOne: async ({ _id }, { $set }) => Object.assign(state.records.get(_id), $set),
    };
  } };
  return { line, state, services, db };
}
const actor = { type: 'user', userId: 'reviewer' };
async function load(services) {
  return (await applicationModule('src/lib/dispatch-fms-order.js', services, new Set(['src/lib/dispatch-erp-client.js']))).ensureFmsDispatchOrder;
}

test('manual Save prepares a verified FMS order with corrected JC, full order quantity and original source preserved', async () => {
  const { line, state, services, db } = fixture(), ensure = await load(services);
  const order = await ensure(db, line, actor);
  assert.equal(order.id, 9000);
  assert.equal(state.payload.jobCardNo, 1271);
  assert.equal(state.payload.jobCardId, 1372);
  assert.equal(state.payload.orderQty, '12000');
  assert.equal(state.payload.partyName, line.partyName);
  assert.equal(state.payload.poNo, 'PL139-000102');
  assert.equal(line.quantity, 5600);
  assert.equal(line.jobReference, '1217');
  assert.match(state.options.idempotencyKey, /^fms-order:/);
  assert.equal([...state.records.values()][0].status, 'VERIFIED');
  assert.equal((await ensure(db, line, actor)).id, 9000);
  assert.equal(state.creates, 1, 'A subsequent Save must reuse the existing order');
});

test('duplicate history, mismatched source/FMS and unsafe source states cannot prepare an order', async () => {
  for (const change of [
    f => { f.state.duplicate.invoiceExists = true; },
    f => { f.state.transactions = [{ jobCardNo: 1271, itemName: item.itemName, partyName: item.partyName }]; },
    f => { f.state.entries = []; },
    f => { f.state.entries = [item, { ...item, id: 16326 }]; },
    f => { f.state.entries = [{ ...item, date: '03/10/2025' }]; },
    f => { f.line.quantity = 12001; },
    f => { f.line.partyName = 'A DIFFERENT BUYER'; },
    f => { f.line.description = 'A DIFFERENT PRODUCT'; },
    f => { f.line.attemptId = 'uncertain'; },
    f => { f.line.linkedDnNos = 'POPL/1024/26-27'; },
    f => { f.line.sourcePresent = false; },
    f => { f.line.reviewHold = {}; },
    f => { f.line.processingState = 'SOURCE_CHANGED_AFTER_POST'; },
    f => { f.line.voucherDate = '2026-03-31'; },
  ]) {
    const f = fixture(); change(f); const ensure = await load(f.services);
    await assert.rejects(ensure(f.db, f.line, actor));
    assert.equal(f.state.creates, 0);
  }
});

test('an uncertain creation or unverified readback is recorded and never blindly resent', async () => {
  for (const kind of ['timeout', 'readback']) {
    const f = fixture(), ensure = await load(f.services);
    if (kind === 'timeout') f.state.error = Object.assign(Error('Write timed out'), { unknownOutcome: true });
    else f.state.readbackMissing = true;
    await assert.rejects(ensure(f.db, f.line, actor));
    assert.equal([...f.state.records.values()][0].status, 'VERIFICATION_REQUIRED');
    f.state.orders = []; // Still no complete ERP evidence of the previous attempt.
    await assert.rejects(ensure(f.db, f.line, actor), /earlier FMS order preparation needs verification/);
    assert.equal(f.state.creates, 1);
  }
});

test('concurrent manual saves create at most one FMS order', async () => {
  const f = fixture(), ensure = await load(f.services);
  const results = await Promise.allSettled([ensure(f.db, f.line, actor), ensure(f.db, f.line, actor)]);
  assert.ok(results.some(result => result.status === 'fulfilled'));
  assert.equal(f.state.creates, 1);
});
