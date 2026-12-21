import test from 'node:test';
import assert from 'node:assert/strict';
import { equalDispatchSnapshotNumber } from '../src/lib/dispatch-value-policy.mjs';
import { transactionMatchesPayload } from '../src/lib/dispatch-rules.mjs';

test('identical explicit rate bases are verified without treating arbitrary text as a number', () => {
  assert.equal(equalDispatchSnapshotNumber('rate', '15.65/Nos', '15.650/nos'), true);
  for (const [a, b] of [['15.65/Nos', '15.65/Kg'], ['15.65/Nos', '15.65/100Nos'],
    ['15.65/Nos', '15.66/Nos'], ['15.65/Nos', '15.65'], ['invalid/Nos', 'invalid/Nos']])
    assert.equal(equalDispatchSnapshotNumber('rate', a, b), false);
  assert.equal(equalDispatchSnapshotNumber('rate', '15.65', 15.65), true);
  assert.equal(equalDispatchSnapshotNumber('dispatchQty', '6000/Nos', '6000/Nos'), false);
  assert.equal(equalDispatchSnapshotNumber('jobValue', '93900/Nos', '93900/Nos'), false);
});

test('an existing manual write with a unit-bearing rate passes strict matching only with unchanged quantity and item mapping', () => {
  const payload = { challanNo: '11500', invoiceNo: '436/2026-27', dnNo: '', dispatchDate: '2026-05-18',
    dispatchType: 'Invoice', jobCardNo: 687, jobCardId: 738, dispatchOrderId: 2074,
    partyName: 'HBNT PACKAGING & MANUFACTURING PVT LTD.', itemName: 'Box', dispatchQty: '6000', effectiveQty: '6000',
    rate: '15.65/Nos', jobValue: '93900.00', isAdhoc: false };
  const options = { strictDocument: true, requireItemMapping: true };
  assert.equal(transactionMatchesPayload({ ...payload, id: 4546 }, payload, options), true);
  for (const change of [{ dispatchQty: '6001' }, { jobCardNo: 73 }, { jobCardId: 739 },
    { dispatchOrderId: 2075 }, { partyName: 'Other buyer' }, { jobValue: '93901' }, { rate: '15.65/Kg' }])
    assert.equal(transactionMatchesPayload({ ...payload, id: 4546, ...change }, payload, options), false);
});
