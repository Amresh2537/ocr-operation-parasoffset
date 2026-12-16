import { rowIssues, warningIssues } from '../src/lib/review-issues.mjs';
import { mockResolutionInputs } from './helpers/review-resolution-fixtures.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { setTimeout as delay } from 'node:timers/promises';
import { writeFileSync } from 'node:fs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
const originalMode = process.env.PDF_ERP_WRITE_MODE;
const profiles = [];
const slowMock = process.env.SAVE_SPEED_SLOW_MOCK === '1';
const delayMs = slowMock ? { freshCard: 1500, freshOperationAndDuplicates: 2000, write: 6500, readback: 3500 } : { freshCard: 15, freshOperationAndDuplicates: 15, write: 45, readback: 25 };
let db, state, calls, callbacks, scenario, actor;
const rowId = '507f1f77bcf86cd799439011';
const operation = { operationKey: 8268, operationName: 'PRINTING', jobCardNumber: 269, jobName: 'Example Book', machineId: 7, machineName: 'CD-6LX', unit: 'sheets', pendingQty: 1000, status: 'Pending' };
const currentOperation = () => scenario.startsWith('unit-') ? { ...operation, operationName: 'SEWING', unit: scenario === 'unit-changed' ? 'pieces' : 'sheets' } : operation;
const card = { id: 269, jobCardNumber: 269, date: '2026-06-01', status: 'Open', jobNames: [{ name: 'Example Book' }] };
const services = {
  database: async () => db, requireErpSession: async () => { if(scenario === 'unauthorized') throw Object.assign(Error('Unauthorized'), { status: 401 }); return { user: { userId: actor, displayName: 'ERP Mock Reviewer' } }; },
  getWorkspaceSkills: async () => ({}), matchingSkills: async (_row, skills) => skills, confirmReviewerCorrections: async () => {},
  invalidatePdfErpMasterCache: () => {}, erpError: () => Error('Mock ERP unavailable'),
  after: callback => callbacks.push(callback),
  erpRequest: async (method, path, payload) => {
    calls.push({ method, path });
    if (method === 'POST') {
      assert.ok(state.entries[0].attemptId);
      assert.equal(state.production_save_attempts.at(-1).writeAttempted, true);
      await delay(delayMs.write);
      if (scenario === 'timeout') throw Error('Mock ERP timeout');
      state.completions.push({ id: 901, remarks: payload.remarks, completedQty: payload.completedQty, actualMachineId: payload.actualMachineId, workDate: payload.workDate });
      return { code: 201, excerpt: 'Mock completion accepted' };
    }
    if (path.startsWith('/api/job-cards')) { await delay(delayMs.freshCard); return { code: 200, body: [{ ...card, ...(scenario === 'closed' ? { status: 'Closed' } : {}) }] }; }
    if (path.includes('/operations?')) { await delay(15); return { code: 200, body: [currentOperation()] }; }
    if (path.endsWith('/machines')) { await delay(15); return { code: 200, body: [{ id: 7, name: 'CD-6LX' }] }; }
    await delay(state.entries[0].attemptId ? delayMs.readback : delayMs.freshOperationAndDuplicates);
    return { code: 200, body: { ...currentOperation(), pendingQty: scenario === 'reduced-pending' ? 50 : 1000, completions: scenario === 'no-readback' ? [] : state.completions } };
  },
};
services.pdfErpMasterRequest = path => services.erpRequest('GET', path);
const overrides = new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/workspace-skills.js', 'src/lib/pdf-erp-cache.js', 'src/lib/learned-rules-store.js', 'next/server']);
const { POST: approve } = await applicationModule('src/app/api/entries/[id]/review/route.js', services, overrides);
const { POST: enqueue, GET: snapshot } = await applicationModule('src/app/api/entries/save-queue/route.js', services, overrides);
function reset(kind = 'verified') {
  process.env.PDF_ERP_WRITE_MODE = 'live'; actor = 'reviewer'; scenario = kind; calls = []; callbacks = [];
  state = { entries: [{ _id: new ObjectId(rowId), fileName: 'printing.pdf', page: 1, sourceRow: 'Page 1 Row 1', rawText: 'Example Book', status: 'PENDING_REVIEW', jobNumber: 269, jobCardNumber: 269, jobName: 'Example Book', quantity: 100, selectedOperationId: 8268, actualMachineId: 7, workDate: '2026-09-28', processType: 'PRINTING', sourceMachineName: 'CD-6LX' }], completions: [] };
  // Historical production dates are anchored to their original upload time.
  state.entries[0].createdAt = new Date('2026-10-03T12:00:00Z');
  db = memorySaveDb(state);
}
async function review(changes = {}) {
  const source = state.entries[0];
  const input = { ...Object.fromEntries(['clientName','jobNameSearch','reference','shift','colour','printSpec','side','operator'].map(key => [key, null])), jobNumber: 269, jobCardNumber: 269, jobName: source.jobName, sourceMachineName: 'CD-6LX', processType: 'PRINTING', workDate: source.workDate, quantity: 100, unit: 'sheets', selectedOperationId: 8268, actualMachineId: 7, remarks: 'Mock source checked', reviewNote: 'Mock source checked carefully', warningAccepted: true, jobNumberMatchConfirmed: true, ...changes };
  input.resolutions = mockResolutionInputs(rowIssues({ ...source, ...input })).map(value => value.code === 'job_no_missing' && !input.jobNumber ? { ...value, action: 'confirm_by_name' } : value);
  const response = await approve(new Request('http://mock/review', { method: 'POST', body: JSON.stringify(input) }), { params: Promise.resolve({ id: rowId }) });
  assert.equal(response.status, 200, JSON.stringify(await response.json()));
  // Complete this request's optional after-response learning before scheduling
  // the separate queue request's worker callback.
  while (callbacks.length) await callbacks.shift()();
}
const queueRequest = input => enqueue(new Request('http://mock/queue', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }));

