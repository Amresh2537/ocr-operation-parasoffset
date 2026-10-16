import { savedUserLabel, savedUserName } from '../src/lib/saved-user-display.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { sourceReviewInputs } from '../src/lib/review-flow.mjs';
import { rowIssues } from '../src/lib/review-issues.mjs';
import { approveMockEvidence } from './helpers/review-resolution-fixtures.mjs';
import { rejectionReason } from '../src/lib/erp-rejection.mjs';
import { createStepTimer, saveStageTimings } from '../src/lib/step-timing.mjs';
let db, state, calls, responseCode, pending,actorNameGate;
const oldMode = process.env.PDF_ERP_WRITE_MODE;
after(() => { if (oldMode === undefined) delete process.env.PDF_ERP_WRITE_MODE; else process.env.PDF_ERP_WRITE_MODE = oldMode; });
const card = { cardKey: 'jc269', jobCardNumber: 269, jobName: 'Example Book', names: ['Example Book'], references: [] };
const services = {
  after: () => {},
  savedUserLabel, savedUserName,
  database: async () => db,
  requireErpSession: async () => ({ user: { userId: 'mock-reviewer', name: 'Mock reviewer' } }),
  userNameForAudit: async () => {await actorNameGate;return 'Mock reviewer';},
  createStepTimer: (flow, id) => createStepTimer(flow, id, () => {}), saveStageTimings,
  assessCanonicalEntry: async (source, options) => {
    assert.equal(options.freshOperations, true);
    if (source.actualMachineId === 999) throw Object.assign(Error('Machine invalid'), { reasonCode: 'machine_invalid' });
    return { canonical: { ...source, jobNumberMatchRequired: true, jobIdentityConflict: null, operationName: 'PRINTING', actualMachineName: 'CD-6LX', erpUnit: 'sheets', erpPendingQuantity: { operationId: source.selectedOperationId, pendingQty: pending } }, selectedCard: card, warnings: [] };
  },
  verifySelectedCard: async () => card,
  confirmReviewerCorrections: async () => {},
  invalidatePdfErpMasterCache: () => {},
  findSavedCompletion: async entry => state.completions.find(item => item.remarks.includes(entry.attemptId) && item.completedQty === entry.payload.completedQty && item.actualMachineId === entry.payload.actualMachineId) || null,
  erpRequest: async (method, path, payload) => {
    calls.push({ method, path, payload });
    if (method === 'GET') return { code: 200, body: { operationKey: 10, jobCardNumber: 269, pendingQty: pending, workedQty: 20, completions: state.completions } };
    assert.equal(path, '/api/schedule/completions');
    if (responseCode === 201) state.completions.push({ id: 900, remarks: payload.remarks, completedQty: payload.completedQty, actualMachineId: payload.actualMachineId, workDate: payload.workDate });
    return { code: responseCode, body: { message: 'quantity exceeds pending SQL validator private details' }, excerpt: 'quantity exceeds pending SQL validator private details' };
  },
  errorResponse: error => Response.json({ error: error.message, reasonCode: error.reasonCode, ...(error.requiresConfirmation ? { requiresConfirmation: true, warningConfirmationToken: error.warningConfirmationToken, warnings: error.warnings, overQuantity: error.overQuantity } : {}) }, { status: error.status || 400 }),
};
const overrides = new Set(['next/server', 'src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/erp-entry.js', 'src/lib/http.js', 'src/lib/learned-rules-store.js', 'src/lib/saved-user-display.mjs', 'src/lib/pdf-erp-cache.js', 'src/lib/step-timing.mjs']);
const { saveApprovedEntry } = await applicationModule('src/lib/pdf-save.js', services, overrides);
const { POST } = await applicationModule('src/app/api/entries/[id]/fix-resubmit/route.js', services, overrides);
function setup() {
  process.env.PDF_ERP_WRITE_MODE = 'live'; // Only the injected in-memory ERP receives writes.
  const workDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const row = { _id: new ObjectId(), status: 'MATCHED', reviewed: true, jobNumber: 269, jobCardNumber: 269, jobCardKey: 'jc269', jobName: 'Example Book', quantity: 10, unit: 'sheets', selectedOperationId: 10, actualMachineId: 7, sourceMachineName: 'CD-6LX', processType: 'PRINTING', workDate, shift: 'Day', remarks: 'Mock source checked', updatedAt: new Date() };
  row.jobNumberMatchReview = { sourceJobNumber: 269, jobCardNumber: 269, jobCardKey: 'jc269', confirmedBy: 'mock-reviewer', confirmedAt: new Date() };
  approveMockEvidence(row, { card });
  state = { entries: [row], completions: [] }; db = memorySaveDb(state); calls = []; pending = 100; responseCode = 422;
  return row;
}
function fixInput(row, changes = {}) {
  const source = { ...row, ...changes, status: 'PENDING_REVIEW', attemptId: undefined, reviewNote: 'Corrected after checking source' };
  const fields = ['clientName', 'jobName', 'jobNameSearch', 'reference', 'sourceMachineName', 'shift', 'processType', 'colour', 'printSpec', 'workDate', 'unit', 'side', 'operator'];
  return { rejectionAttemptId: row.attemptId, confirmed: true, review: { ...Object.fromEntries(fields.map(field => [field, source[field] || null])), jobNumber: source.jobNumber, jobCardNumber: source.jobCardNumber, jobCardKey: source.jobCardKey, selectedOperationId: source.selectedOperationId, actualMachineId: source.actualMachineId, quantity: source.quantity, remarks: source.remarks, reviewNote: source.reviewNote, jobNumberMatchConfirmed: true, resolutions: sourceReviewInputs(source, card, source.reviewNote) } };
}
const submit = (row, input) => POST(new Request('http://mock/fix-resubmit', { method: 'POST', body: JSON.stringify(input) }), { params: Promise.resolve({ id: String(row._id) }) });

