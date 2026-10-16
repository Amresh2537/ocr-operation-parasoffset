import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb, cloneDocument } from './helpers/memory-save-db.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
let db, state, buffer, seenContext, paidCalls,downloadGate,skillsGate,readEvents;
const row = quantity => ({page:1,sourceRow:'Page 1 Row 1',rawText:`Job No 118 | Row: ${quantity}`,jobNumber:118,quantity,processType:'PRINTING'});
const result = quantity => ({page:1,totalPages:1,completedPages:[],complete:true,warnings:[],entries:[row(quantity)]});
const services = {
  database:async()=>db, hasErpSession:async()=>true,
  requireAiConnection:async()=>({provider:'test',model:'test'}),
  acquireExtractionLock:async()=>true,releaseExtractionLock:async()=>{},automaticExtractionEligible:()=>false,
  recoverStaleExtractions:async()=>{},MAX_EXTRACTION_ATTEMPTS:3,
  downloadDrivePdf:async()=>{readEvents.push('download');await downloadGate;return buffer;},
  getWorkspaceSkills:async()=>{readEvents.push('skills');await skillsGate;return {};},
  createStepTimer:()=>({mark(){},finish(){},measure:(_step,action)=>action()}),
  errorResponse:error=>Response.json({error:error.message},{status:500}),
  extractNextProductionPage:async(_buffer,_file,_skills,context)=>{
    seenContext=context;
    if(context.savedPageResult) return {...context.savedPageResult,page:1,totalPages:1,completedPages:[]};
    paidCalls++;
    return result(20);
  },
};
const overrides=new Set(['src/lib/mongodb.js','src/lib/erp.js','src/lib/ai-settings.js','src/lib/auto-extraction.mjs','src/lib/extraction-policy.js','src/lib/drive.js','src/lib/workspace-skills.js','src/lib/extractor.js','src/lib/http.js','src/lib/step-timing.mjs']);
const {POST}=await applicationModule('src/app/api/imports/[id]/extract/route.js',services,overrides);
function reset() {
  buffer=Buffer.from('%PDF-current'); paidCalls=0; seenContext=null;
  downloadGate=null;skillsGate=null;readEvents=[];
  state={files:[{_id:new ObjectId(),name:'audit.pdf',driveFileId:'drive',status:'FAILED',extractionRunId:'run',entryCount:0}],entries:[]};
  db=memorySaveDb(state);
  db.client={startSession:()=>({withTransaction:callback=>callback(),endSession:async()=>{}})};
}
const call=()=>POST(new Request('http://mock/extract',{method:'POST'}),{params:Promise.resolve({id:String(state.files[0]._id)})});

test('Drive download and extraction settings start together before the AI call',async()=>{
  reset();
  let finishDownload,finishSkills;
  downloadGate=new Promise(resolve=>{finishDownload=resolve;});
  skillsGate=new Promise(resolve=>{finishSkills=resolve;});
  const pending=call();
  try{
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(readEvents,['download','skills']);
    assert.equal(paidCalls,0);
  }finally{finishDownload();finishSkills();}
  assert.equal((await pending).status,200);
});

test('changed Drive bytes cannot be mixed with rows from an incomplete earlier page',async()=>{
  reset();
  const file=state.files[0];
  Object.assign(file,{contentHash:hash('%PDF-old'),completedPages:[],entryCount:1,status:'PARTIAL'});
  state.entries.push({_id:new ObjectId(),fileId:file._id,...row(10),rowIndex:0,status:'PENDING_REVIEW'});
  const before=cloneDocument(state.entries);
  const response=await call();
  assert.equal(response.status,500);
  assert.match((await response.json()).error,/PDF changed/);
  assert.equal(paidCalls,0);
  assert.deepEqual(state.entries,before);
});

for(const contentHash of [undefined,hash('%PDF-old')]) test(`recovery ignores ${contentHash ? 'different-PDF' : 'unverified legacy'} AI output`,async()=>{
  reset();
  state.ai_usage=[{fileId:String(state.files[0]._id),runId:'run',contentHash,page:1,stage:'production_page',parsedResult:result(10)}];
  assert.equal((await call()).status,200);
  assert.equal(seenContext.savedPageResult,null);
  assert.equal(seenContext.contentHash,hash(buffer));
  assert.equal(paidCalls,1);
  assert.equal(state.entries[0].quantity,20);
});

test('verified AI backup from the same PDF can recover without another paid extraction',async()=>{
  reset();
  state.ai_usage=[{fileId:String(state.files[0]._id),runId:'run',contentHash:hash(buffer),page:1,stage:'production_page',parsedResult:result(10)}];
  assert.equal((await call()).status,200);
  assert.equal(paidCalls,0);
  assert.equal(state.entries[0].quantity,10);
});