test('a confirmed printed Job No correction passes live validation and saves once', async () => {
  reset();
  const entry=state.entries[0];
  entry.jobNumber=1417;entry.rawText='Header: Job No - 1417 | Row: Example Book';
  entry.originalSource={jobNumber:1417,jobName:'Example Book'};
  await review({jobNumberCorrectionConfirmedFor:269,reviewNote:'PDF printed wrong Job No 1417; verified correct Job No 269.'});
  assert.equal(entry.jobNumber,269);assert.equal(entry.originalSource.jobNumber,1417);
  assert.equal(entry.localJobNumber,269);
  assert.equal(entry.resolutionHistory.find(value=>value.code==='job_number_corrected').confirmedValues.previousJobNumber,1417);
  await review();
  assert.equal(entry.jobNumber,269);assert.equal(entry.localJobNumber,269);
  assert.equal(entry.originalSource.jobNumber,1417);
  assert.equal(entry.resolutionHistory.filter(value=>value.code==='job_number_corrected').length,1);
  await queueRequest({ids:[rowId]});await callbacks.shift()();
  assert.equal(entry.status,'SAVED');
  assert.equal(calls.filter(call=>call.method==='POST').length,1);
  assert.equal(entry.jobCardNumber,269);assert.equal(entry.payload.operationId,8268);
});

test('correction history is retained when the corrected job has already been saved', async () => {
  reset();
  const entry=state.entries[0];
  state.entries.push({...entry,_id:new ObjectId(),shift:'Day',status:'SAVED',completionId:901,savedBy:'previous-reviewer'});
  entry.jobNumber=1417;entry.rawText='Header: Job No - 1417 | Row: Example Book';
  await review({shift:'Day',jobNumberCorrectionConfirmedFor:269,reviewNote:'PDF printed wrong Job No 1417; correct Job No is 269.'});
  assert.equal(entry.status,'ALREADY_SAVED');assert.equal(entry.existingCompletion.completionId,901);
  assert.equal(entry.jobNumber,269);assert.equal(entry.localJobNumber,269);assert.equal(entry.originalSource.jobNumber,1417);
  const audit=entry.resolutionHistory.find(value=>value.code==='job_number_corrected');
  assert.equal(audit.confirmedValues.previousJobNumber,1417);assert.equal(audit.reviewer,'reviewer');
  assert.equal(calls.filter(call=>call.method==='POST').length,0);
});

