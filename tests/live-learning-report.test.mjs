import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { writeModeBadge } from '../src/lib/write-mode.mjs';
import { ruleConfirmation, suggestLearnedRules, withLearnedSuggestions, ruleScope } from '../src/lib/learned-rules.mjs';
import { saveBlock } from '../src/lib/save-eligibility.mjs';
import { sourceWarnings } from '../src/lib/source-warnings.mjs';
import { uniqueErpOptions } from '../src/lib/unique-erp-options.mjs';
import { reportSummary, reportRows, reportCsv, reportMode, reportStatus, reportDate } from '../src/lib/save-report.mjs';

test('write mode badge only enables explicit live', () => {
  assert.equal(writeModeBadge('live').label, 'LIVE');
  assert.equal(writeModeBadge('trial').label, 'LIVE OFF');
  assert.match(writeModeBadge('trial').description, /Live mode off/);
  assert.equal(writeModeBadge('bad').label, 'LIVE OFF');
});

test('learned rule needs three distinct confirmations and applies only within group and party', () => {
  const first = ruleConfirmation(null, 'PRINTING', 'row-1');
  assert.equal(first.status, 'suggested');
  assert.equal(ruleConfirmation(first, 'PRINTING', 'row-1').confirmationCount, 1);
  const second = ruleConfirmation(first, 'PRINTING', 'row-2');
  const third = ruleConfirmation(second, 'PRINTING', 'row-3');
  assert.equal(second.status, 'suggested');
  assert.equal(third.status, 'trusted');
  const entry = { sourceGroup: 'printing', sourceParty: 'ABC Press', processType: 'Print', jobName: 'Book A', clientName: 'ABC Press' };
  const rule = { _id: '1', type: 'operation_alias', group: 'printing', party: 'abc press', pdf_text: 'Print', erp_target: 'PRINTING', active: true, status: 'trusted' };
  assert.equal(suggestLearnedRules(entry, [rule]).suggestions.operationName, 'PRINTING');
  assert.equal(suggestLearnedRules({ ...entry, sourceParty: 'Other' }, [rule]).applied.length, 0);
  assert.equal(suggestLearnedRules({ ...entry, sourceGroup: 'binding' }, [rule]).applied.length, 0);
  assert.equal(suggestLearnedRules(entry, [{ ...rule, active: false }]).applied.length, 0);
});

test('learned suggestions never bypass PDF Job No, missing operation or duplicate save block', () => {
  const base = { status: 'MATCHED', reviewed: true, jobNumber: 21, jobName: 'Book A', jobCardNumber: 269, processType: 'Printing', selectedOperationId: 12, quantity: 100 };
  assert.equal(saveBlock({ ...base, jobNumber: null, learnedRuleSuggestions: { jobCardNumber: 269 } }).reasonCode, 'missing_job_no');
  assert.equal(saveBlock({ ...base, sourceOperationMissing: true, operationConfirmedByReviewer: false, learnedRuleSuggestions: { operationName: 'PRINTING' } }).reasonCode, 'operation_missing');
  assert.equal(saveBlock({ ...base, status: 'SAVED' }).reasonCode, 'already_saved_in_erp');
});

test('row cautions exclude document warnings and ERP option IDs stay unique', () => {
  assert.deepEqual(sourceWarnings({ uncertainties: ['check qty'], documentWarnings: ['whole file issue'] }), ['JSON uncertainty: check qty']);
  assert.deepEqual(uniqueErpOptions([{ operationId: 1 }, { operationId: 1 }, { operationId: 2 }], 'operationId').map(item => item.operationId), [1, 2]);
});

