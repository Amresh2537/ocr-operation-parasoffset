import { rowIssues } from '../src/lib/review-issues.mjs';
import { sourceReviewInputs } from '../src/lib/review-flow.mjs';
import { sourceJobNumber } from '../src/lib/production-auto-match.js';
import { mockResolutionInputs } from './helpers/review-resolution-fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
const id = '507f1f77bcf86cd799439011';
const base = { _id: new ObjectId(id), fileId: new ObjectId(), fileName: 'printing.pdf', page: 1, sourceRow: 'Page 1 Row 1', rawText: 'Book', status: 'PENDING_REVIEW', jobNumber: 1, jobCardNumber: 1, jobName: 'Book', quantity: 100, selectedOperationId: 12, actualMachineId: 7, workDate: '2026-09-28', processType: 'PRINTING' };
let rows, warnings;
let learningCallbacks = [];
let learning = async () => {};
const matches = (row, q) => Object.entries(q).every(([key, value]) => value && typeof value === 'object' && !(value instanceof ObjectId) ? Object.entries(value).every(([op, arg]) => op === '$ne' ? String(row[key]) !== String(arg) : op === '$exists' ? (row[key] !== undefined) === arg : op === '$in' ? arg.includes(row[key]) : op === '$nin' ? !arg.includes(row[key]) : true) : String(row[key]) === String(value));
const db = { collection: () => ({ find: q => ({ toArray: async () => rows.filter(row => matches(row, q)) }), findOne: async q => rows.find(row => matches(row, q)), updateOne: async (q, update) => { const row = rows.find(row => matches(row, q)); if (!row) return { modifiedCount: 0 }; Object.assign(row, update.$set); for (const key of Object.keys(update.$unset || {})) delete row[key]; return { modifiedCount: 1 }; } }) };
const { POST } = await applicationModule('src/app/api/entries/[id]/review/route.js', { database: async () => db, requireErpSession: async () => ({ user: { userId: 'reviewer' } }), assessCanonicalEntry: async source => ({ canonical: { ...source, operationName: 'PRINTING' }, selectedCard: { jobCardNumber: source.jobCardNumber, jobName: source.jobName, names: [source.jobName], references: [] }, warnings }), confirmReviewerCorrections: (...args) => learning(...args), after: callback => learningCallbacks.push(callback), errorResponse: error => Response.json({ error: error.message }, { status: 400 }) }, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/erp-entry.js', 'src/lib/learned-rules-store.js', 'src/lib/http.js', 'next/server']));
const payload = { ...Object.fromEntries(['clientName', 'jobNameSearch', 'reference', 'sourceMachineName', 'shift', 'colour', 'printSpec', 'unit', 'side', 'operator'].map(key => [key, null])), jobNumber: 1, jobCardNumber: 1, jobName: 'Book', processType: 'PRINTING', workDate: base.workDate, quantity: 100, selectedOperationId: 12, actualMachineId: 7, remarks: 'Source checked', reviewNote: 'Source checked carefully' };
const call = body => { const input = { ...payload, ...body }; input.resolutions = mockResolutionInputs(rowIssues({ ...rows[0], ...input }, { card: { jobCardNumber: input.jobCardNumber, jobName: input.jobName, names: [input.jobName], references: [] }, warnings: body.warningAccepted ? [...warnings, ...(rows[0].uncertainties || []).map(value => `JSON uncertainty: ${value}`)] : [] })); return POST(new Request('http://mock/review', { method: 'POST', body: JSON.stringify(input) }), { params: Promise.resolve({ id }) }); };
test('review accepts an audited source digit correction but rejects an unaudited raw-text mismatch', async () => {
 rows = [{ ...base, jobNumber: 1118, localJobNumber: 1118, rawText: 'Header: CD-102-4 | Section: Job No - 118 | Row: 100' }]; warnings = [];
 const response = await call({ jobNumber: 1118, jobCardNumber: 1118, jobNumberMatchConfirmed: true });
 assert.equal(response.status, 200, JSON.stringify(await response.json()));
 rows = [{ ...base, rawText: 'Header: CD-102-4 | Section: Job No - 118 | Row: 100' }];
 const rejected = await call({ jobNumber: 1118, jobCardNumber: 1118 });
 assert.equal(rejected.status, 400);
 assert.match((await rejected.json()).error, /PDF row says Job No\. 118/);
});
test('review explicitly corrects a wrong printed Job No and preserves original evidence', async () => {
 const rawText = 'Header: Job No - 1417 | Row: 100';
 rows = [{ ...base, jobNumber: 1417, rawText, originalSource: { jobNumber: 1417, jobName: 'Book', rawText } }]; warnings = [];
 const response = await call({ jobNumber: 1754, jobCardNumber: 1754, jobNumberMatchConfirmed: true,
  jobNumberCorrectionConfirmedFor: 1754, reviewNote: 'PDF has wrong Job No 1417; verified correct job is 1754.' });
 assert.equal(response.status, 200, JSON.stringify(await response.json()));
 assert.equal(rows[0].jobNumber, 1754);assert.equal(rows[0].localJobNumber, 1754);
 assert.equal(sourceJobNumber(rows[0]),1754,'Reopening review must retain the corrected number');
 assert.equal(rows[0].rawText,rawText);assert.equal(rows[0].originalSource.jobNumber,1417);
 const audit=rows[0].issueResolutions.find(value=>value.code==='job_number_corrected');
 assert.deepEqual(audit.confirmedValues,{jobNumber:1754,previousJobNumber:1417});
 assert.equal(audit.reviewer,'reviewer');assert.match(audit.remark,/wrong Job No 1417/);
});
test('correction confirmation cannot authorize a different number or erase the number',async()=>{
 for(const jobNumber of [1755,null]) {
  rows=[{...base,jobNumber:1417,rawText:'Job No - 1417'}];warnings=[];
  const response=await call({jobNumber,jobCardNumber:1754,jobNumberCorrectionConfirmedFor:1754});
  assert.equal(response.status,400);assert.equal(rows[0].jobNumber,1417);assert.equal(rows[0].localJobNumber,undefined);
 }
});
test('correction is not applied before remaining review checks succeed',async()=>{
 rows=[{...base,jobNumber:1417,rawText:'Job No - 1417'}];warnings=['ERP caution'];
 const response=await call({jobNumber:1754,jobCardNumber:1754,jobNumberCorrectionConfirmedFor:1754});
 assert.equal(response.status,409);assert.equal(rows[0].jobNumber,1417);assert.equal(rows[0].localJobNumber,undefined);
});
test('confirmed correction cannot change a saved or queued entry',async()=>{
 for(const changes of [{status:'SAVED'},{status:'ALREADY_SAVED'},{attemptId:'attempt'},{saveQueue:{status:'QUEUED'}}]) {
  rows=[{...base,jobNumber:1417,rawText:'Job No - 1417',...changes}];warnings=[];
  const response=await call({jobNumber:1754,jobCardNumber:1754,jobNumberCorrectionConfirmedFor:1754});
  assert.equal(response.status,400);assert.equal(rows[0].jobNumber,1417);
 }
});
for (const [name, changes, blocked] of [['same date', {}, true], ['different shift', { shift: 'Night' }, false], ['different date', { workDate: '2026-09-01' }, false], ['different machine', { actualMachineId: 99 }, true], ['different quantity', { quantity: 101 }, false]]) {
 test(`review duplicate: ${name}`, async () => {
  rows = [{ ...base }, { ...base, _id: new ObjectId(), status: 'SAVED', completionId: 77, savedBy: 'earlier-reviewer', ...changes }]; warnings = [];
  const response = await call({}); const result = await response.json();
  assert.equal(response.status, 200);
  if (blocked) { assert.equal(result.status,"ALREADY_SAVED"); assert.equal(result.completionId,77); assert.match(result.message,/earlier-reviewer/); }
 });
}

test('review confirms row uncertainty while document warning stays at file level', async () => {
 rows = [{ ...base, uncertainties: ['Job name unclear'], documentWarnings: ['Page header unclear'] }]; warnings = [];
 const first = await call({}); assert.equal(first.status, 409); const body = await first.json();
 assert.deepEqual(body.warnings, ['JSON uncertainty: Job name unclear']);
 assert.equal(rows[0].status, 'PENDING_REVIEW');
 assert.equal((await call({ warningAccepted: true })).status, 200); assert.deepEqual(rows[0].acceptedWarnings, body.warnings); assert.ok(rows[0].warningAcceptedAt);
});

test('historical trial row is excluded from reviewer duplicate checks', async () => {
 const { semanticKey } = await applicationModule('src/lib/erp-mapping.js', {}, new Set());
 rows = [{ ...base }, { ...base, _id: new ObjectId(), status: 'TRIAL_SAVED', trialCompletionId: 'old-trial', semanticKey: semanticKey(base) }]; warnings = [];
 const response = await call({}); assert.equal(response.status, 200, JSON.stringify(await response.json()));
 assert.equal(rows[0].status, 'MATCHED'); assert.equal(rows[1].status, 'TRIAL_SAVED');
});

test('simplified source review leaves quantity and ERP warnings unaccepted until save', async () => {
 rows = [{ ...base, erpPendingQuantity: { operationId: 12, pendingQty: 20 } }];
 warnings = ['Qty 100, ERP pending 20, excess 80', 'Source quantity needs confirmation'];
 const input = { ...payload, deferSaveWarnings: true };
 input.resolutions = sourceReviewInputs({ ...rows[0], ...input }, { jobCardNumber: 1, jobName: 'Book', names: ['Book'], references: [] }, input.reviewNote);
 const response = await POST(new Request('http://mock/review', { method: 'POST', body: JSON.stringify(input) }), { params: Promise.resolve({ id }) });
 assert.equal(response.status, 200, JSON.stringify(await response.json()));
 assert.equal(rows[0].status, 'MATCHED');
 assert.deepEqual(rows[0].acceptedWarnings, []);
 assert.equal(rows[0].warningAcceptedAt, null);
 assert.ok(rows[0].issueResolutions.length > 0);
 assert.ok(rows[0].issueResolutions.every(value => value.code !== 'qty_over_pending' && !value.code.startsWith('erp_warning_')));
});

test('deferring save warnings still requires source issue resolutions', async () => {
 rows = [{ ...base }]; warnings = ['ERP caution'];
 const input = { ...payload, deferSaveWarnings: true, resolutions: [] };
 const response = await POST(new Request('http://mock/review', { method: 'POST', body: JSON.stringify(input) }), { params: Promise.resolve({ id }) });
 assert.equal(response.status, 400);
 assert.notEqual(rows[0].status, 'MATCHED');
});


test('Smart Scholars stored missing JC is resolved by the current explicit selection and shared source note', async () => {
 rows = [{ ...base, fileName: 'binding (4).pdf', jobName: 'Smart Scholars', jobNumber: 60, jobCardNumber: null, selectedOperationId: null, actualMachineId: null }]; warnings = [];
 const input = { ...payload, jobName: 'Smart Scholars', jobNumber: 60, jobCardNumber: 60, selectedOperationId: 3183, actualMachineId: 7, deferSaveWarnings: true };
 input.resolutions = sourceReviewInputs({ ...rows[0], ...input }, { jobCardNumber: 60, jobName: input.jobName, names: [input.jobName], references: [] }, input.reviewNote, rows[0]);
 assert.ok(input.resolutions.some(value => value.code === 'job_card_missing'));
 const response = await POST(new Request('http://mock/review', { method: 'POST', body: JSON.stringify(input) }), { params: Promise.resolve({ id }) });
 assert.equal(response.status, 200, JSON.stringify(await response.json()));
 assert.equal(rows[0].jobCardNumber, 60);
 assert.ok(rows[0].issueResolutions.some(value => value.code === 'job_card_missing' && value.reviewer === 'reviewer'));
});


test('review responds after durable approval without waiting for optional learning', async () => {
 rows = [{ ...base }]; warnings = []; learningCallbacks = [];
 let learned = false;
 learning = async () => { learned = true; throw new Error('optional learning unavailable'); };
 const response = await call({});
 assert.equal(response.status, 200);
 assert.equal(rows[0].status, 'MATCHED');
 assert.equal(learned, false);
 assert.equal(learningCallbacks.length, 1);
 await learningCallbacks[0]();
 assert.equal(learned, true);
 assert.equal(rows[0].status, 'MATCHED');
 learning = async () => {};
});
