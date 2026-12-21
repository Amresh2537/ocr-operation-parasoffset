import test from 'node:test';
import assert from 'node:assert/strict';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { saveStandingInstruction } from '../src/lib/dispatch-standing-instructions.mjs';
import { setPostingRule } from '../src/lib/dispatch-posting-rules.mjs';
import { admitReceivedVouchers } from '../src/lib/dispatch-queue-admission.mjs';

const actor = { type: 'mcp', userId: 'owner' };
const row = (extra = {}) => ({ companyKey: 'paras', voucherGuid: 'held', sourcePresent: true,
  voucherDate: '2026-12-01', voucherNumber: '2918/2026-27', voucherTypeName: 'GST SALE',
  processingState: 'REVIEW_REQUIRED', evaluatedAt: new Date(), reportOnly: true, syncMode: 'RECONCILIATION', ...extra });
const instruction = { companyKey: 'paras', ruleId: 'waste-policy', version: 0, active: true, mode: 'enforced',
  instruction: 'Use non-job waste paper invoices.', conditions: [],
  actions: [{ kind: 'non_job_dispatch', partyName: 'JAI SANTOSHI MATA WASTE PAPERS', itemName: 'Waste Paper' }], note: 'Owner instruction' };

test('saving an executable rule invalidates only open unattempted company work and preserves permissions', async () => {
  const rows = [row(), row({ attemptId: 'uncertain' }), row({ erpTransactionId: 5 }),
    row({ processingState: 'POSTED' }), row({ companyKey: 'other' }), row({ sourcePresent: false })];
  const db = memorySaveDb({ dispatch_lines: rows });
  await saveStandingInstruction(db, instruction, actor);
  assert.ok(rows[0].policyRecheckToken);
  assert.equal(rows[0].evaluatedAt, undefined);
  assert.equal(rows[0].reportOnly, true);
  assert.equal(rows[0].syncMode, 'RECONCILIATION');
  assert.equal(rows[0].processingState, 'REVIEW_REQUIRED');
  assert.ok(rows.slice(1).every(value => !value.policyRecheckToken && value.evaluatedAt));
  const previous = rows[0].policyRecheckToken;
  await saveStandingInstruction(db, { ...instruction, version: 1, active: false }, actor);
  assert.notEqual(rows[0].policyRecheckToken, previous);
});

test('guidance holds wake pending evaluations, as do tolerance updates', async () => {
  const current = row();
  const db = memorySaveDb({ dispatch_lines: [current] });
  await saveStandingInstruction(db, { ...instruction, mode: 'guidance', actions: [] }, actor);
  assert.ok(current.policyRecheckToken);
  const guidanceToken = current.policyRecheckToken;
  await setPostingRule(db, { companyKey: 'paras', partyName: 'Book International', tolerancePercent: 5,
    active: true, version: 0, note: 'Owner tolerance' }, actor);
  assert.ok(current.policyRecheckToken);
  assert.notEqual(current.policyRecheckToken, guidanceToken);
});

test('changed policy re-admits a held voucher once per token while preserving the active claim', () => {
  const held = { ...row(), policyRecheckTokens: ['old'] };
  const claimed = { ...row(), voucherGuid: 'claimed' };
  const invoice = { ...row(), voucherGuid: 'invoice' };
  const run = { status: 'BUSY', cursor: 1, queue: [held, claimed, invoice] };
  const changed = { ...held, policyRecheckTokens: ['new'] };
  const result = admitReceivedVouchers(run, [changed]);
  assert.equal(result.added, 1);
  assert.equal(result.queue[1], claimed);
  assert.equal(admitReceivedVouchers({ ...run, queue: result.queue }, [changed]), null);
  assert.equal(admitReceivedVouchers({ ...run, status: 'RUNNING', cursor: result.queue.length, queue: result.queue }, [changed]), null);
});
