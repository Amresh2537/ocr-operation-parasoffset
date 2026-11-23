import { rowIssues } from '../src/lib/review-issues.mjs';
import { approveMockEvidence, mockResolutionInputs } from './helpers/review-resolution-fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId, MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { after } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { writeFileSync } from 'node:fs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
const id='507f1f77bcf86cd799439011';
const base={jobNumberMatchReview:{sourceJobNumber:269,jobCardNumber:269,jobCardKey:'269:2026-27:',confirmedBy:'mock-reviewer',confirmedAt:'2026-10-03'},_id:new ObjectId(id),status:'MATCHED',reviewed:true,jobNumber:269,jobName:'Example Book',jobCardNumber:269,selectedOperationId:8268,actualMachineId:7,workDate:'2026-09-28',quantity:100,unit:'sheets',processType:'PRINTING',sourceMachineName:'CD-6LX',fileName:'printing (1).pdf',page:1,sourceRow:'Page 1 Day Row 1'};
// Model the original upload date so this historical fixture does not acquire
// unrelated date warnings as the calendar advances.
base.createdAt = new Date('2026-10-03T12:00:00Z');
let state, scenario, calls, timeline, actor, masterBarrier;
let reviewCallbacks = [];
let mongoClient, mongoAttempts;
const integrationRunId=randomUUID();
if (process.env.PHASE10_MONGO_TEST === '1') {
 process.loadEnvFile('.env.local');
 if (!process.env.MONGODB_URI)throw new Error('MONGODB_URI is required for trial Mongo verification');
 mongoClient=new MongoClient(process.env.MONGODB_URI,{serverSelectionTimeoutMS:5000});
 await mongoClient.connect();
 // Only the explicitly separate trial verification DB receives audit records.
 const name='paras_pdf_trial_phase10';
 mongoAttempts=mongoClient.db(name).collection('production_save_attempts');
 after(async()=>mongoClient.close());
}

