import test from 'node:test';
import assert from 'node:assert/strict';
import { challanReuseEvidence, savedDispatchPayloads } from '../src/lib/dispatch-challan-reuse.mjs';

const payload = { dispatchType: 'Invoice', invoiceNo: '2598/2026-27', challanNo: '1985, 1986',
  jobCardNo: 1610, itemName: '25 x 36/ 150', dispatchQty: '10000' };
const other = { ...payload, id: 3869, invoiceNo: '2584/2026-27', jobCardNo: 399, itemName: 'Set-81_Budhsen 25 Cavity', dispatchQty: '600' };

test('a repeated challan on a separately identified invoice and job becomes a warning', () => {
  const sibling = { ...payload, id: 3867, itemName: '20X30/150', dispatchQty: '6000' };
  const result = challanReuseEvidence(payload, [other, sibling]);
  assert.deepEqual(result.remaining, [sibling]);
  assert.equal(result.warning.severity, 'visibility');
  assert.match(result.warning.reason, /1985, 1986.*2584\/2026-27/);
  assert.deepEqual(savedDispatchPayloads({ proposedPayloads: [], writePayloads: [sibling] }), [sibling]);
});

test('same-invoice, same-job, missing identity and linked deliveries cannot be waived as challan reuse', () => {
  for (const row of [
    { ...other, invoiceNo: payload.invoiceNo }, { ...other, jobCardNo: payload.jobCardNo },
    { ...other, invoiceNo: '' }, { ...other, itemName: '' }, { ...other, jobCardNo: null },
    { ...other, challanNo: 'OTHER' }, { ...other, dnNo: 'POPL/1' },
    { ...other, linkedDnNos: 'POPL/1' }, { ...other, dispatchType: 'Delivery Note' },
  ]) {
    const result = challanReuseEvidence(payload, [row]);
    assert.deepEqual(result.remaining, [row]);
    assert.equal(result.warning, null);
  }
  assert.equal(challanReuseEvidence({ ...payload, dispatchType: 'Only for Invoice' }, [other]).warning, null);
  assert.equal(challanReuseEvidence({ ...payload, jobCardId: 1711 }, [{ ...other, jobCardId: 1711 }]).warning, null);
  assert.equal(challanReuseEvidence(payload, []).warning, null);
});