for (const note of [undefined, '', 'ok']) test(`single save confirmation accepts optional note: ${note ?? 'omitted'}`, async () => {
  reset(); await review({deferSaveWarnings:true}); scenario='reduced-pending'; calls=[];
  await queueRequest({ids:[rowId]}); await callbacks.shift()();
  const entry=state.entries[0];
  assert.equal(entry.saveQueue.status,'CONFIRMATION_REQUIRED');
  assert.equal(calls.filter(call=>call.method==='POST').length,0);
  const problems=[{code:'qty_over_pending'},...warningIssues(entry.pendingSaveWarnings)];
  const response=await queueRequest({ids:[rowId],warningConfirmationToken:entry.pendingSaveWarningToken,
    overQuantityOverride:true,resolutionRemark:note,
    resolutionInputs:problems.map(problem=>({code:problem.code,confirmed:true,override:problem.code==='qty_over_pending',remark:note}))});
  assert.equal(response.status,202);
  await callbacks.shift()();
  assert.equal(entry.status,'SAVED');
  assert.equal(entry.overQuantity.override,true);
  const evidence=entry.issueResolutions.find(value=>value.code==='qty_over_pending');
  assert.equal(evidence.remark,note || '');
  assert.equal(evidence.reviewer,'reviewer');
  assert.ok(evidence.confirmed && evidence.at);
  assert.equal(calls.filter(call=>call.method==='POST').length,1);
});

test('books vs sheets requires a bound unit confirmation and saves the reviewed count without multiplying sections', async () => {
  reset('unit-mismatch');
  const entry=state.entries[0];
  entry.rawText='Row: Thread=5, Section=12, totalbook=120, totalSection=1440';
  entry.originalSource={quantity:120,unit:'books'};
  await review({quantity:120,unit:'books',processType:'THREAD SEWING',deferSaveWarnings:true});
  assert.equal(entry.status,'MATCHED');
  assert.equal(entry.quantity,120);
  assert.equal(entry.unit,'books');
  assert.equal(entry.erpUnit,'sheets');
  calls=[];
  await queueRequest({ids:[rowId],directSave:true}); await callbacks.shift()();
  assert.equal(entry.saveQueue.status,'CONFIRMATION_REQUIRED');
  assert.equal(calls.filter(call=>call.method==='POST').length,0);
  assert.ok(entry.pendingSaveWarnings.some(note=>/PDF unit “books”.*ERP unit “sheets”/.test(note)));
  const token=entry.pendingSaveWarningToken;
  // Clicking direct save again cannot silently accept the mismatch.
  await queueRequest({ids:[rowId],directSave:true}); await callbacks.shift()();
  assert.equal(entry.saveQueue.status,'CONFIRMATION_REQUIRED');
  assert.equal(calls.filter(call=>call.method==='POST').length,0);
  await queueRequest({ids:[rowId],warningConfirmationToken:token,resolutionRemark:'Checked the source and ERP completed quantity in sheets'});
  await callbacks.shift()();
  assert.equal(entry.status,'SAVED');
  assert.equal(entry.payload.completedQty,120);
  assert.equal(entry.originalSource.unit,'books');
  assert.equal(entry.unit,'books');
  assert.equal(entry.saveWarningConfirmationMode,'warning_challenge');
  assert.ok(entry.issueResolutions.some(value=>value.code.startsWith('erp_warning_')&&value.remark.includes('completed quantity in sheets')));
  assert.equal(calls.filter(call=>call.method==='POST').length,1);
});