const matches=(row,q)=>Object.entries(q).every(([key,value])=>{
 if(value && typeof value==='object' && !(value instanceof ObjectId) && !(value instanceof Date))return Object.entries(value).every(([op,v])=>op==='$lte'?row[key]<=v:op==='$exists'?(row[key]!==undefined)===v:op==='$ne'?String(row[key])!==String(v):op==='$in'?v.map(String).includes(String(row[key])):op==='$nin'?!v.map(String).includes(String(row[key])):true);
 return String(row[key])===String(value);
});
const db={collection:name=>({
 deleteOne:async q=>{const before=state[name].length;state[name]=state[name].filter(row=>!matches(row,q));return {deletedCount:before-state[name].length};},
 updateMany:async(q,update)=>{const selected=state[name].filter(row=>matches(row,q));for(const row of selected)Object.assign(row,update.$set);return {modifiedCount:selected.length};},
 findOne:async q=>{const row=state[name].find(row=>matches(row,q));return row?{...row}:null;},
 find:q=>({limit() { return this; }, toArray:async()=>state[name].filter(row=>matches(row,q))}),
 insertOne:async row=>{timeline.push(`${name}:insert`);const _id=row._id||new ObjectId();if(state[name].some(r=>String(r._id)===String(_id)))throw Object.assign(Error('duplicate'),{code:11000});state[name].push({...row,_id});if(name==='production_save_attempts' && mongoAttempts)await mongoAttempts.insertOne({...row,_id,integrationRunId});return {insertedId:_id};},
 updateOne:async(q,update,options={})=>{timeline.push(`${name}:update`);let row=state[name].find(row=>matches(row,q));let inserted=false;if(!row && options.upsert){row={_id:q._id,...update.$setOnInsert};state[name].push(row);inserted=true;}if(!row)return {modifiedCount:0,matchedCount:0};if(name==='production_save_attempts' && mongoAttempts)await mongoAttempts.updateOne(q,update);Object.assign(row,update.$set||{});for(const key of Object.keys(update.$unset||{}))delete row[key];for(const [key,value] of Object.entries(update.$push||{}))(row[key]||=[]).push(value);return {modifiedCount:1,matchedCount:inserted?0:1,upsertedCount:inserted?1:0};},
})};
const services={
 after: callback => reviewCallbacks.push(callback),
 database:async()=>db,trialDatabase:async()=>db,requireErpSession:async()=>({user:{userId:actor}}),getWorkspaceSkills:async()=>({}),invalidatePdfErpMasterCache:()=>{},erpError:r=>new Error(`ERP ${r.code}`),errorResponse:e=>Response.json({error:e.message},{status:400}),
 pdfErpMasterRequest:async path=>{
 calls.push({method:'GET',path});
 if(scenario==='parallel-masters')await masterBarrier;
 if(scenario==='slow')await delay(path.startsWith('/api/job-cards')?3500:4500);
 if(path.startsWith('/api/job-cards'))return {code:200,body:[{id:scenario==='alyna-highqty'?779:269,jobCardNumber:scenario==='alyna-highqty'?779:269,date:'2026-06-01',status:'Open',jobNames:[{name:scenario==='alyna-highqty'?'Alyna - Ankit toy - Ludo box':'Example Book'}]}]};
 if(path.includes('/operations?'))return {code:200,body:[{operationKey:scenario==='alyna-highqty'?13732:8268,operationName:['bobst','alyna-highqty'].includes(scenario)?'DIE CUTTING':scenario==='auto-lamination'?'LAMINATION':'PRINTING',machineId:['bobst','alyna-highqty'].includes(scenario)?11:scenario==='auto-lamination'?12:7,machineName:['bobst','alyna-highqty'].includes(scenario)?'BOBST DIE CUTTING':scenario==='auto-lamination'?'AUTO LAMINATION':'CD-6LX',pendingQty:scenario==='new-warning'?null:scenario==='alyna-highqty'?120:scenario==='high-qty'?50:1000,unit:'sheets',jobName:scenario==='alyna-highqty'?'Alyna - Ankit toy - Ludo box':'Example Book',status:'Pending'}]};
 return {code:200,body:['bobst','alyna-highqty'].includes(scenario)?[{id:11,name:'BOBST DIE CUTTING'}]:scenario==='auto-lamination'?[{id:12,name:'AUTO LAMINATION'},{id:13,name:'MANUAL LAMINATION'}]:[{id:7,name:'CD-6LX'}]};
 },
 erpRequest:async(method,path,payload)=>{
 if(method==='GET' && path.startsWith('/api/job-cards')) { const result=await services.pdfErpMasterRequest(path); if(scenario==='closed-card') result.body[0].status='Closed'; return result; }
 if(method==='GET' && path.includes('/operations?')) {
  const result = await services.pdfErpMasterRequest(path);
  return scenario==='stale-pending'?{...result,body:result.body.map(op=>({...op,pendingQty:50}))}:result;
 }
 calls.push({method,path,payload});timeline.push(`ERP:${method}`);
 if(scenario==='changed-review' && method==='GET')state.entries[0].updatedAt=new Date('2026-10-02T12:00:00Z');
 if(['slow','slow-warm'].includes(scenario))await delay(method==='POST'?6500:state.entries[0].attemptId?3500:2000);
 if(method==='POST'){
 assert.equal(state.production_save_attempts.at(-1).writeAttempted,true,'Mongo intent must precede ERP write');
 assert.equal(state.entries[0].status,'SENDING');
 assert.equal(payload.operationId,8268);assert.equal(payload.completedQty,100);assert.equal(payload.actualMachineId,['bobst','alyna-highqty'].includes(scenario)?11:scenario==='auto-lamination'?12:7);
 assert.match(payload.remarks,new RegExp(state.entries[0].attemptId));
 if(scenario==='timeout')throw Error('ERP timeout');
 if(scenario==='reject')return {code:422,body:{message:'quantity rejected'},excerpt:'quantity rejected'};
 if(scenario==='server-error')return {code:503,body:null,excerpt:'unavailable'};
 if(scenario!=='no-readback')state.completions.push({...payload,id:901});
 if(scenario==='wrong-shift')state.completions[0].remarks=String(state.completions[0].remarks).replace('Shift: Day','Shift: Night');
 if(scenario==='wrong-date')state.completions[0].workDate='2026-09-01';
 if(scenario==='wrong-qty')state.completions[0].completedQty=101;
 if(scenario==='wrong-operation')state.completions[0].operationId=999;
 if(scenario==='wrong-jc')state.completions[0].jobCardNumber=999;
 if(scenario==='wrong-machine')state.completions[0].actualMachineId=99;
 if(scenario==='ambiguous-readback')state.completions.push({...payload,id:902});
 return {code:201,body:{id:901},excerpt:'{"id":901}'};
 }
 if(scenario==='readback-error' && state.entries[0].attemptId)throw Error('readback failed');
 return {code:200,body:{operationKey:Number(path.split('/').at(-1)),operationName:['bobst','alyna-highqty'].includes(scenario)?'DIE CUTTING':scenario==='auto-lamination'?'LAMINATION':'PRINTING',machineId:['bobst','alyna-highqty'].includes(scenario)?11:scenario==='auto-lamination'?12:7,machineName:['bobst','alyna-highqty'].includes(scenario)?'BOBST DIE CUTTING':scenario==='auto-lamination'?'AUTO LAMINATION':'CD-6LX',unit:'sheets',status:'Pending',jobName:scenario==='alyna-highqty'?'Alyna - Ankit toy - Ludo box':'Example Book',pendingQty:['stale-pending','pending-dropped','high-qty'].includes(scenario)?50:scenario==='new-warning'?null:scenario==='alyna-highqty'?120:1000,completions:state.completions}};
 },
};
const overrides=new Set(['src/lib/mongodb.js','src/lib/erp.js','src/lib/workspace-skills.js','src/lib/pdf-erp-cache.js','src/lib/http.js','next/server']);
const {saveApprovedEntry}=await applicationModule('src/lib/pdf-save.js',services,overrides);
const {POST:verifyEntry}=await applicationModule('src/app/api/entries/[id]/verify/route.js',services,overrides);
const {POST:bulkSave}=await applicationModule('src/app/api/entries/bulk-save/route.js',services,overrides);
function reset(mode='live',kind='success'){
 // "live" exercises the production branch against injected mock ERP only.
 reviewCallbacks = [];
 process.env.PDF_ERP_WRITE_MODE=mode;actor='mock-reviewer';scenario=kind;calls=[];timeline=[];
 state={entries:[{...structuredClone(base),_id:new ObjectId(id)}],production_save_attempts:[],production_save_locks:[],trial_completions:[],completions:[],learned_rules:[]};
 state.entries[0].jobCardKey = '269:2026-27:';
 approveMockEvidence(state.entries[0]);
}
for(const [kind,status] of [['success','SAVED'],['reject','ERP_REJECTED'],['timeout','VERIFICATION_REQUIRED'],['server-error','VERIFICATION_REQUIRED'],['no-readback','VERIFICATION_REQUIRED'],['readback-error','VERIFICATION_REQUIRED']]){
 test(`real save path: ${kind} persists attempt and ends ${status}`,async()=>{
 reset('live',kind);const result=await saveApprovedEntry(id);
 assert.equal(result.status,status);assert.equal(state.entries[0].status,status);
 const record=state.production_save_attempts[0];assert.equal(record.outcome,status);if(status==='VERIFICATION_REQUIRED')assert.equal(record.reasonCode,'needs_verification');assert.equal(record.writeAttempted,true);assert.ok(record.finishedAt);assert.equal(record.payload.completedQty,100);
 assert.ok(timeline.indexOf('production_save_attempts:insert')<timeline.indexOf('ERP:POST'));
 if(status==='SAVED'){assert.equal(result.completionId,901);assert.equal(record.completionId,901);assert.equal(calls.filter(c=>c.method==='GET'&&c.path==='/api/schedule/operations/8268').length,2);}
 else assert.equal(result.reasonCode,status==='ERP_REJECTED'?'qty_over_pending':'needs_verification');
 });
}
test('verified ERP duplicate is already saved, ledger persists, and no new write is attempted',async()=>{
 reset();state.completions.push({id:77,workDate:base.workDate,completedQty:100,actualMachineId:7,remarks:'Shift: Day'});
 assert.equal((await saveApprovedEntry(id)).status,'ALREADY_SAVED');
 assert.equal(state.entries[0].existingCompletion.completionId,77);
 assert.equal(calls.some(c=>c.method==='POST'),false);assert.equal(state.production_save_attempts.length,1);assert.equal(state.production_save_attempts[0].outcome,'ALREADY_SAVED');assert.equal(state.production_save_attempts[0].writeAttempted,false);
});
for (const mode of ['trial', 'dry-run', '', 'bad']) {
 test(`non-live ${mode || 'unset'} blocks single/bulk save without any I/O`, async () => {
  reset(mode);
  await assert.rejects(saveApprovedEntry(id), error => error.reasonCode === 'live_mode_off');
  const response = await bulkSave(new Request('http://mock/api', { method: 'POST', body: JSON.stringify({ ids: [id] }) }));
  assert.equal(response.status, 400); assert.match((await response.json()).error, /Live mode off/);
  assert.deepEqual(calls, []); assert.deepEqual(timeline, []); assert.equal(state.trial_completions.length, 0);
 });
}
test('legacy MATCHED JC 269 without source identity stays blocked before ERP lookup',async()=>{
 reset('live');Object.assign(state.entries[0],{jobNumber:null,jobName:null});
 await assert.rejects(saveApprovedEntry(id),e=>e.reasonCode==='missing_job_name');
 assert.deepEqual(calls,[]);assert.equal(state.production_save_attempts[0].reasonCode,'missing_job_name');
});
test('uncertain write cannot be resent, even if row status is reset externally',async()=>{
 reset('live','timeout');await saveApprovedEntry(id);state.entries[0].status='MATCHED';
 await assert.rejects(saveApprovedEntry(id),e=>e.reasonCode==='needs_verification');assert.equal(calls.filter(c=>c.method==='POST').length,1);
});

