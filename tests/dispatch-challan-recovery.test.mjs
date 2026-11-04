import test from 'node:test';
import assert from 'node:assert/strict';
import { recoverMissingDispatchChallans } from '../src/lib/dispatch-challan-recovery.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const now = new Date('2026-10-29T10:00:00Z');
function fixture() {
  const document = { companyKey: 'paras', voucherGuid: 'invoice-772', alterId: 12, challanNo: '', lines: [{ lineIdentity: 'box', challanNo: '' }] };
  const line = { companyKey: 'paras', voucherGuid: document.voucherGuid, lineIdentity: 'box', sourceAlterId: 12, sourcePresent: true,
    challanNo: '', processingState: 'REVIEW_REQUIRED', version: 3, reportOnly: false, quantity: 3120,
    overrides: { values: { jobCardNo: '772' } }, proposedPayloads: [{ challanNo: '' }], ruleResult: 'missing_chalan' };
  const incoming = { voucherGuid: document.voucherGuid, alterId: 12, challanNo: '110', lines: [{ lineIdentity: 'box', challanNo: '110' }] };
  const db = memorySaveDb({ dispatch_documents: [document], dispatch_lines: [line] });
  return { document, line, incoming, db };
}

test('same-version reconciliation restores missing challan and queues only report-only rechecking', async () => {
  const { db, document, line, incoming } = fixture();
  await recoverMissingDispatchChallans(db, document, incoming, 'paras', now);
  assert.equal(document.challanNo, '110');
  assert.equal(document.lines[0].challanNo, '110');
  assert.equal(line.challanNo, '110');
  assert.equal(line.sourceOriginal.challanNo, '110');
  assert.equal(line.processingState, 'UNPROCESSED');
  assert.equal(line.reportOnly, true);
  assert.equal(line.version, 4);
  assert.equal(line.quantity, 3120);
  assert.equal(line.overrides.values.jobCardNo, '772');
  assert.equal(line.proposedPayloads, undefined);
  await recoverMissingDispatchChallans(db, document, incoming, 'paras', now);
  assert.equal(line.version, 4, 'repeated reconciliation does not reopen the line');
});

test('recovery never reopens posted, uncertain, attempted, removed or different-version lines', async () => {
  for (const changes of [
    ...['POSTED', 'ALREADY_RECORDED', 'POSTING', 'VERIFICATION_REQUIRED', 'SOURCE_CHANGED_AFTER_POST'].map(processingState => ({ processingState })),
    { attemptId: 'attempt' }, { sourceAlterId: 13 }, { sourcePresent: false }, { challanNo: 'confirmed-99' },
  ]) {
    const { db, document, line, incoming } = fixture();
    Object.assign(line, changes);
    await recoverMissingDispatchChallans(db, document, incoming, 'paras', now);
    assert.equal(line.version, 3);
    assert.equal(line.challanNo, changes.challanNo || '');
  }
});

test('changed, cancelled or optional vouchers cannot repair historical source fields', async () => {
  for (const changes of [{ alterId: 11 }, { alterId: 13 }, { isCancelled: true }, { isOptional: true }]) {
    const { db, document, line, incoming } = fixture();
    await recoverMissingDispatchChallans(db, document, { ...incoming, ...changes }, 'paras', now);
    assert.equal(document.challanNo, '');
    assert.equal(line.version, 3);
  }
});


test('conflicting stored header evidence is preserved instead of being propagated to blank lines', async () => {
  const { db, document, line, incoming } = fixture();
  document.challanNo = 'confirmed-99';
  await recoverMissingDispatchChallans(db, document, incoming, 'paras', now);
  assert.equal(document.challanNo, 'confirmed-99');
  assert.equal(line.challanNo, '');
  assert.equal(line.version, 3);
});

test('same-version reconciliation repairs truncated invoice identity and DN metadata', async () => {
  const { db, document, line, incoming } = fixture();
  document.challanNo = incoming.challanNo = '';
  Object.assign(document.lines[0], { description: 'JOB WORK', serialReference: '-' });
  Object.assign(line, { description: 'JOB WORK', serialReference: '-' });
  Object.assign(incoming.lines[0], { challanNo: '', description: 'JOB WORK\nARTWIZ FOR CLASS 2\nS.NO:- 1903, JOB:- 891', jobReference: '891', serialReference: '1903', linkedDnNos: 'POPL/1124/26-27, POPL/1160/26-27' });
  await recoverMissingDispatchChallans(db, document, incoming, 'paras', now);
  assert.equal(line.jobReference, '891');
  assert.equal(line.serialReference, '1903');
  assert.match(line.description, /ARTWIZ FOR CLASS 2/);
  assert.match(line.linkedDnNos, /POPL\/1160/);
  assert.equal(line.challanNo, '');
  assert.equal(line.overrides.values.jobCardNo, '772');
  assert.equal(line.reportOnly, true);
  assert.equal(line.processingState, 'UNPROCESSED');
});

test('same-version reconciliation enriches PO and complete source once while preserving locked rows', async () => {
  for (const processingState of ['REVIEW_REQUIRED', 'POSTED', 'VERIFICATION_REQUIRED']) {
    const { db, document, line, incoming } = fixture();
    line.processingState = processingState;
    document.challanNo = incoming.challanNo = line.challanNo = '110';
    incoming.source = { invoice: { poNumber: 'OS036/26-27', vehicleNumber: 'DL01LX4637' }, tallyXml: '<VOUCHER>header</VOUCHER>' };
    incoming.lines[0].poNumber = 'OS036/26-27';
    incoming.lines[0].source = { details: { isbn: '9789388704380006', hsnSac: '998898' }, tallyXml: '<ALLINVENTORYENTRIES.LIST>item</ALLINVENTORYENTRIES.LIST>' };
    await recoverMissingDispatchChallans(db, document, incoming, 'paras', now);
    assert.equal(document.source.invoice.vehicleNumber, 'DL01LX4637');
    if (processingState === 'REVIEW_REQUIRED') {
      assert.equal(line.poNumber, 'OS036/26-27');
      assert.equal(line.source.details.isbn, '9789388704380006');
      assert.equal(line.sourceOriginal.source.details.hsnSac, '998898');
      assert.equal(line.version, 4);
      assert.equal(line.reportOnly, true);
      await recoverMissingDispatchChallans(db, document, incoming, 'paras', now);
      assert.equal(line.version, 4);
    } else {
      assert.equal(line.processingState, processingState);
      assert.equal(line.version, 3);
      assert.equal(line.source, undefined);
    }
  }
});
