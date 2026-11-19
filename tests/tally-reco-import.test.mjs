import test from 'node:test';
import assert from 'node:assert/strict';
import { tallyRecoVoucher, tallyRecoMerge, tallyRecoPlan, tallyRecoQuantity } from '../src/lib/tally-reco-import.mjs';
const voucher = { Key: '["company","guid"]', CompanyGUID: 'company', VoucherGUID: 'guid', Company: 'Paras', Type: 'GST SALE', Number: '1/26-27', Date: '20261005', Party: 'Buyer', DispatchDocNo: '999', ItemAmountSum: '20' };
const item = { Key: voucher.Key, VoucherNumber: voucher.Number, Line: '1', Item: 'PRINTED BOOKS', Description: 'Title S.No 20 JOB-100', ActualQty: '10.000 Nos', BilledQty: '10 Nos', Rate: '2/Nos', Amount: '20', JOBReferences: '100', SerialReferences: '20', _row: 2 };
test('source controls reconcile item order, values and explicit references without conflating dispatch documents and challans', () => {
  const parsed = tallyRecoVoucher(voucher, [item]);
  assert.equal(parsed.lines[0].fields.jobReference, '100');
  assert.equal(parsed.lines[0].fields.challanNo, '');
  assert.equal(parsed.lines[0].fields.rate, 2);
  assert.deepEqual(tallyRecoQuantity('1,250.000 pcs'), { quantity: 1250, unit: 'pcs' });
  assert.throws(() => tallyRecoVoucher({ ...voucher, ItemAmountSum: '21' }, [item]), /reconcile/);
  assert.throws(() => tallyRecoVoucher(voucher, [{ ...item, Line: '2' }]), /identity/);
});
test('multiple references remain unallocated and Not Applicable never becomes a delivery link', () => {
  const parsed = tallyRecoVoucher(voucher, [{ ...item, SerialReferences: '20\n21', TrackingNumbers: 'Not Applicable' }]);
  assert.equal(parsed.lines[0].fields.serialReference, '');
  assert.equal(parsed.lines[0].evidence.allocationRequired, true);
  assert.equal(parsed.lines[0].fields.linkedDnNos, '');
});
test('blank fills preserve numeric zero, prior nonblank facts and the original source snapshot', () => {
  const incoming = tallyRecoVoucher(voucher, [item]).lines[0];
  const row = { partyName: 'Buyer', itemName: 'PRINTED BOOKS', quantity: 10, unit: 'Nos', rate: 0, amount: 20, challanNo: 'DN/10', sourceOriginal: { description: '' } };
  const merged = tallyRecoMerge(row, incoming, voucher);
  assert.equal(merged.fields.description, item.Description);
  assert.equal(merged.fields.rate, undefined);
  assert.equal(merged.conflicts.find(c => c.field === 'rate').existing, 0);
  assert.equal(merged.fields.challanNo, undefined);
  assert.equal(row.sourceOriginal.description, '');
});
test('known header-label corruption is corrected; another real buyer is retained as a conflict', () => {
  const incoming = tallyRecoVoucher(voucher, [item]).lines[0];
  assert.equal(tallyRecoMerge({ partyName: 'GSTIN/UIN:' }, incoming, voucher).fields.partyName, 'Buyer');
  const real = tallyRecoMerge({ partyName: 'Other Buyer' }, incoming, voucher);
  assert.equal(real.fields.partyName, undefined);
  assert.ok(real.conflicts.some(c => c.field === 'partyName'));
});
test('matching uses company, type, number and date, protects recorded entries and rejects differing line counts', () => {
  const doc = { _id: 'doc', companyKey: 'paras', voucherGuid: 'synthetic-guid', voucherTypeName: voucher.Type, voucherNumber: voucher.Number, voucherDate: '2026-10-05', lines: [{}] };
  const row = { _id: 'row', ...doc, sourcePresent: true, sourceLineIndex: 0, processingState: 'POSTED' };
  const input = { vouchers: [voucher], items: [item] };
  const result = tallyRecoPlan(input, [doc], [row]);
  assert.equal(result.protectedRows.length, 1);
  assert.equal(result.plans[0].mapped.length, 0);
  assert.equal(tallyRecoPlan(input, [], []).unmatched.length, 1);
  assert.equal(tallyRecoPlan(input, [doc], []).errors.length, 1);
});