test('optimized slow mock measures parallel validation and unchanged duplicate/write/readback safeguards', { skip: process.env.PHASE10_SLOW_MOCK !== '1' }, async()=>{
 reset('live','slow');const result=await saveApprovedEntry(id);assert.equal(result.status,'SAVED');
 assert.ok(result.timings.totalMs>=14000 && result.timings.totalMs<16000);
 const stages=Object.fromEntries(result.timings.stages.map(stage=>[stage.step,stage.ms]));
 assert.ok(stages['erp-master-validation']>=4500 && stages['erp-master-validation']<6000);assert.ok(stages['duplicate-check']<1000);assert.ok(stages['erp-write']>=6500);assert.ok(stages['erp-readback']>=3500);
 writeFileSync(new URL('../docs/client-feedback/save-profile-cold.json',import.meta.url),JSON.stringify({ environment:'in-process mock ERP and mock Mongo collections; same injected delays as baseline', baselineMs:16505, earliestBaselineMs:20009, live:'unverified', ui:'unverified', ...result.timings },null,2)+'\n');
 console.log('STEP2_OPTIMIZED_SLOW_MOCK',JSON.stringify(result.timings));
});

test('MongoDB durable readback proves every scenario attempt was recorded', {skip:process.env.PHASE10_MONGO_TEST !== '1'}, async()=>{
 const records=await mongoAttempts.find({integrationRunId}).toArray();
 assert.ok(records.length>=12);
 for(const outcome of ['SAVED','ERP_REJECTED','VERIFICATION_REQUIRED','BLOCKED','SKIPPED'])assert.ok(records.some(r=>r.outcome===outcome),`missing durable ${outcome}`);
 assert.ok(records.every(r=>r.createdAt && r.finishedAt));
 for(const record of records.filter(r=>r.writeAttempted))assert.ok(record.payload && record.attemptId);
 writeFileSync(new URL('../docs/phase10/mongo-verification.json',import.meta.url),JSON.stringify({database:mongoAttempts.namespace.split('.')[0],integrationRunId,records:records.map(({_id,sourceEntryId,outcome,writeAttempted,reasonCode,completionId})=>({id:String(_id),sourceEntryId,outcome,writeAttempted,reasonCode,completionId}))},null,2)+'\n');
 console.log('PHASE10_MONGO_DURABLE_RECORDS',records.length);
});

for (const [name, changes, blocked] of [['same date', {}, true], ['different shift', { shift: 'Night' }, false], ['different date', { workDate: '2026-09-01' }, false], ['different machine', { actualMachineId: 99 }, true], ['different quantity', { quantity: 101 }, false]]) {
 test(`Mongo duplicate rule: ${name}`, async () => {
  reset(); state.entries.push({ ...base, _id: new ObjectId(), status: 'SAVED', completionId: 77, savedBy: 'earlier-reviewer', ...changes });
  if (blocked) {
   const existing = await saveApprovedEntry(id); assert.equal(existing.status,'ALREADY_SAVED'); assert.equal(existing.completionId,77); assert.match(existing.message,/earlier-reviewer/);
   assert.equal(calls.some(call => call.method === 'POST'), false);
  } else { assert.equal((await saveApprovedEntry(id)).status, 'SAVED'); }
 });
}


test('new save-time warning requires fresh confirmation before intent/ERP write; changed snapshot invalidates token', async () => {
 reset('live', 'high-qty');
 let first;
 await assert.rejects(saveApprovedEntry(id), error => { first=error; return error.requiresConfirmation && error.status===409; });
 assert.equal(calls.some(call=>call.method==='POST'), false); assert.equal(state.entries[0].status,'MATCHED'); assert.equal(state.production_save_attempts[0].writeAttempted,false);
 state.entries[0].remarks='Changed remarks after confirmation prompt';
 let second;
 await assert.rejects(saveApprovedEntry(id,{resolutionRemark:'Mock source checked against current ERP pending',warningConfirmationToken:first.warningConfirmationToken,overQuantityOverride:true}),error=>{second=error;return error.requiresConfirmation;});
 assert.notEqual(first.warningConfirmationToken,second.warningConfirmationToken);
 assert.equal((await saveApprovedEntry(id,{resolutionRemark:'Mock source checked against current ERP pending',warningConfirmationToken:second.warningConfirmationToken,overQuantityOverride:true})).status,'SAVED');
 assert.ok(state.entries[0].acceptedSaveWarnings.some(warning=>warning.includes('pending 50'))); assert.equal(state.entries[0].saveWarningConfirmedBy,'mock-reviewer');
 assert.equal(calls.filter(call=>call.method==='POST').length,1);
});
test('previously accepted unavailable pending cannot override fresh unverified pending', async () => {
 reset('live','new-warning'); state.entries[0].acceptedWarnings=['ERP pending quantity is unavailable. Verify the quantity before continuing.'];
 approveMockEvidence(state.entries[0], { warnings: state.entries[0].acceptedWarnings });
 await assert.rejects(saveApprovedEntry(id), error => error.reasonCode === 'pending_unverified');
 assert.equal(calls.some(call => call.method === 'POST'), false);
});
test('qty above current ERP pending requires fresh confirmation before any ERP write', async () => {
 reset('live','high-qty');
 await assert.rejects(saveApprovedEntry(id), error => error.reasonCode === 'save_warning_confirmation_required');
 assert.equal(calls.some(call => call.method === 'POST'), false);
});
test('bulk save returns actionable confirmation details instead of writing a warned row', async () => {
 reset('live','high-qty');const body=await (await bulkSave(new Request('http://mock/bulk',{method:'POST',body:JSON.stringify({ids:[id]})}))).json();
 assert.equal(body.saved,0);assert.equal(body.results[0].status,'CONFIRMATION_REQUIRED');assert.ok(body.results[0].warningConfirmationToken);assert.equal(calls.some(call=>call.method==='POST'),false);
});