test('entry loading overlaps saver-name lookup while audit intent still precedes the ERP write',async()=>{
  const row=setup();
  let finishName,entryRead=false;
  actorNameGate=new Promise(resolve=>{finishName=resolve;});
  const collection=db.collection.bind(db);
  db.collection=name=>{
    const result=collection(name);
    if(name==='entries'){
      const find=result.findOne.bind(result);
      result.findOne=(...args)=>{entryRead=true;return find(...args);};
    }
    return result;
  };
  const running=saveApprovedEntry(String(row._id));
  try{
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(entryRead,true);
    assert.equal(calls.some(call=>call.method==='POST'),false);
  }finally{finishName();actorNameGate=null;}
  assert.equal((await running).status,'ERP_REJECTED');
});

test('reject -> friendly popup reason -> fix -> fresh resubmit preserves old rejection and verifies readback', async () => {
  const row = setup();
  const rejected = await saveApprovedEntry(String(row._id));
  assert.equal(rejected.status, 'ERP_REJECTED'); assert.equal(rejected.reasonCode, 'qty_over_pending');
  assert.doesNotMatch(rejected.message, /SQL|private details/);
  assert.equal(rejectionReason(row.submissionError.reasonCode, row.submissionError.validatorReason).code, 'qty_over_pending');
  const oldAttempt = row.attemptId;
  responseCode = 201;
  const response = await submit(row, fixInput(row, { quantity: 5 }));
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  assert.equal((await response.json()).status, 'SAVED');
  assert.equal(row.quantity, 5); assert.equal(row.completionId, 900);
  assert.notEqual(row.attemptId, oldAttempt);
  assert.equal(row.rejectionHistory[0].attemptId, oldAttempt);
  assert.match(row.rejectionHistory[0].response, /SQL/);
  assert.equal(state.production_save_attempts.find(item => item.attemptId === oldAttempt).outcome, 'ERP_REJECTED');
  assert.equal(calls.filter(call => call.method === 'POST').length, 2);
  assert.ok(calls.filter(call => call.method === 'GET').length >= 2);
});

