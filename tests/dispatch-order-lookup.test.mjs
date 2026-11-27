import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupDispatchOrderForSerial } from '../src/lib/dispatch-order-lookup.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const input = { jobNo: '1483', serialNumber: '2850', date: '2026-11-24', partyName: 'PRACHI (INDIA) PRIVATE LIMITED(DELHI)' };
const entry = { id: 11, jobNo: 1483, jobCardId: 100, serialNumber: 2850, date: '2026-10-28', partyName: 'PRACHI (INDIA) PRIVATE LIMITED', itemName: 'UKG SWAR GYAN BAAL GEET', qty: 10400 };
const order = { id: 99, jobCardNo: 1483, jobCardId: 100, partyName: entry.partyName, itemName: entry.itemName, orderQty: 10400, pendingQty: 10400 };
function api(entries = [entry], orders = [order]) {
  return { findFmsEntries: async () => entries, listDispatchOrders: async () => orders };
}

test('JC and S.No find and uniquely select the ERP order, excluding other products and parties', async () => {
  const result = await lookupDispatchOrderForSerial(input, api([entry], [order,
    { ...order, id: 2, itemName: 'HANDBOOK' }, { ...order, id: 3, partyName: 'Other buyer' }, { ...order, id: 4, jobCardId: 999 }]));
  assert.equal(result.status, 'matched');
  assert.equal(result.matchedOrderId, 99);
  assert.deepEqual(result.orders, [order]);
  assert.equal(result.fmsItem.orderQty, 10400);
});

test('internal card ID lookup recovers orders omitted by the printed JC filter', async () => {
  const calls = [];
  const service = api();
  service.listDispatchOrders = async filter => { calls.push(filter); return filter.jobCardId === 100 ? [order] : []; };
  const result = await lookupDispatchOrderForSerial(input, service);
  assert.equal(result.matchedOrderId, 99);
  assert.deepEqual(calls, [{ jobCardNo: '1483' }, { jobCardId: 100 }]);
});

test('missing, ambiguous and old-year FMS identities never imply a missing dispatch order', async () => {
  for (const [entries, status] of [[[], 'fms_item_not_found'], [[{ ...entry, date: '2025-10-28' }], 'fms_item_not_found'], [[entry, { ...entry, id: 12 }], 'ambiguous_fms_item']]) {
    const result = await lookupDispatchOrderForSerial(input, api(entries));
    assert.equal(result.status, status);
    assert.equal(result.matchedOrderId, null);
  }
});

test('only an exact FMS item with no matching orders reports order_not_found; multiple orders need review', async () => {
  assert.equal((await lookupDispatchOrderForSerial(input, api([entry], []))).status, 'order_not_found');
  const result = await lookupDispatchOrderForSerial(input, api([entry], [order, { ...order, id: 101 }]));
  assert.equal(result.status, 'ambiguous_orders');
  assert.equal(result.matchedOrderId, null);
});

test('same-title S.No allocations retain the posting quantity guards', async () => {
  const entries = [entry, { ...entry, id: 12, serialNumber: 2851, qty: 5000 }];
  const result = await lookupDispatchOrderForSerial(input, api(entries, [order, { ...order, id: 101, orderQty: 5000 }]));
  assert.equal(result.matchedOrderId, 99);
  assert.equal((await lookupDispatchOrderForSerial(input, api(entries, [{ ...order, orderQty: 5000 }]))).status, 'order_not_found');
});

test('ERP read errors propagate instead of becoming create-order advice', async () => {
  const service = api(); service.listDispatchOrders = async () => { throw Error('ERP timeout'); };
  await assert.rejects(lookupDispatchOrderForSerial(input, service), /ERP timeout/);
});

test('JC/S.No route validates the fiscal date and returns the exact order without writes', async () => {
  const { GET } = await applicationModule('src/app/api/dispatch/job-lookup/route.js', {
    canAccessDispatch: async () => true, ...api(),
  }, new Set(['src/lib/mode.js', 'src/lib/dispatch-erp-client.js']));
  const result = await GET(new Request('http://local/api/dispatch/job-lookup?jobNo=001483&serialNumber=002850&date=2026-11-24'));
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('Cache-Control'), 'no-store');
  assert.equal((await result.json()).matchedOrderId, 99);
  for (const query of ['serialNumber=2850', 'serialNumber=2850&date=2026-02-30', 'serialNumber=bad&date=2026-11-24']) {
    assert.equal((await GET(new Request(`http://local/api/dispatch/job-lookup?jobNo=1483&${query}`))).status, 400);
  }
});
