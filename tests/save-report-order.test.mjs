import test from 'node:test';
import assert from 'node:assert/strict';
import { orderedReportRows, reportRows, reportCsv, reportSummary, liveReportRecords } from '../src/lib/save-report.mjs';

test('verified saves appear first, newest first, and other rows follow source page order', () => {
 const entries = [
  {id:'pending2',status:'PENDING_REVIEW',fileName:'b.pdf',page:2},
  {id:'old',status:'SAVED',completionId:1,savedAt:'2026-10-01T10:00:00Z'},
  {id:'pending1',status:'PENDING_REVIEW',fileName:'b.pdf',page:1},
  {id:'new',status:'SAVED',completionId:2,savedAt:'2026-10-02T10:00:00Z'},
  {id:'verify',status:'VERIFICATION_REQUIRED'},
 ];
 assert.deepEqual(orderedReportRows(entries).map(row=>row.id),['new','old','verify','pending1','pending2']);
 assert.equal(entries[0].id,'pending2');
});

test('saved-only view and export exclude unsaved and historical trial records', () => {
 const entries=[{id:'saved',status:'SAVED',completionId:12,fileName:'printing.pdf',trialSaveHistory:[{status:'TRIAL_SAVED',trialCompletionId:'trial-12',fileName:'printing.pdf'}]},{id:'pending',status:'PENDING_REVIEW',fileName:'pending.pdf'}];
 const visible=orderedReportRows(reportRows(entries,{status:'saved'}));
 assert.equal(visible.length,1);
 const csv=reportCsv(visible);
 assert.doesNotMatch(csv,/trial-12|pending.pdf/);
 assert.match(csv,/printing.pdf/);
});

test('live report removes trial rows, history and CSV columns while keeping reopened current rows', () => {
 const entries = [
  { id:'trial',status:'TRIAL_SAVED',saveMode:'trial',trialCompletionId:'test-id' },
  { id:'saved',status:'SAVED',completionId:12,trialSaveHistory:[{status:'TRIAL_SAVED',trialCompletionId:'old-test'}] },
  { id:'reopened',status:'PENDING_REVIEW',trialCompletionId:'prior-test',trialSaveHistory:[{status:'TRIAL_SAVED'}] },
 ];
 const current=liveReportRecords(entries);
 assert.deepEqual(current.map(row=>row.id),['saved','reopened']);
 assert.equal(reportSummary(current).trial_saved,0);
 assert.equal(reportRows(current).length,2);
 assert.doesNotMatch(reportCsv(entries,{liveOnly:true}),/Trial ID|test-id|old-test|prior-test|trial_saved/);
 assert.equal(entries[1].trialSaveHistory.length,1);
});