test('duplicate fix/resubmit resolves existing completion and never posts a second completion', async () => {
  const row = setup(); await saveApprovedEntry(String(row._id));
  const originalAttempt = row.attemptId;
  state.completions.push({ id: 777, completedQty: 5, workDate: row.workDate, remarks: 'Shift: Day' });
  responseCode = 201;
  const response = await submit(row, fixInput(row, { quantity: 5 }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'ALREADY_SAVED', JSON.stringify(body));
  assert.equal(body.completionId,777);
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
  assert.equal(row.rejectionHistory[0].attemptId, originalAttempt);
});

for (const code of [408, 499, 500]) test(`uncertain HTTP ${code} requires Verify ERP and cannot resubmit`, async () => {
  const row = setup(); responseCode = code;
  assert.equal((await saveApprovedEntry(String(row._id))).status, 'VERIFICATION_REQUIRED');
  const oldAttempt = row.attemptId; const before = calls.length;
  const response = await submit(row, fixInput(row, { quantity: 5 }));
  assert.equal(response.status, 400); assert.equal((await response.json()).reasonCode, 'needs_verification');
  assert.equal(row.attemptId, oldAttempt); assert.equal(row.status, 'VERIFICATION_REQUIRED');
  assert.equal(calls.length, before); assert.equal(row.rejectionHistory, undefined);
});

test('direct-save click cannot authorize excess, including pending zero; missing flag is blocked', async () => {
  for (const pendingQty of [5, 0]) {
    const row = setup(); pending = pendingQty; responseCode = 201;
    let challenge;
    await assert.rejects(saveApprovedEntry(String(row._id), { directSave: true }), error => { challenge = error; return error.requiresConfirmation; });
    assert.equal(calls.some(call => call.method === 'POST'), false);
    assert.match(challenge.warnings.join(' '), new RegExp(`Qty 10, pending ${pendingQty}, excess ${10 - pendingQty}`));
    await assert.rejects(saveApprovedEntry(String(row._id), { warningConfirmationToken: challenge.warningConfirmationToken, resolutionRemark: 'Checked excess against original PDF' }), error => error.requiresConfirmation);
    assert.equal(calls.some(call => call.method === 'POST'), false);
    const result = await saveApprovedEntry(String(row._id), { warningConfirmationToken: challenge.warningConfirmationToken, overQuantityOverride: true, resolutionRemark: 'Checked excess against original PDF' });
    assert.equal(result.status, 'SAVED');
    assert.equal(row.overQuantity.override, true);
  }
});

test('stale pending and expired challenge cannot authorize an excess write', async () => {
  for (const kind of ['stale', 'expired']) {
    const row = setup(); pending = 5; responseCode = 201;
    let challenge;
    await assert.rejects(saveApprovedEntry(String(row._id)), error => { challenge = error; return error.requiresConfirmation; });
    if (kind === 'stale') pending = 0;
    if (kind === 'expired') row.pendingSaveWarningIssuedAt = new Date(Date.now() - 300001);
    await assert.rejects(saveApprovedEntry(String(row._id), { warningConfirmationToken: challenge.warningConfirmationToken, overQuantityOverride: true, resolutionRemark: 'Checked fresh pending and excess' }));
    assert.equal(calls.some(call => call.method === 'POST'), false);
  }
});

test('a fresh excess confirmation accepts an optional note while recording the reviewer',async()=>{
  const row=setup(); pending=5; responseCode=201;
  let challenge;
  await assert.rejects(saveApprovedEntry(String(row._id)),error=>{challenge=error;return error.requiresConfirmation;});
  const result=await saveApprovedEntry(String(row._id),{warningConfirmationToken:challenge.warningConfirmationToken,overQuantityOverride:true});
  assert.equal(result.status,'SAVED');
  const resolution=row.issueResolutions.find(value=>value.code==='qty_over_pending');
  assert.equal(resolution.remark,'');
  assert.equal(resolution.reviewer,'mock-reviewer');
  assert.equal(resolution.override,true);
});

test('unknown pending blocks before ERP write', async () => {
  const row = setup(); pending = null; responseCode = 201;
  await assert.rejects(saveApprovedEntry(String(row._id), { directSave: true }), error => error.reasonCode === 'pending_unverified');
  assert.equal(calls.some(call => call.method === 'POST'), false);
});

test('reason categories distinguish closed operation, machine and job card fixes', () => {
  assert.equal(rejectionReason(null, 'operation is closed').code, 'operation_closed');
  assert.equal(rejectionReason(null, 'machine invalid').code, 'machine_invalid');
  assert.equal(rejectionReason(null, 'Job card closed').code, 'job_card_invalid');
  assert.ok(rowIssues({ status: 'VERIFICATION_REQUIRED', attemptId: 'attempt' }).some(issue => issue.code === 'needs_verify'));
});
