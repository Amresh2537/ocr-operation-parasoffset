import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchErpLookup } from '../src/lib/dispatch-erp-lookup.mjs';

const cards = [
  { id: 1268, jobCardNumber: 1148, clientName: 'SURBHI AGENCIES' },
  { id: 1487, jobCardNumber: 1386, clientName: 'SURBHI AGENCIES' },
];
const entries = cards.map((card, i) => ({ id: i + 1, jobNo: card.jobCardNumber, serialNumber: [2331, 2693][i], partyName: card.clientName, qty: '3000', dispatchQty: '0' }));
const orders = [
  { id: 1899, jobCardId: 1268, jobCardNo: null, partyName: 'SURBHI AGENCIES', dispatchQty: 3110 },
  { id: 1900, jobCardId: 1487, partyName: 'SURBHI AGENCIES', dispatchQty: 2180 },
  ...[13, 14, 18].map(id => ({ id, jobCardId: null, jobCardNo: 1386, partyName: 'Pinwheel Publications' })),
];
const transactions = [
  { id: 1, jobCardNo: 1148, jobCardId: 1268, dnNo: 'POPL/1235/26-27', dispatchQty: 3110, partyName: 'SURBHI AGENCIES', createdBy: 'ERP', dispatchDate: '2026-10-17' },
  ...[1498, 1499, 1534].map((challanNo, i) => ({ id: i + 2, jobCardNo: 1386, jobCardId: 1487, dnNo: 'POPL/1235/26-27', challanNo: String(challanNo), dispatchQty: [1000, 1000, 180][i], partyName: 'SURBHI AGENCIES', dispatchDate: '2026-10-17' })),
  { id: 99, jobCardNo: 1386, jobCardId: null, partyName: 'Pinwheel Publications', dispatchQty: 50 },
];
function fakeApi() {
  const calls = [];
  return { calls,
    findErpJobCards: async job => cards.filter(card => Number(job) === card.jobCardNumber),
    findFmsEntries: async filter => { calls.push(['fms', filter]); return entries.filter(row => filter.serialNumber ? Number(filter.serialNumber) === row.serialNumber : Number(filter.jobNo) === row.jobNo); },
    // Deliberately emulate an ERP that ignores filters.
    listDispatchOrders: async filter => { calls.push(['orders', filter]); return orders; },
    listDispatchTransactions: async filter => { calls.push(['transactions', filter]); return transactions; },
  };
}
test('1148 returns actual dispatch evidence and finds ID-linked orders missing the printed number', async () => {
  const api = fakeApi();
  const result = await dispatchErpLookup({ job: '001148', date: '2026-10-17' }, api);
  assert.equal(result.transactions.length, 1);
  assert.equal(result.transactions[0].dispatchQty, 3110);
  assert.equal(result.transactions[0].dnNo, 'POPL/1235/26-27');
  assert.equal(result.transactions[0].createdBy, 'ERP');
  assert.equal(result.orders[0].id, 1899);
  assert.ok(!('dispatched' in result.fmsItems[0]));
  assert.ok(api.calls.some(([kind, filter]) => kind === 'orders' && filter.jobCardId === 1268));
  assert.ok(api.calls.filter(([kind]) => kind !== 'fms').every(([, filter]) => !('date' in filter) && !('fromDate' in filter)));
});
test('1386 separates Pinwheel numbering clashes from Surbhi orders and transactions', async () => {
  const result = await dispatchErpLookup({ job: '1386' }, fakeApi());
  assert.deepEqual(result.orders.map(row => row.id), [1900]);
  assert.deepEqual(result.numberingClashes.map(row => row.id), [13, 14, 18]);
  assert.equal(result.transactions.reduce((sum, row) => sum + row.dispatchQty, 0), 2180);
  assert.deepEqual(result.transactions.map(row => row.challanNo), ['1498', '1499', '1534']);
  assert.equal(result.unverifiedTransactions[0].id, 99);
});
test('job number/S.No resolves its card and returns the same dispatches', async () => {
  const result = await dispatchErpLookup({ serialNumber: '2693', date: '2026-10-17' }, fakeApi());
  assert.deepEqual(result.resolvedJobCards, ['1386']);
  assert.equal(result.transactions.length, 3);
});
test('challan, DN and invoice references are checked exactly even when API ignores filters', async () => {
  const challan = await dispatchErpLookup({ challanNo: '1498' }, fakeApi());
  assert.deepEqual(challan.transactions.map(row => row.id), [2]);
  const dn = await dispatchErpLookup({ dnNo: 'POPL/1235/26-27', partyName: 'Surbhi Agencies' }, fakeApi());
  assert.equal(dn.transactions.length, 4);
  const invoice = await dispatchErpLookup({ invoiceNo: 'missing' }, fakeApi());
  assert.equal(invoice.transactions.length, 0);
});
test('empty searches remain explicitly inconclusive and contain searched criteria', async () => {
  const result = await dispatchErpLookup({ job: '9999' }, fakeApi());
  assert.equal(result.status, 'not_found_by_lookup');
  assert.equal(result.searched.job, '9999');
  assert.deepEqual(result.transactions, []);
  assert.match(result.notes.join(' '), /never proof/);
});
test('wrong internal ID is never rescued by matching number and party', async () => {
  const api = fakeApi();
  api.listDispatchOrders = async () => [{ id: 88, jobCardNo: 1386, jobCardId: 7777, partyName: 'SURBHI AGENCIES' }];
  const result = await dispatchErpLookup({ job: '1386' }, api);
  assert.equal(result.orders.length, 0);
  assert.equal(result.numberingClashes[0].id, 88);
});
test('individual challan matches a comma-separated ERP challan list without matching a prefix', async () => {
  const api = fakeApi();
  api.listDispatchTransactions = async filter => filter.challanNo ? [] : [{ ...transactions[1], challanNo: '1498,1499,1534', dispatchQty: '2180' }];
  const found = await dispatchErpLookup({ challanNo: '1498' }, api);
  assert.equal(found.transactions.length, 1);
  assert.equal(found.transactions[0].dispatchQty, '2180');
  const prefix = await dispatchErpLookup({ challanNo: '149' }, api);
  assert.equal(prefix.transactions.length, 0);
});
test('a document transaction can be reported even if no job card can be resolved', async () => {
  const api = fakeApi();
  api.findErpJobCards = async () => [];
  const result = await dispatchErpLookup({ challanNo: '1498' }, api);
  assert.equal(result.transactions[0].id, 2);
});
test('document search preserves evidence when only some recorded cards can be resolved', async () => {
  const api = fakeApi();
  api.findErpJobCards = async job => cards.filter(card => card.jobCardNumber === Number(job) && Number(job) !== 1386);
  const result = await dispatchErpLookup({ dnNo: 'POPL/1235/26-27' }, api);
  assert.equal(result.cards.length, 1);
  assert.equal(result.transactions.length, 4);
});
test('invalid or incomplete searches reject and ERP failures do not masquerade as empty results', async () => {
  await assert.rejects(dispatchErpLookup({}, fakeApi()), /Provide a job card/);
  await assert.rejects(dispatchErpLookup({ serialNumber: '2693' }, fakeApi()), /date is required/);
  const api = fakeApi();
  api.listDispatchTransactions = async () => { throw Error('ERP unavailable'); };
  await assert.rejects(dispatchErpLookup({ job: '1386' }, api), /ERP unavailable/);
});
