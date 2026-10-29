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
