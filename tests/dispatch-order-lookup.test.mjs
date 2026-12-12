import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupDispatchOrderForSerial } from '../src/lib/dispatch-order-lookup.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { evaluateDispatchRules, fmsDispatchAllocation } from '../src/lib/dispatch-rules.mjs';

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

test('a Tally S.No typo suggests the matching JC/item-code record without choosing an order or changing the source', async () => {
  const source = { jobNo: '1501', serialNumber: '2882', date: '2026-11-24', partyName: 'KRIGLER', itemCode: '12004963' };
  const matching = { ...entry, jobNo: 1501, serialNumber: 2886, itemCode: '12004963', itemName: 'OUD RUHANI', partyName: 'KRIGLER' };
  let orderReads = 0;
  const service = api([matching, { ...matching, id: 12, jobNo: 1550, serialNumber: 2961 },
    { ...matching, id: 13, itemCode: 'OTHER', serialNumber: 2999 }, { ...matching, id: 14, serialNumber: 2870, date: '2025-10-01' }]);
  service.listDispatchOrders = async () => { orderReads++; return []; };
  const result = await lookupDispatchOrderForSerial(source, service);
  assert.equal(result.status, 'serial_mismatch');
  assert.deepEqual(result.suggestedFmsItems.map(item => item.serialNumber), [2886]);
  assert.deepEqual(result.orders, []);
  assert.equal(result.matchedOrderId, null);
  assert.equal(source.serialNumber, '2882');
  assert.equal(orderReads, 0, 'A suggested typo correction cannot authorize the uncorrected order');
});

test('posting rules block an incorrect S.No even with a selected order, and accept the audited corrected reference', () => {
  const source = { voucherTypeName: 'GST SALE', voucherNumber: '2657/2026-27', voucherDate: '2026-11-24', challanNo: '2030',
    jobReference: '1501', serialReference: '2882', partyName: 'KRIGLER', itemName: 'MONO CARTON', description: 'OUD RUHANI', quantity: 3220 };
  const entry = { jobNo: 1501, serialNumber: 2886, jobCardId: 100, itemName: 'OUD RUHANI', partyName: 'KRIGLER', qty: 10000 };
  const order = { id: 99, jobCardNo: 1501, jobCardId: 100, itemName: entry.itemName, partyName: entry.partyName, orderQty: 10000, pendingQty: 10000 };
  for (const overrides of [{}, { values: { orderId: 99 } }]) {
    const result = evaluateDispatchRules({ source, orders: [order], jobEntries: [entry], overrides });
    assert.equal(result.outcome, 'REVIEW_REQUIRED');
    assert.ok(result.flags.some(flag => flag.code === 'sno_discrepancy_doc_vs_erp' && flag.severity === 'block'));
  }
  const result = evaluateDispatchRules({ source, orders: [order], jobEntries: [entry], overrides: { values: { serialReference: '2886', orderId: 99 } } });
  assert.equal(result.outcome, 'READY_TO_POST');
  assert.equal(source.serialReference, '2882');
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

test('invoice 2598 accepts corrected S.No 3085 with compact Tally sheet dimensions', () => {
  const source = { voucherTypeName: 'GST SALE', voucherNumber: '2598/2026-27', voucherDate: '2026-11-20',
    partyName: 'SURBHI AGENCIES', itemName: 'SHEETS', description: '25X36/150\n10BOUNDLE\nS.No 3073, JOB:- 1610',
    quantity: 10000, jobReference: '1610', serialReference: '3073', challanNo: '1985, 1986' };
  const target = { id: 18293, jobNo: 1610, jobCardId: 1711, serialNumber: 3085, date: '19/11/2026',
    partyName: 'SURBHI AGENCIES', itemName: '25 x 36/ 150', qty: '10000' };
  const overrides = { values: { serialReference: '3085' } };
  for (const title of ['25X36/150', '25 x 36 / 150', '25×36/150', '25x36/150']) {
    const result = evaluateDispatchRules({ source: { ...source, overrides, description: `${title}\nS.No 3073, JOB:- 1610` },
      jobEntries: [target], overrides });
    assert.equal(result.outcome, 'READY_TO_POST', title);
    assert.equal(result.ruleResult, 'verified_fms_without_dispatch_order');
    assert.equal(result.payloads[0]._fmsAllocation.serialNumber, 3085);
    assert.equal(result.payloads[0].itemName, '25 x 36/ 150');
    assert.equal(result.payloads[0].dispatchQty, '10000');
  }
  const corrected = { ...source, serialReference: '3085', overrides };
  for (const description of ['20X30/150', '25X36/120', '125X36/150', '25X360/150']) {
    assert.equal(fmsDispatchAllocation({ ...corrected, description }, [target]).itemName, target.itemName, description);
  }
  assert.equal(fmsDispatchAllocation({ ...corrected, partyName: 'Other buyer' }, [target]).partyName, target.partyName);
  assert.equal(evaluateDispatchRules({ source, jobEntries: [target] }).outcome, 'REVIEW_REQUIRED');
  assert.equal(source.serialReference, '3073');
});