test('save history is set only after successful ERP readback; uncertain writes have no savedAt', async () => {
 reset();await saveApprovedEntry(id);assert.ok(state.entries[0].savedAt instanceof Date);assert.equal(state.entries[0].savedBy,'mock-reviewer');
 reset('live','no-readback');await saveApprovedEntry(id);assert.equal(state.entries[0].savedAt,undefined);
});


test('Verify ERP resolves uncertainty without resending, preserving saver and recording verifier/history', async () => {
 reset('live','no-readback');await saveApprovedEntry(id);const entry=state.entries[0];state.completions.push({...entry.payload,id:901});actor='verifying-reviewer';
 const response=await verifyEntry(new Request('http://mock/verify',{method:'POST'}),{params:Promise.resolve({id})});assert.equal(response.status,200);
 assert.equal(entry.status,'SAVED');assert.ok(entry.savedAt instanceof Date);assert.equal(entry.savedBy,'mock-reviewer');assert.equal(entry.verifiedBy,'verifying-reviewer');assert.equal(calls.filter(call=>call.method==='POST').length,1);
});


test('JC, operations and machines start in parallel; duplicate GET overlaps validation while write still waits', async () => {
 reset('live','parallel-masters');let release;masterBarrier=new Promise(resolve=>{release=resolve;});
 const save=saveApprovedEntry(id);
 try {
  await delay(20);assert.equal(calls.filter(call=>call.path.startsWith('/api/job-cards')||call.path.includes('/operations?')||call.path==='/api/schedule/machines').length,3);
  assert.equal(calls.filter(call=>call.path==='/api/schedule/operations/8268').length,1);assert.equal(calls.some(call=>call.method==='POST'),false);
 } finally {release();}
 assert.equal((await save).status,'SAVED');
 assert.ok(timeline.indexOf('ERP:GET')<timeline.indexOf('ERP:POST'));
 assert.ok(timeline.lastIndexOf('ERP:GET')>timeline.indexOf('ERP:POST'));
});
for(const kind of ['wrong-date','wrong-qty','wrong-machine','wrong-operation','wrong-jc','ambiguous-readback']){
 test(`readback safeguard survives optimization: ${kind}`,async()=>{
  reset('live',kind);const result=await saveApprovedEntry(id);assert.equal(result.status,'VERIFICATION_REQUIRED');assert.equal(state.entries[0].savedAt,undefined);
 });
}


test('review edited during validation/duplicate check cannot claim a stale payload or write ERP', async () => {
 reset('live','changed-review');state.entries[0].updatedAt=new Date('2026-10-02T10:00:00Z');
 await assert.rejects(saveApprovedEntry(id),error=>error.reasonCode==='concurrent_save');assert.equal(calls.some(call=>call.method==='POST'),false);assert.equal(state.production_save_attempts[0].writeAttempted,false);
});

for (const scenarioName of ['normal', 'high-qty']) {
 test(`scoped operation/machine suggestions preserve validation and hard stops: ${scenarioName}`, async () => {
  reset('live', scenarioName);
  const entry = state.entries[0];
  entry.sourceParty = 'Example'; entry.sourceGroup = 'printing'; entry.processType = 'Special press';
  state.learned_rules.push({ _id: 'scoped-op', type: 'operation_alias', group: 'printing', party: 'example', pdf_text: 'Special press', erp_target: 'PRINTING', active: true, status: 'suggested' });
  approveMockEvidence(entry);
  if (scenarioName === 'normal') assert.equal((await saveApprovedEntry(id)).status, 'SAVED');
  else {
   await assert.rejects(saveApprovedEntry(id), error => error.reasonCode === 'save_warning_confirmation_required');
   assert.equal(calls.some(call => call.method === 'POST'), false);
  }
 });
}

test('learned job-card suggestion cannot save a row without PDF Job No', async () => {
 reset(); state.entries[0].jobNumber = null;
 state.entries[0].learnedRuleSuggestions = { jobCardNumber: 269 };
 await assert.rejects(saveApprovedEntry(id), error => error.reasonCode === 'missing_job_no');
 assert.equal(calls.some(call => call.method === 'POST'), false);
});

test('custom ambiguous operation without a scoped rule never reaches ERP write', async () => {
 reset(); state.entries[0].processType = 'Special press';
 await assert.rejects(saveApprovedEntry(id), /operation/);
 assert.equal(calls.some(call => call.method === 'POST'), false);
});

const { POST: reopenTrial } = await applicationModule('src/app/api/entries/[id]/re-review-live/route.js', services, overrides);
const { POST: reviewForLive } = await applicationModule('src/app/api/entries/[id]/review/route.js', { ...services, matchingSkills: async (_entry, skills) => skills, confirmReviewerCorrections: async () => {} }, new Set([...overrides, 'src/lib/learned-rules-store.js']));
const reopen = () => reopenTrial(new Request('http://mock/reopen', { method: 'POST' }), { params: Promise.resolve({ id }) });