test('Save Report separates trial/live, filters, counts and safely exports CSV', () => {
  const entries = [
    { id: '1', fileName: 'a.pdf', page: 1, status: 'TRIAL_SAVED', saveMode: 'trial', savedAt: '2026-10-02T00:00:00Z', savedBy: 'A' },
    { id: '2', fileName: 'a.pdf', page: 2, status: 'SAVED', saveMode: 'live', savedAt: '2026-10-03T00:00:00Z', completionId: 45, jobName: '=2+2' },
    { id: '3', fileName: 'b.pdf', status: 'VERIFICATION_REQUIRED', saveMode: 'live' },
    { id: '4', fileName: 'b.pdf', status: 'REJECTED' },
    { id: '5', fileName: 'b.pdf', status: 'DUPLICATE' },
  ];
  assert.deepEqual(reportSummary(entries), { saved: 1, trial_saved: 1, pending: 0, needs_verify: 1, rejected: 1, ignored: 0, duplicate_blocked: 1, operation_not_in_erp: 0 });
  assert.deepEqual(reportRows(entries, { mode: 'trial' }).map(entry => entry.id), ['1']);
  assert.deepEqual(reportRows(entries, { file: 'a.pdf', status: 'saved', date: '2026-10-03' }).map(entry => entry.id), ['2']);
  assert.equal(reportMode(entries[0]), 'trial');
  assert.match(reportCsv(entries), /ERP completion ID/);
});

test('header and save controls disable non-live mode', () => {
  const source = readFileSync(new URL('../src/components/Dashboard.js', import.meta.url), 'utf8');
  assert.match(source, /aria-label="Current PDF ERP write mode"/);
  assert.doesNotMatch(source, /Trial mein save hoga|Save to trial|Dry-run save/);
  assert.match(source, /Prepare live review/);
  assert.match(source, /re-review-live/);
  assert.ok((source.match(/!liveModeEnabled\(configured.pdfWriteMode\)/g) || []).length >= 3);
  assert.match(source, /async function saveRow[\s\S]*?!liveModeEnabled\(configured.pdfWriteMode\)/);
  assert.doesNotMatch(source, /configured.pdfWriteMode \|\| "live"/);
});

test('new PDFs receive all four scoped suggestions and disabling clears stale applications', () => {
  const entry = { fileName: 'post press new.pdf', clientName: 'ABC', processType: 'Coat', sourceMachineName: 'UV 1', jobName: 'Book' };
  assert.deepEqual(ruleScope(entry), { group: 'post-press', party: 'abc' });
  const rules = ['operation_alias', 'machine_alias', 'party_alias', 'job_name_to_jobcard'].map((type, index) => ({ _id: String(index), type, group: 'post-press', party: 'abc', pdf_text: ['Coat', 'UV 1', 'ABC', 'Book'][index], erp_target: ['UV COATING', '7', 'ABC Ltd', '21'][index], active: true, status: 'suggested' }));
  const applied = withLearnedSuggestions(entry, rules);
  assert.deepEqual(applied.learnedRuleSuggestions, { operationName: 'UV COATING', machineId: '7', partyName: 'ABC Ltd', jobCardNumber: '21' });
  assert.deepEqual(withLearnedSuggestions(applied, []).appliedRules, []);
  assert.deepEqual(withLearnedSuggestions(applied, []).learnedRuleSuggestions, {});
  assert.equal(withLearnedSuggestions({ ...entry, fileName: 'unknown.pdf' }, rules).appliedRules.length, 0);
  const original = { ...entry, processType: 'changed', originalSource: { processType: 'Coat' } };
  assert.equal(withLearnedSuggestions(original, rules).learnedRuleSuggestions.operationName, 'UV COATING');
  assert.equal(ruleConfirmation(ruleConfirmation(null, 'A', 'r1'), 'B', 'r2').confirmationCount, 1);
});

test('report requires ERP completion evidence for Saved and preserves local date filters', () => {
  assert.equal(reportStatus({ status: 'SAVED' }), 'needs_verify');
  assert.equal(reportStatus({ status: 'TRIAL_SAVED', trialCompletionId: 't1' }), 'trial_saved');
  assert.equal(reportMode({ status: 'PENDING_REVIEW' }), 'unverified');
  assert.equal(reportDate('2026-10-02T20:00:00Z'), '2026-10-03');
  assert.equal(reportRows([{ savedAt: '2026-10-02T20:00:00Z' }], { date: '2026-10-03' }).length, 1);
  assert.match(reportCsv([{ status: 'SAVED' }]), /unverified/);
});