test('a fresh ERP unit change invalidates the earlier quantity confirmation', async () => {
  reset('unit-mismatch');
  await review({quantity:120,unit:'books',processType:'THREAD SEWING',deferSaveWarnings:true});
  await queueRequest({ids:[rowId],directSave:true}); await callbacks.shift()();
  const oldToken=state.entries[0].pendingSaveWarningToken;
  scenario='unit-changed'; calls=[];
  await queueRequest({ids:[rowId],warningConfirmationToken:oldToken,resolutionRemark:'Checked earlier sheets quantity'});
  await callbacks.shift()();
  const entry=state.entries[0];
  assert.equal(entry.saveQueue.status,'CONFIRMATION_REQUIRED');
  assert.notEqual(entry.pendingSaveWarningToken,oldToken);
  assert.ok(entry.pendingSaveWarnings.some(note=>/ERP unit “pieces”/.test(note)));
  assert.equal(calls.filter(call=>call.method==='POST').length,0);
});
for (const [kind, expected] of [['verified','SAVED'], ['timeout','VERIFICATION_REQUIRED'], ['no-readback','VERIFICATION_REQUIRED']]) {
  test(`real approval + queue route + save worker: ${kind}, persisted timings, no browser needed after acceptance`, async () => {
    reset(); await review(); scenario = kind; calls = [];
    const begin = performance.now(); const response = await queueRequest({ ids: [rowId] }); const acceptanceMs = Math.round(performance.now() - begin);
    assert.equal(response.status, 202); assert.equal((await response.json()).queued, 1);
    assert.equal(calls.some(call => call.method === 'POST'), false);
    assert.equal((await (await snapshot()).json()).active, 1);
    assert.equal(state.entries[0].status, 'MATCHED');
    // Finish the server after callback; no browser fetch or window remains.
    await callbacks.shift()();
    assert.equal(state.entries[0].status, expected);
    assert.equal(state.entries[0].saveQueue.status, expected);
    const attempt = state.production_save_attempts[0];
    assert.equal(attempt.outcome, expected);
    assert.ok(attempt.timings.writeMs >= 40);
    assert.equal(calls.filter(call => call.method === 'POST').length, 1);
    assert.equal(calls.some(call => call.path.endsWith('/machines') || call.path.includes('/operations?')), false);
    if (expected === 'SAVED') assert.equal(state.entries[0].completionId, 901);
    const result = await (await snapshot()).json(); assert.equal(result.active, 0); assert.equal(result.batches[0].completed, 1);
    profiles.push({ scenario: kind, acceptanceMs, configuredMockDelayMs: delayMs, timings: attempt.timings, outcome: attempt.outcome });
  });
}
test('queue preserves fresh quantity challenge; explicit bound override requeues and verifies, without losing review fingerprint', async () => {
  reset(); await review(); scenario = 'reduced-pending'; calls = [];
  await queueRequest({ ids: [rowId] }); await callbacks.shift()();
  assert.equal(state.entries[0].saveQueue.status, 'CONFIRMATION_REQUIRED');
  assert.equal(calls.some(call => call.method === 'POST'), false);
  const challenge = state.entries[0].saveQueue.result;
  assert.ok(challenge.requiresConfirmation); assert.equal(challenge.overQuantity.excessQty, 50);
  const response = await queueRequest({ ids: [rowId], warningConfirmationToken: challenge.warningConfirmationToken, overQuantityOverride: true, resolutionRemark: 'Source checked against fresh pending' });
  assert.equal((await response.json()).queued, 1); await callbacks.shift()();
  assert.equal(state.entries[0].status, 'SAVED'); assert.equal(state.entries[0].overQuantity.override, true);
});
test('direct save cannot bypass a fresh excess challenge; explicit confirmation saves and records override', async () => {
  reset(); await review(); scenario = 'reduced-pending'; calls = [];
  await queueRequest({ ids: [rowId] }); await callbacks.shift()();
  assert.equal(state.entries[0].saveQueue.status, 'CONFIRMATION_REQUIRED');
  assert.equal(calls.some(call => call.method === 'POST'), false);
  const response = await queueRequest({ ids: [rowId], directSave: true });
  assert.equal((await response.json()).queued, 1);
  await callbacks.shift()();
  assert.equal(state.entries[0].saveQueue.status, 'CONFIRMATION_REQUIRED');
  assert.equal(calls.some(call => call.method === 'POST'), false);
  const challenge = state.entries[0].saveQueue.result;
  await queueRequest({ ids: [rowId], warningConfirmationToken: challenge.warningConfirmationToken,
    overQuantityOverride: true, resolutionRemark: 'Mock source checked carefully' });
  await callbacks.shift()();
  assert.equal(state.entries[0].status, 'SAVED');
  assert.equal(state.entries[0].saveQueue.status, 'SAVED');
  assert.equal(state.entries[0].saveWarningConfirmationMode, 'warning_challenge');
  assert.equal(state.entries[0].overQuantity.override, true);
  assert.equal(state.entries[0].overQuantity.excessQty, 50);
  assert.ok(state.entries[0].acceptedSaveWarnings.length);
  assert.ok(state.entries[0].issueResolutions.some(value => value.code === 'qty_over_pending' && value.override && value.remark === 'Mock source checked carefully'));
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});

test('direct save keeps uncertain write protection and never resends on a second click', async () => {
  reset(); await review(); scenario = 'timeout'; calls = [];
  await queueRequest({ ids: [rowId], directSave: true }); await callbacks.shift()();
  assert.equal(state.entries[0].status, 'VERIFICATION_REQUIRED');
  const response = await queueRequest({ ids: [rowId], directSave: true });
  assert.equal((await response.json()).queued, 0);
  await callbacks.shift()();
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});
test('old source approval cannot authorize a fresh excess; a current bound confirmation is required', async () => {
  reset(); await review({ deferSaveWarnings: true });
  const entry = state.entries[0];
  const at = new Date(Date.now() - 3600000);
  entry.sourceReviewApproval.at = at;
  for (const evidence of entry.issueResolutions) evidence.at = at;
  calls = []; scenario = 'reduced-pending';
  const response = await queueRequest({ ids: [rowId], directSave: true });
  assert.equal((await response.json()).queued, 1);
  await callbacks.shift()();
  assert.equal(entry.status, 'MATCHED');
  assert.equal(entry.saveQueue.status, 'CONFIRMATION_REQUIRED');
  assert.equal(calls.filter(call => call.method === 'POST').length, 0);
  const challenge = entry.saveQueue.result;
  await queueRequest({ ids: [rowId], warningConfirmationToken: challenge.warningConfirmationToken,
    overQuantityOverride: true, resolutionRemark: 'Rechecked source and current ERP quantity' });
  await callbacks.shift()();
  assert.equal(entry.status, 'SAVED');
  assert.equal(entry.saveQueue.status, 'SAVED');
  assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});