for (const [page, sourceRow, quantity] of [[3, 'Page 3 Row 1', 1615], [8, 'Page 8 Day Row 2', 3960], [8, 'Page 8 Night Row 5', 1530]]) {
 test(`post press trial row ${sourceRow} qty ${quantity} unlock preserves trial history and requires fresh approval`, async () => {
  reset(); Object.assign(state.entries[0], { fileName: 'post press (2).pdf', page, sourceRow, quantity, status: 'TRIAL_SAVED', trialCompletionId: 'historical-trial', saveMode: 'trial', savedAt: new Date(), savedBy: 'trial-reviewer', submissionKey: 'old-key', acceptedWarnings: ['old caution'], autoReadiness: { state: 'READY' } });
  const before = structuredClone(state.entries[0]); state.trial_completions.push({ id: 'historical-trial', quantity });
  assert.equal((await reopen()).status, 200);
  const entry = state.entries[0]; assert.equal(entry.status, 'PENDING_REVIEW'); assert.equal(entry.reviewed, false); assert.equal(entry.trialCompletionId, before.trialCompletionId);
  assert.equal(entry.trialSaveHistory[0].quantity, quantity); assert.equal(entry.trialSaveHistory[0].savedBy, 'trial-reviewer'); assert.equal(entry.trialSaveHistory[0].submissionKey, 'old-key');
  assert.equal(entry.submissionKey, undefined); assert.equal(entry.savedAt, undefined); assert.equal(entry.acceptedWarnings, undefined); assert.equal(entry.autoReadiness, undefined);
  const body = await (await bulkSave(new Request('http://mock/bulk', { method: 'POST', body: JSON.stringify({ ids: [id] }) }))).json();
  assert.equal(body.saved, 0); assert.equal(body.results[0].reasonCode, 'not_approved');
  assert.equal((await reopen()).status, 400); assert.equal(entry.trialSaveHistory.length, 1);
  assert.equal(state.trial_completions.length, 1); assert.equal(calls.some(call => call.method === 'POST'), false);
 });
}

test('trial reopen cannot unlock any live attempted/saved row', async () => {
 for (const changes of [{ status: 'SAVED', completionId: 77 }, { status: 'TRIAL_SAVED', attemptId: 'uncertain' }, { status: 'TRIAL_SAVED', completionId: 77 }]) {
  reset(); Object.assign(state.entries[0], changes); assert.equal((await reopen()).status, 400); assert.equal(state.entries[0].reviewed, true); assert.deepEqual(calls, []);
 }
});

test('reopened trial row gets real reviewer approval and bulk live mock save with history intact', async () => {
 reset(); Object.assign(state.entries[0], { status: 'TRIAL_SAVED', trialCompletionId: 't1', saveMode: 'trial', savedAt: new Date(), savedBy: 'old-reviewer' });
 assert.equal((await reopen()).status, 200);
 const payload = { ...Object.fromEntries(['clientName', 'jobNameSearch', 'reference', 'shift', 'colour', 'printSpec', 'side', 'operator'].map(key => [key, null])), jobNumber: 269, jobCardNumber: 269, jobName: base.jobName, sourceMachineName: base.sourceMachineName, processType: base.processType, workDate: base.workDate, quantity: 100, unit: 'sheets', selectedOperationId: 8268, actualMachineId: 7, remarks: 'Source checked for live', reviewNote: 'Source checked again', warningAccepted: true, jobNumberMatchConfirmed: true };
 payload.resolutions = mockResolutionInputs(rowIssues({ ...state.entries[0], ...payload }));
 const approval = await reviewForLive(new Request('http://mock/review', { method: 'POST', body: JSON.stringify(payload) }), { params: Promise.resolve({ id }) });
 assert.equal(approval.status, 200, JSON.stringify(await approval.json())); assert.equal(state.entries[0].reviewed, true);
 const body = await (await bulkSave(new Request('http://mock/bulk', { method: 'POST', body: JSON.stringify({ ids: [id] }) }))).json();
 assert.equal(body.saved, 1); assert.equal(body.mode, 'live'); assert.equal(state.entries[0].saveMode, 'live'); assert.equal(state.entries[0].completionId, 901);
 assert.equal(state.entries[0].trialCompletionId, 't1'); assert.equal(state.entries[0].trialSaveHistory[0].savedBy, 'old-reviewer'); assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});

test('historical trial entries/completions do not block matching live duplicate key', async () => {
 reset(); const { productionDuplicateKey } = await import('../src/lib/production-duplicate.mjs');
 const submissionKey = productionDuplicateKey(base);
 state.entries.push({ ...base, _id: new ObjectId(), status: 'TRIAL_SAVED', saveMode: 'trial', trialCompletionId: 't1', submissionKey });
 state.trial_completions.push({ submissionKey, quantity: 100 });
 assert.equal((await saveApprovedEntry(id)).status, 'SAVED'); assert.equal(state.trial_completions.length, 1);
});

// Keep both canonical validation and scoped learning real; only I/O is mocked.
const { POST: bobstReview } = await applicationModule('src/app/api/entries/[id]/review/route.js', services, overrides);
const { assessCanonicalEntry: mockAssessment } = await applicationModule('src/lib/erp-entry.js', services, overrides);
const bobstApproval = async (warningAccepted, overrides = {}) => {
 const input = {
 ...Object.fromEntries(['clientName', 'jobNameSearch', 'reference', 'shift', 'colour', 'printSpec', 'side', 'operator'].map(key => [key, null])),
 jobNumber: 269, jobCardNumber: 269, jobName: base.jobName, sourceMachineName: 'Bobst', processType: 'DIE CUTTING', workDate: base.workDate, quantity: 100, unit: 'sheets', selectedOperationId: 8268, actualMachineId: 11, remarks: 'Bobst source checked', reviewNote: 'PDF header checked for Bobst #11', warningAccepted, jobNumberMatchConfirmed: true, ...overrides,
 };
 input.jobCardKey = `${input.jobCardNumber}:2026-27:`;
 try {
  const assessment = await mockAssessment({ ...state.entries[0], ...input, sourceOperationMissing: false, operationConfirmedByReviewer: true, shiftConfirmedByReviewer: true }, { manualMachineCorrection: true, freshOperations: true, confirmJobNumberMatch: input.jobNumberMatchConfirmed, conflictResolutionNote: input.conflictResolutionNote });
  const problems = [...new Map([...rowIssues(state.entries[0]), ...rowIssues(assessment.canonical, { card: assessment.selectedCard, warnings: assessment.warnings })].map(problem => [problem.code, problem])).values()];
  input.resolutions = mockResolutionInputs(problems);
 } catch { /* Negative tests still exercise the real route's canonical safeguards. */ }
 const response = await bobstReview(new Request('http://mock/review', { method: 'POST', body: JSON.stringify(input) }), { params: Promise.resolve({ id }) });
 while (reviewCallbacks.length) await reviewCallbacks.shift()();
 return response;
};
function bobstRow(party = 'Example') {
 reset('live', 'bobst'); Object.assign(state.entries[0], { status: 'PENDING_REVIEW', reviewed: false, fileName: 'post press (2).pdf', sourceGroup: 'post-press', sourceParty: party, sourceMachineName: 'Bobst', processType: 'DIE CUTTING', actualMachineId: 11 });
}

