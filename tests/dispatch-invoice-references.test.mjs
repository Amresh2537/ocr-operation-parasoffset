import './helpers/mock-tally-transport.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchReferences, dispatchSourceReferences } from '../bridge/dispatch-references.mjs';
import { readChangedVouchers } from '../bridge/tally.mjs';
import { tallyExportForRequest } from './helpers/tally-export.mjs';
import { evaluateDispatchRules } from '../src/lib/dispatch-rules.mjs';

const dns = 'POPL/1124/26-27, POPL/1160/26-27, POPL/1168/26-27, POPL/1251/26-27';
test('slashed D/N labels recover invoice links without changing challan identity', () => {
  for (const label of ['D/N', 'D / N No.', 'D.N.', 'DN']) {
    const refs = dispatchSourceReferences({ voucherNumber: '2918/2026-27',
      source: { orderTerms: `Against ${label}: POPL/1588/26-27` }, challanNo: '1870' });
    assert.equal(refs.linkedDnNos, 'POPL/1588/26-27');
    assert.equal(refs.challanNo, '1870');
  }
  assert.equal(dispatchReferences('D/N Date: 21 December').linkedDnNos, '');
});
test('invoice 2415 punctuation preserves serial 1903, job 891 and all four delivery notes', () => {
  const refs = dispatchReferences(`AGAINST DELIVERY NOTE, ${dns}\nS.NO:- 1903, JOB:- 891`);
  assert.equal(refs.jobReference, '891');
  assert.equal(refs.serialReference, '1903');
  assert.equal(refs.linkedDnNos, dns);
  assert.equal(refs.challanNo, '', 'Linked DNs must not fabricate a dispatch challan');
  assert.equal(dispatchReferences('Delivery Note Date\nMode/Terms of Payment').linkedDnNos, '');
  assert.equal(dispatchReferences('DN No. 7').linkedDnNos, '7');
});

test('stored source references are recovered without replacing a reviewer correction', () => {
  const line = { description: 'S.NO:- 1903, JOB:- 891', serialReference: '-', jobReference: '' };
  assert.equal(dispatchSourceReferences(line).serialReference, '1903');
  assert.equal(dispatchSourceReferences(line).jobReference, '891');
  assert.equal(dispatchSourceReferences({ ...line, overrides: { values: { jobCardNo: '1411', serialReference: '55' } } }).serialReference, '55');
  assert.equal(line.serialReference, '-');
});

test('Tally invoice descriptions retain every line and isolate sibling JOB evidence', async t => {
  const description = lines => lines.map(text => `<BASICUSERDESCRIPTION>${text}</BASICUSERDESCRIPTION>`).join('');
  const item = (name, lines, qty) => `<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>${name}</STOCKITEMNAME><BASICUSERDESCRIPTION.LIST>${description(lines)}</BASICUSERDESCRIPTION.LIST><ACTUALQTY>${qty} Nos</ACTUALQTY></ALLINVENTORYENTRIES.LIST>`;
  const voucher = (number, header, items) => `<VOUCHER><GUID>${number}</GUID><ALTERID>1</ALTERID><DATE>20261102</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>${number}/2026-27</VOUCHERNUMBER>${header}${items}</VOUCHER>`;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => new Response(++calls === 1
    ? '<ENVELOPE><COMPANY><NAME>PARAS</NAME><GUID>paras</GUID></COMPANY></ENVELOPE>'
    : tallyExportForRequest(`<ENVELOPE>${voucher('2415', `<BASICORDERTERMS.LIST><BASICORDERTERMS>AGAINST DELIVERY NOTE, ${dns}</BASICORDERTERMS></BASICORDERTERMS.LIST>`, item('PRINTING CHARGES', ['JOB WORK', 'ARTWIZ FOR CLASS 2', 'S.NO:- 1903, JOB:- 891'], 15300))}${voucher('2416', '<BASICSHIPDOCUMENTNO>440</BASICSHIPDOCUMENTNO>', item('Slip Case', ['My First Library (Set of 10 Books) PACK 1', 'ISBN:- 9789353762889', 'S.No 1712, JOB:- 773'], 1136) + item('Other item', ['No printed identity'], 10))}</ENVELOPE>`, options.body)));
  const batch = await readChangedVouchers({ companyName: 'PARAS', tallyUrl: 'http://test', bridgeId: 'test', voucherTypes: ['Sales'], watermark: 0 });
  const first = batch.documents[0].lines[0];
  assert.equal(first.jobReference, '891');
  assert.equal(first.serialReference, '1903');
  assert.equal(first.linkedDnNos, dns);
  assert.match(first.description, /ARTWIZ FOR CLASS 2/);
  const second = batch.documents[1].lines[0];
  assert.equal(second.jobReference, '773');
  assert.equal(second.serialReference, '1712');
  assert.equal(second.challanNo, '440');
  assert.equal(batch.documents[1].lines[1].jobReference, '');
  const order = { id: 10, jobCardNo: 773, partyName: 'Publisher', itemName: 'My First Library (Set of 10 Books) PACK 1', orderQty: 2000, pendingQty: 2000 };
  const result = evaluateDispatchRules({ source: { ...second, partyName: 'Publisher', voucherNumber: '2416/2026-27', voucherTypeName: 'Sales', voucherDate: '2026-11-02' }, orders: [order], jobEntries: [{ jobNo: 773, serialNumber: 1712, itemName: order.itemName }] });
  assert.equal(result.ruleResult, 'exact_sno_and_job');
  assert.equal(result.outcome, 'READY_TO_POST');
  assert.equal(result.payloads[0].jobCardNo, 773);
});