test('durable route rejects non-live mode before DB, enforces session and validates per-row confirmation input', async () => {
  reset(); process.env.PDF_ERP_WRITE_MODE = 'trial';
  assert.equal((await queueRequest({ ids: [rowId] })).status, 400); assert.equal(state.production_save_queue, undefined);
  process.env.PDF_ERP_WRITE_MODE = 'live';
  assert.equal((await queueRequest({ ids: ['invalid'] })).status, 400);
  assert.equal((await queueRequest({ ids: [rowId, rowId] })).status, 400);
  const otherId = String(new ObjectId());
  assert.equal((await queueRequest({ ids: [rowId, otherId], overQuantityOverride: true })).status, 400);
  scenario = 'unauthorized'; assert.equal((await snapshot()).status, 401);
});
after(() => {
  if (originalMode === undefined) delete process.env.PDF_ERP_WRITE_MODE; else process.env.PDF_ERP_WRITE_MODE = originalMode;
  if (process.env.SAVE_SPEED_WRITE_REPORT === '1') writeFileSync(new URL(`../reports/save-speed-${slowMock ? 'slow-' : ''}mock-2026-10-03.json`, import.meta.url), JSON.stringify({ environment: 'In-memory Mongo and injected ERP only. No env file loaded, no network.', liveTiming: 'unverified', browserEndToEnd: 'unverified', stageNote: 'Parallel validation and duplicate detail durations overlap. Queue wait excluded from ERP attempt total.', profiles }, null, 2) + '\n');
});

test('actual save worker stores saver UUID and ERP display name separately in row, audit and queue snapshot', async () => {
  reset(); actor = 'f78e5aa3-82fe-4d99-8cf7-98ba56c96e23'; await review();
  await queueRequest({ ids: [rowId] }); await callbacks.shift()();
  const entry = state.entries[0]; const attempt = state.production_save_attempts[0];
  assert.equal(entry.savedBy, actor); assert.equal(entry.savedByDisplayName, 'ERP Mock Reviewer');
  assert.equal(attempt.actor, actor); assert.equal(attempt.actorDisplayName, 'ERP Mock Reviewer');
  const persisted = (await (await snapshot()).json()).entries[0];
  assert.equal(persisted.savedByDisplayName, 'ERP Mock Reviewer'); assert.equal(persisted.savedBy, actor);
});

test('missing Job No permits only fresh reviewer-confirmed by-name selection and verified mock readback', async () => {
 reset(); state.entries[0].jobNumber = null; state.entries[0].originalSource = { jobNumber: null, jobName: 'Example Book' };
 await review({ jobNumber: null, jobNumberMatchConfirmed: false });
 assert.equal(state.entries[0].jobNumber, null);
 assert.ok(state.entries[0].issueResolutions.some(value => value.action === 'confirm_by_name'));
 await queueRequest({ ids: [rowId] }); await callbacks.shift()();
 assert.equal(state.entries[0].status, 'SAVED');
 assert.equal(calls.filter(value => value.method === 'POST').length, 1);
});

test('selection edit and expired resolution prevent ERP POST through actual save API', async () => {
 for (const change of ['quantity', 'machine', 'operation', 'jc', 'expiry']) {
  reset(); await review(); calls = [];
  const source = state.entries[0];
  if (change === 'quantity') source.quantity = 99;
  if (change === 'machine') source.actualMachineId = 99;
  if (change === 'operation') source.selectedOperationId = 99;
  if (change === 'jc') source.jobCardNumber = 99;
  if (change === 'expiry') source.issueResolutions.forEach(value => { value.at = new Date(Date.now() - 300001); });
  await queueRequest({ ids: [rowId] }); await callbacks.shift()();
  assert.notEqual(source.status, 'SAVED');
  assert.equal(calls.filter(value => value.method === 'POST').length, 0);
 }
});