test('Bobst manual dropdown #11 requires reviewer caution acceptance, persists override and scoped suggested alias, then saves with mock readback', async () => {
 bobstRow();
 const first = await bobstApproval(false); assert.equal(first.status, 409); const caution = await first.json();
 assert.ok(caution.warnings.some(warning => /Bobst/.test(warning) && /#11/.test(warning)));
 assert.equal(state.entries[0].machineSelectionReview, undefined); assert.equal(state.learned_rules.length, 0);
 const approval = await bobstApproval(true); assert.equal(approval.status, 200, JSON.stringify(await approval.json()));
 const confirmation = state.entries[0].machineSelectionReview;
 assert.equal(confirmation.actualMachineId, 11); assert.equal(confirmation.sourceMachineName, 'Bobst'); assert.equal(confirmation.reviewedBy, 'mock-reviewer'); assert.ok(confirmation.at);
 const alias = state.learned_rules.find(rule => rule.type === 'machine_alias');
 assert.ok(alias); assert.equal(alias.pdf_text, 'Bobst'); assert.equal(alias.erp_target, '11'); assert.equal(alias.group, 'post-press'); assert.equal(alias.party, 'example'); assert.equal(alias.confirmationCount, 1); assert.equal(alias.status, 'suggested');
 // Even unavailable/disabled learning must not invalidate this row's approved manual mapping.
 state.learned_rules = [];
 assert.equal((await saveApprovedEntry(id)).status, 'SAVED'); assert.equal(calls.filter(call => call.method === 'POST').length, 1);
});

test('Bobst manual approval works without party scope; absent scope does not create a global alias', async () => {
 bobstRow(''); const approval = await bobstApproval(true); assert.equal(approval.status, 200, JSON.stringify(await approval.json()));
 assert.equal(state.learned_rules.length, 0); assert.equal((await saveApprovedEntry(id)).status, 'SAVED');
});

test('Bobst legacy unconfirmed selection remains blocked; stale/manual booleans do not bypass save-time validation', async () => {
 bobstRow(); Object.assign(state.entries[0], { status: 'MATCHED', reviewed: true, manualMachineCorrection: true });
 await assert.rejects(saveApprovedEntry(id), /no verified alias or confident unique match/);
 assert.equal(calls.some(call => call.method === 'POST'), false);
});

test('Bobst manual override invalidates after source machine name changes', async () => {
 bobstRow(); assert.equal((await bobstApproval(true)).status, 200); state.learned_rules = [];
 state.entries[0].sourceMachineName = 'Other press';
 await assert.rejects(saveApprovedEntry(id), /does not match/); assert.equal(calls.some(call => call.method === 'POST'), false);
});

test('Bobst manual selection still requires fresh over-quantity confirmation and missing PDF Job No', async () => {
 bobstRow(); assert.equal((await bobstApproval(true)).status, 200);
 state.entries[0].quantity = 2000;
 await assert.rejects(saveApprovedEntry(id), error => error.reasonCode === 'save_warning_confirmation_required');
 state.entries[0].quantity = 100; state.entries[0].jobNumber = null;
 await assert.rejects(saveApprovedEntry(id), error => error.reasonCode === 'missing_job_no');
 assert.equal(calls.some(call => call.method === 'POST'), false);
});

const { POST: singleSaveApi } = await applicationModule('src/app/api/entries/[id]/save/route.js', services, overrides);
for (const accepted of [false, true]) {
 test(`Alyna JC779 qty1530 pending120 save API requires fresh explicit override even with accepted caution=${accepted} and manual machine override`, async () => {
  reset('live', 'alyna-highqty');
  const entry = state.entries[0];
  Object.assign(entry, { fileName: 'post press (2).pdf', page: 8, sourceRow: 'Page 8 Night Row 5', jobCardKey: '779:2026-27:', jobNumberMatchReview: {sourceJobNumber:779,jobCardNumber:779,jobCardKey:'779:2026-27:',confirmedBy:'mock-reviewer',confirmedAt:'2026-10-03'}, selectedOperationId: 13732, jobNumber: 779, jobCardNumber: 779, jobName: 'Alyna - Ankit toy - Ludo box', processType: 'DIE CUTTING', sourceMachineName: 'Bobst', actualMachineId: 11, quantity: 1530, acceptedWarnings: accepted ? ['Completed quantity 1530 exceeds ERP pending quantity 120.'] : [], acceptedSaveWarnings: accepted ? ['Completed quantity 1530 exceeds ERP pending quantity 120.'] : [] });
  entry.machineSelectionReview = { sourceMachineName: 'Bobst', actualMachineId: 11, reviewedBy: 'mock-reviewer', reviewNote: 'PDF Bobst verified', at: new Date() };
  const response = await singleSaveApi(new Request('http://mock/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ resolutionRemark:'Mock source checked against current ERP pending', warningConfirmationToken: 'reviewer-confirmed' }) }), { params: Promise.resolve({ id }) });
  assert.equal(response.status, 400); assert.match((await response.json()).error, /New save-time warnings/);
  assert.equal(state.production_save_attempts.at(-1).reasonCode, 'save_warning_confirmation_required'); assert.equal(state.production_save_attempts.at(-1).writeAttempted, false);
  assert.equal(entry.attemptId, undefined); assert.equal(calls.some(call => call.method === 'POST'), false);
 });
}

test('cached operations cannot hide reduced pending quantity from fresh ERP reads', async () => {
 reset('live', 'stale-pending');
 const response = await singleSaveApi(new Request('http://mock/save', { method: 'POST' }), { params: Promise.resolve({ id }) });
 assert.equal(response.status, 400); assert.match((await response.json()).error, /New save-time warnings/);
 assert.equal(calls.filter(call => call.method === 'POST').length, 0);
});

test('pending quantity reduced between validation and fresh duplicate-detail read blocks before write intent', async () => {
 reset('live', 'pending-dropped');
 const response = await singleSaveApi(new Request('http://mock/save', { method: 'POST' }), { params: Promise.resolve({ id }) });
 assert.equal(response.status, 400); assert.match((await response.json()).error, /New save-time warnings/);
 assert.equal(calls.filter(call => call.method === 'POST').length, 0); assert.equal(state.entries[0].attemptId, undefined);
 assert.ok(state.entries[0].pendingSaveWarnings.some(note => /pending 50/.test(note))); assert.equal(state.production_save_attempts.at(-1).writeAttempted, false);
});

test('Alyna review approves over-quantity caution but save still requires a fresh explicit override', async () => {
 bobstRow(); scenario = 'alyna-highqty'; Object.assign(state.entries[0], { jobNumber: 779, jobCardNumber: 779, jobName: 'Alyna - Ankit toy - Ludo box', selectedOperationId: 13732, quantity: 1530 });
 const response = await bobstApproval(true, { jobNumber: 779, jobCardNumber: 779, jobName: 'Alyna - Ankit toy - Ludo box', selectedOperationId: 13732, quantity: 1530 });
 assert.equal(response.status, 200);
 assert.equal(state.entries[0].status, 'MATCHED'); assert.ok(state.entries[0].machineSelectionReview); assert.ok(state.learned_rules.length); assert.equal(calls.some(call => call.method === 'POST'), false);
});

test('PDF baseline increase warns but confirmation allows a verified save; ERP-pending override remains separate', async () => {
 reset(); state.entries[0].originalSource = { quantity: 80 }; state.entries[0].extractedQuantity = 80;
 let caution;
 await assert.rejects(saveApprovedEntry(id), error => { caution = error; return error.requiresConfirmation && error.warnings.some(note => /PDF-extracted quantity 80/.test(note)); });
 assert.equal(calls.some(call => call.method === 'POST'), false);
 assert.equal((await saveApprovedEntry(id, { resolutionRemark:'Mock source checked against current ERP pending', warningConfirmationToken: caution.warningConfirmationToken })).status, 'SAVED');
 assert.equal(state.entries[0].originalSource.quantity, 80); assert.equal(state.entries[0].quantity, 100);
});

test('number match flag cannot be resolved through generic warning acceptance; explicit checkbox creates bound evidence', async () => {
 bobstRow();
 const blocked = await bobstApproval(true, { jobNumberMatchConfirmed: false });
 assert.equal(blocked.status, 400); assert.match((await blocked.json()).error, /Explicitly confirm/);
 assert.equal(state.entries[0].status, 'PENDING_REVIEW'); assert.equal(state.learned_rules.length, 0);
 assert.equal((await bobstApproval(true, { jobNumberMatchConfirmed: true })).status, 200);
 const flag = state.entries[0].jobNumberMatchReview;
 assert.equal(flag.sourceJobNumber, 269); assert.equal(flag.jobCardKey, '269:2026-27:'); assert.equal(flag.confirmedBy, 'mock-reviewer'); assert.ok(flag.confirmedAt);
 assert.equal((await saveApprovedEntry(id)).status, 'SAVED');
});

test('legacy reviewed number match is held from single and bulk save until explicit re-review', async () => {
 reset(); delete state.entries[0].jobNumberMatchReview;
 await assert.rejects(saveApprovedEntry(id), error => error.reasonCode === 'job_number_match_confirmation_required');
 const body = await (await bulkSave(new Request('http://mock/bulk', { method: 'POST', body: JSON.stringify({ ids: [id] }) }))).json();
 assert.equal(body.saved, 0); assert.equal(body.results[0].reasonCode, 'job_number_match_confirmation_required'); assert.equal(calls.some(call => call.method === 'POST'), false);
});

test('warm stable-master mock profiles save while pending/duplicates/write/readback remain fresh', { skip: process.env.PHASE10_SLOW_MOCK !== '1' }, async () => {
 reset('live','slow-warm');
 const result = await saveApprovedEntry(id); assert.equal(result.status,'SAVED');
 assert.ok(result.timings.totalMs>=11500 && result.timings.totalMs<13500);
 const calls = Object.fromEntries(result.timings.calls.map(call=>[call.step,call.ms]));
 assert.ok(calls['erp-duplicate-detail']>=1900); assert.ok(calls['erp-completion-write']>=6400); assert.ok(calls['erp-readback']>=3400);
 writeFileSync(new URL('../docs/client-feedback/save-profile-warm.json',import.meta.url),JSON.stringify({environment:'mock ERP delays; stable master cache warm, selected pending and duplicate detail fresh',baselineMs:16505,live:'unverified',ui:'unverified',...result.timings},null,2)+'\n');
});

test('save API excludes manual lamination despite reviewer override; same PDF source saves only against AUTO', async () => {
 reset('live','auto-lamination'); Object.assign(state.entries[0],{processType:'Manual Lamination',sourceMachineName:'Manual lamination machine',actualMachineId:13});
 state.entries[0].machineSelectionReview={sourceMachineName:'Manual lamination machine',actualMachineId:13,reviewedBy:'mock-reviewer',reviewNote:'PDF machine checked',at:new Date()};
 await assert.rejects(saveApprovedEntry(id),/Select a current actual machine/); assert.equal(calls.some(call=>call.method==='POST'),false);
 state.entries[0].actualMachineId=12; state.entries[0].actualMachineName='AUTO LAMINATION';
 approveMockEvidence(state.entries[0], { card: { jobCardNumber: 269, jobName: base.jobName, names: [base.jobName], references: [] } });
 const result=await saveApprovedEntry(id); assert.equal(result.status,'SAVED'); assert.equal(state.entries[0].payload.actualMachineId,12);
});

for (const kind of ['no-flag', 'expired', 'changed-pending', 'changed-review', 'different-actor']) {
 test(`fresh over-quantity confirmation rejects ${kind}`, async () => {
  reset('live','high-qty'); let challenge;
  await assert.rejects(saveApprovedEntry(id), e => {challenge=e; return e.requiresConfirmation;});
  assert.match(challenge.warnings.join(' '), /Qty 100, pending 50, excess 50/);
  if(kind==='expired')state.entries[0].pendingSaveWarningIssuedAt=new Date(Date.now()-360000);
  if(kind==='changed-pending')scenario='success';
  if(kind==='changed-review')state.entries[0].quantity=110;
  if(kind==='different-actor')actor='other-reviewer';
  await assert.rejects(saveApprovedEntry(id,{resolutionRemark:'Mock source checked against current ERP pending',warningConfirmationToken:challenge.warningConfirmationToken,overQuantityOverride:kind!=='no-flag'}));
  assert.equal(calls.some(c=>c.method==='POST'),false);
 });
}
test('fresh explicit over-quantity override saves only after readback and records excess in entry and attempt',async()=>{
 reset('live','high-qty');let challenge;
 await assert.rejects(saveApprovedEntry(id),e=>{challenge=e;return e.requiresConfirmation;});
 const result=await saveApprovedEntry(id,{resolutionRemark:'Mock source checked against current ERP pending',warningConfirmationToken:challenge.warningConfirmationToken,overQuantityOverride:true});
 assert.equal(result.status,'SAVED');
 for(const record of [state.entries[0],state.production_save_attempts.at(-1)]) {
  assert.deepEqual(record.overQuantity,{override:true,completedQty:100,pendingQty:50,erpCompletedQty:'unverified',excessQty:50});
 }
 assert.equal(calls.filter(c=>c.method==='POST').length,1);
});

test('matching Job No with conflicting name needs stored resolution, and edited identity invalidates it', async()=>{
 bobstRow();
 const blocked=await bobstApproval(true,{jobName:'Completely Different Title'});
 assert.equal(blocked.status,400);assert.match((await blocked.json()).error,/Needs resolution/);
 assert.equal(calls.some(c=>c.method==='POST'),false);
 const approved=await bobstApproval(true,{jobName:'Completely Different Title',conflictResolutionNote:'Checked PDF and confirmed the JC for this renamed title'});
 assert.equal(approved.status,200);assert.ok(state.entries[0].jobIdentityResolution.resolvedBy);
 assert.equal((await saveApprovedEntry(id)).status,'SAVED');
 bobstRow();await bobstApproval(true,{jobName:'Completely Different Title',conflictResolutionNote:'Source checked, ERP title is the old title'});
 state.entries[0].clientName='Another Party';
 await assert.rejects(saveApprovedEntry(id),e=>e.reasonCode==='job_identity_needs_resolution');
 assert.equal(calls.some(c=>c.method==='POST'),false);
});

test('missing lamination operation is operation_not_in_erp, never creates an ERP operation',async()=>{
 reset();Object.assign(state.entries[0],{processType:'LAMINATION',sourceMachineName:'MANUAL LAMINATION',actualMachineId:12});
 await assert.rejects(saveApprovedEntry(id),e=>e.reasonCode==='operation_not_in_erp');
 assert.equal(calls.some(c=>c.method==='POST'),false);
});
for(const [label,change,blocked] of [['same date',{},true],['different date',{workDate:'2026-09-01'},false],['different machine',{actualMachineId:99},true],['different quantity',{quantity:101},false]]) {
 test(`review duplicate scope: ${label} shows prior saver/completion evidence`,async()=>{
  bobstRow();state.entries.push({...base,_id:new ObjectId(),status:'SAVED',reviewed:true,savedAt:'2026-09-28T10:00:00Z',savedBy:'prior-reviewer',completionId:778,...change});
  const response=await bobstApproval(true);
  assert.equal(response.status,200);
  if(blocked) { const existing=await response.json(); assert.equal(existing.status,"ALREADY_SAVED"); assert.equal(existing.completionId,778); assert.match(existing.message,/prior-reviewer/); }
  assert.equal(calls.some(c=>c.method==='POST'),false);
 });
}
for(const kind of ['success','timeout','no-readback','high-qty']) {
 test(`stage timings persist for ${kind} attempts without raw upstream data`,async()=>{
  reset('live',kind);try{await saveApprovedEntry(id);}catch(error){assert.ok(error.requiresConfirmation);}
  const timing=state.production_save_attempts[0].timings;
  for(const key of ['validationMs','duplicateLookupMs','writeMs','readbackMs','totalMs'])assert.ok(Number.isFinite(timing[key]) && timing[key]>=0);
  if(kind==='high-qty')assert.equal(timing.writeMs,0);
  assert.equal('payload' in timing,false);
 });
}

test('fresh approval pre-validation removes repeated master/rule lookups but keeps detail, write, readback',async()=>{
 bobstRow();assert.equal((await bobstApproval(true)).status,200);
 assert.ok(state.entries[0].savePrevalidation.validatedBy);calls=[];
 assert.equal((await saveApprovedEntry(id)).status,'SAVED');
 assert.deepEqual(calls.map(c=>c.path),['/api/schedule/operations/8268','/api/job-cards?search=269','/api/schedule/completions','/api/schedule/operations/8268']);
});
test('expired or edited pre-validation never skips master validation',async()=>{
 for(const change of ['expired','edited']) {
  bobstRow();await bobstApproval(true);calls=[];
  if(change==='expired')state.entries[0].savePrevalidation.validatedAt=new Date(Date.now()-61000);
  else state.entries[0].remarks='New reviewed remarks';
  assert.equal((await saveApprovedEntry(id)).status,'SAVED');
  assert.ok(calls.some(c=>c.path==='/api/schedule/machines'));
 }
});

 test('cached approval still reads current JC state and blocks a freshly closed Job Card',async()=>{
  bobstRow(); assert.equal((await bobstApproval(true)).status,200); calls=[]; scenario='closed-card';
  await assert.rejects(saveApprovedEntry(id),/closed/); assert.equal(calls.some(call=>call.method==='POST'),false);
 });

for (const [shift, expected] of [['Day', 'duplicate_same_operation_qty'], ['Night', null], [null, 'duplicate_shift_unverified']]) {
 test(`save ERP same-date history shift ${shift || 'unknown'} preserves no-write safeguard`, async () => {
  reset(); state.completions.push({ id: 77, workDate: base.workDate, completedQty: 100, actualMachineId: 7, ...(shift ? { remarks: `Shift: ${shift}` } : {}) });
  if (shift === 'Day') { assert.equal((await saveApprovedEntry(id)).status,'ALREADY_SAVED'); assert.equal(calls.some(call => call.method === 'POST'),false); }
  else if (expected) {
   await assert.rejects(saveApprovedEntry(id), error => error.reasonCode === expected && (Boolean(shift) || /shift unverified/.test(error.message)));
   assert.equal(calls.some(call => call.method === 'POST'), false);
  } else assert.equal((await saveApprovedEntry(id)).status, 'SAVED');
 });
}
test('wrong shift readback never marks row Saved', async () => {
 reset('live', 'wrong-shift');
 const result = await saveApprovedEntry(id);
 assert.equal(result.status, 'VERIFICATION_REQUIRED');
});
