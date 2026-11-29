import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchPartyKey } from '../src/lib/dispatch-party-name.mjs';
import { postingPartyMatches, postingCapacity } from '../src/lib/dispatch-posting-rules.mjs';
import { evaluateDispatchRules } from '../src/lib/dispatch-rules.mjs';

const buyer = 'DREAMLAND PUBLICATIONS, DELHI Board BooK';
const order = { id: 1817, jobCardNo: 840, jobCardId: 893, partyName: 'DREAMLAND PUBLICATIONS',
  itemName: 'LIL GIRL CREATE A FACE (MRP.300) PAD', orderQty: '4000', pendingQty: '1470' };
const entry = { id: 13653, jobNo: 840, serialNumber: 1821, jobCardId: 893, date: '01/08/2026',
  partyName: order.partyName, itemName: order.itemName, qty: '4000' };
const source = { voucherNumber: '1936/2026-27', voucherTypeName: 'GST SALE', voucherDate: '2026-09-23',
  jobReference: '840', serialReference: '1821', partyName: buyer, itemName: order.itemName,
  quantity: 1470, challanNo: '1212' };

test('the requested Dreamland label maps exactly without discarding other buyers or location suffixes', () => {
  assert.ok(postingPartyMatches(buyer, order.partyName));
  assert.ok(postingPartyMatches('Dreamland Publications, Delhi Board Book', order.partyName));
  for (const other of ['DREAMLAND PUBLICATIONS MUMBAI', 'DREAMLAND PUBLICATIONS DELHI',
    'DREAMLAND BOOKS', 'OTHER PUBLICATIONS, DELHI Board BooK']) {
    assert.equal(postingPartyMatches(other, order.partyName), false, other);
    assert.throws(() => postingCapacity({ partyName: other }, order, 1470, []), /Wrong party.*source buyer.*ERP buyer/);
  }
  assert.equal(dispatchPartyKey('constructor'), 'constructor');
});

test('order and FMS posting use the ERP buyer label and retain the original source label', () => {
  for (const orders of [[order], []]) {
    const result = evaluateDispatchRules({ source, orders, jobEntries: [entry] });
    assert.equal(result.outcome, 'READY_TO_POST');
    assert.equal(result.payloads[0].partyName, order.partyName);
    assert.equal(source.partyName, buyer);
    assert.ok(result.flags.some(flag => flag.code === 'erp_party_name_mapped' && flag.severity === 'visibility'));
  }
  assert.equal(postingCapacity(source, order, 1470, []).projectedQty, 4000);
  assert.throws(() => postingCapacity(source, order, 1476, []), /requested 1476.*allowed 4000/);
});

test('an unapproved buyer suffix is review-required before Save, even with an exact JC/S.No and sufficient balance', () => {
  const pacxgenOrder = { ...order, id: 1506, partyName: 'PACXGEN INTERNATIONAL' };
  const pacxgenEntry = { ...entry, partyName: pacxgenOrder.partyName };
  const pacxgenSource = { ...source, partyName: 'Pacxgen International (U.P)' };
  for (const options of [{}, { overrides: { values: { orderId: 1506 } } },
    { source: { ...pacxgenSource, linkedDnNos: 'POPL/1/26-27' }, linkedDnQuantityVerified: true }]) {
    const result = evaluateDispatchRules({ source: pacxgenSource, orders: [pacxgenOrder], jobEntries: [pacxgenEntry], ...options });
    assert.equal(result.outcome, 'REVIEW_REQUIRED');
    assert.equal(result.automaticMatch, null);
    assert.match(result.flags.find(flag => flag.code === 'party_name_mismatch').reason, /Tally: "Pacxgen International \(U.P\)". ERP: "PACXGEN INTERNATIONAL"/);
  }
  assert.throws(() => postingCapacity(pacxgenSource, pacxgenOrder, 1470, []), /Wrong party/);
});
