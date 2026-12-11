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

const delivery = { id: 4313, challanNo: '2308', dispatchDate: '2026-12-07', dispatchType: 'Delivery Note',
  dnNo: 'POPL/1521/26-27', invoiceNo: '', linkedDnNos: '', jobCardNo: 1023, jobCardId: 1107, dispatchOrderId: 2131,
  itemName: '101 MORAL STORIES (PAPERBACK EDITION)', itemCode: '9789353765965', partyName: 'OM BOOKS INTERNATIONAL',
  dispatchQty: '750', effectiveQty: '750', isAdhoc: false };
const invoice = { ...delivery, id: 4315, dispatchType: 'Invoice', dnNo: '', invoiceNo: '2776/2026-27' };
const pending = { ...delivery, jobCardNo: 1769, jobCardId: null, dispatchOrderId: null,
  itemName: 'DO TO DOT COLOURING BOOK LEVEL 1 (OM-25-POR-4121)', itemCode: '9789385273209', dispatchQty: '1113', effectiveQty: '1113' };

test('1521 accounts for an already saved sibling invoice through its exact verified delivery, without closing the pending book', () => {
  const result = challanReuseEvidence(pending, [delivery, invoice], [delivery]);
  assert.deepEqual(result.remaining, [delivery]);
  assert.deepEqual(result.otherInvoices, [invoice]);
  assert.equal(result.warning.severity, 'visibility');
  assert.match(result.warning.reason, /already recorded sibling items.*selected item still requires/);
  const selectedInvoice = { ...invoice, jobCardNo: pending.jobCardNo, itemName: pending.itemName, itemCode: pending.itemCode };
  assert.ok(challanReuseEvidence(pending, [delivery, selectedInvoice], [delivery]).remaining.includes(selectedInvoice));
});

test('a foreign invoice cannot be explained by an unverified, changed or unrelated sibling delivery', () => {
  assert.deepEqual(challanReuseEvidence(pending, [delivery, invoice]).remaining, [delivery, invoice]);
  assert.deepEqual(challanReuseEvidence(pending, [invoice], [delivery]).remaining, [invoice]);
  for (const changed of [{ dispatchQty: '751' }, { itemName: 'OTHER BOOK' }, { itemCode: 'OTHER ISBN' },
    { partyName: 'Other buyer' }, { jobCardNo: 999 }, { jobCardId: 999 }, { dispatchDate: '2026-12-08' },
    { dnNo: 'POPL/OTHER/26-27' }, { linkedDnNos: 'POPL/OTHER/26-27' }, { invoiceNo: '' }]) {
    const row = { ...invoice, ...changed };
    assert.deepEqual(challanReuseEvidence(pending, [delivery, row], [delivery]).remaining, [delivery, row]);
  }
  const otherKnownDn = { ...delivery, dnNo: 'POPL/OTHER/26-27' };
  assert.deepEqual(challanReuseEvidence(pending, [delivery, invoice], [otherKnownDn]).remaining, [delivery, invoice]);
});
