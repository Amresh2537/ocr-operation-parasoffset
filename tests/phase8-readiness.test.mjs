import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const lib=new URL('../src/lib/',import.meta.url);
const mapping=readFileSync(new URL('erp-mapping.js',lib),'utf8').replace('import "server-only";','').replace(/from "(\.\/[^"\n]+)"/g,(_,path)=>`from "${new URL(path,lib)}"`);
const mappingUrl=`data:text/javascript;base64,${Buffer.from(mapping).toString('base64')}`;
const fixtures=JSON.parse(readFileSync(new URL('../fixtures/phase8-job-cards.json',import.meta.url))).cards;
let rows=[];
let noCandidates=false;
const updates=[];
const calls=[];
globalThis.__phase8Readiness={
  database:async()=>({collection:()=>({
    find:query=>({sort(){return this;},limit(){return this;},async toArray(){return query.status==='PENDING_REVIEW'?rows:[];}}),
    async updateOne(filter,update){updates.push({filter,update});return {modifiedCount:1};},
    async countDocuments(){return 0;},
  })}),
  requireErpSession:async()=>({user:{userId:'local-test'}}),
  erpError:result=>new Error(`ERP read failed ${result.code}`),
  getWorkspaceSkills:async()=>({}),
  matchingSkills:async (_entry, skills)=>skills,
  errorResponse:error=>Response.json({error:error.message},{status:400}),
  pdfErpMasterRequest:async path=>{
    calls.push({method:'GET',path});
    if(path==='/api/schedule/machines')return {code:200,body:[{id:45,name:'SAKURAI'},{id:7,name:'CD-6LX'}]};
    if(path.startsWith('/api/job-cards'))return {code:200,body:noCandidates?[]:[...fixtures,{id:824,jobCardNumber:766,date:'2026-06-01',jobNames:[{name:'VPKO4612'}],operationMachineLoads:[{operationName:'PRINTING'}]}]};
    return {code:200,body:[{operationKey:8268,operationName:'PRINTING',machineId:7,machineName:'CD-6LX',pendingQty:50,unit:'sheets',status:'Pending'}]};
  },
};
let source=readFileSync(new URL('../src/app/api/entries/readiness/route.js',import.meta.url),'utf8');
source=source.replace(/import \{ ([^}]+) \} from "@\/lib\/([^"\n]+)";/g,(_,names,path)=>{
  if(['mongodb','erp','workspace-skills','http','pdf-erp-cache','learned-rules-store'].includes(path))return `const { ${names} } = globalThis.__phase8Readiness;`;
  return `import { ${names} } from "${path==='erp-mapping'?mappingUrl:new URL(path.endsWith('.mjs')?path:`${path}.js`,lib)}";`;
});
const {POST}=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const A={_id:'A',status:'PENDING_REVIEW',jobName:'VPKO 4612',sourceMachineName:'Sakurai',processType:'UV COATING',quantity:500,workDate:'2026-09-28',createdAt:'2026-10-02',dateSourceText:'28-09-26',dateNeedsConfirmation:true};
const B={_id:'B',status:'PENDING_REVIEW',jobNumber:397,jobName:'Pinwheel Book I Can Colour Princess',processType:'LAMINATION',quantity:850,workDate:'2026-09-28',createdAt:'2026-10-02'};

test('A/B real readiness route retains machine, conflict alternatives and operation hold without live writes',async()=>{
  rows=[A,B];updates.length=0;
  const response=await POST();
  assert.equal(response.status,200);
  const a=updates.find(item=>item.filter._id==='A').update.$set.autoReadiness;
  assert.equal(a.suggestedMachineId,45);
  assert.equal(a.machineSource,'header alias');
  assert.equal(a.suggestedOperationId,null);
  assert.equal(a.remarks.some(remark=>/date.*confirmation/i.test(remark)),false);
  const b=updates.find(item=>item.filter._id==='B').update.$set.autoReadiness;
  assert.equal(b.state,'operation_not_in_erp');
  assert.equal(b.jobCardState,'needs_review');
  assert.equal(b.suggestedJobCardNumber,397);
  assert.equal(b.matchedBy,'job-number');
  assert.equal(b.suggestedOperationId,null);
  assert.ok(b.candidates.some(card=>card.jobCardNumber===397&&card.nameConflict));
  assert.ok(b.candidates.some(card=>card.jobCardNumber===814));
  assert.ok(b.remarks.some(remark=>/job name does not match/.test(remark)));
  assert.ok(b.remarks.some(remark=>/LAMINATION operation is not available/.test(remark)));
  assert.ok(b.remarks.every(remark=>!remark.includes('Job No. missing')));
  assert.ok(updates.every(item=>item.filter.attemptId.$exists===false));
  assert.ok(calls.every(call=>call.method==='GET'));
});
test('A header machine remains suggested even when no Job Card exists',async()=>{
  rows=[A];noCandidates=true;updates.length=0;
  assert.equal((await POST()).status,200);
  const readiness=updates[0].update.$set.autoReadiness;
  assert.equal(readiness.suggestedJobCardNumber,null);
  assert.equal(readiness.suggestedMachineId,45);
  assert.equal(readiness.state,'REVIEW_REQUIRED');
});

test('blank source identity never becomes ready through search alias or JC 269',async()=>{
 rows=[{...A,_id:'missing',jobNumber:null,jobName:null,jobNameSearch:'VPKO 4612',jobCardNumber:269}];updates.length=0;calls.length=0;
 assert.equal((await POST()).status,200);
 const readiness=updates[0].update.$set.autoReadiness;
 assert.equal(readiness.state,'REVIEW_REQUIRED');assert.equal(readiness.matchReason,'missing_source_identity');assert.equal(readiness.suggestedJobCardNumber,null);
 assert.equal(calls.some(call=>call.path.startsWith('/api/job-cards')),false);
});


test('missing operation cannot use the single-operation readiness fallback, including an old guessed FITTING row', async () => {
 noCandidates=false;rows=[{...A,_id:'operation-missing',fileName:'post press (2).pdf',page:2,processType:'FITTING'}];updates.length=0;
 assert.equal((await POST()).status,200);const readiness=updates[0].update.$set.autoReadiness;
 assert.equal(readiness.suggestedOperationId,null);assert.deepEqual(readiness.operationSuggestions,[]);assert.equal(readiness.state,'REVIEW_REQUIRED');assert.ok(readiness.remarks.some(remark=>remark.includes('Operation missing')));
});

test('missing operation with unique ERP operation on verified header machine is suggested but held for review', async () => {
 noCandidates=false;rows=[{...A,_id:'unique-missing',sourceMachineName:'CD-6LX',processType:null,sourceOperationMissing:true}];updates.length=0;
 assert.equal((await POST()).status,200);
 const readiness=updates[0].update.$set.autoReadiness;
 assert.equal(readiness.suggestedOperationId,8268);
 assert.equal(readiness.state,'REVIEW_REQUIRED');
 assert.ok(readiness.remarks.some(remark=>remark.includes('Auto operation suggestion')));
 assert.ok(readiness.remarks.some(remark=>remark.includes('Operation missing')));
 assert.equal(updates[0].update.$set.operationConfirmedByReviewer,undefined);
});
