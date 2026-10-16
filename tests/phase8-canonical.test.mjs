import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeJobCard } from '../src/lib/job-card-match.mjs';
import { createPrevalidation } from '../src/lib/save-prevalidation.mjs';

// Execute the real server validation with GET-only in-memory ERP dependencies.
// No environment credentials, network, database or ERP mutations are used.
const lib = new URL('../src/lib/', import.meta.url);
const localImports = text => text.replace('import "server-only";', '').replace(/from "(\.\/[^"\n]+)"/g, (_, path) => `from "${new URL(path, lib)}"`);
const mappingUrl = `data:text/javascript;base64,${Buffer.from(localImports(readFileSync(new URL('erp-mapping.js',lib),'utf8'))).toString('base64')}`;
const calls=[];
let cards=[];
let operations=[];
let completions=[];
globalThis.__phase8Services = {
  erpError: result => new Error(`ERP read failed ${result.code}`),
  getWorkspaceSkills: async () => ({}),
  matchingSkills: async (_entry, skills) => skills,
  pdfErpMasterRequest: async path => {
    calls.push({method:'GET',path});
    return {code:200,body:path.startsWith('/api/job-cards') ? cards : path.includes('/operations') ? operations : [{id:7,name:'CD-6LX'}]};
  },
  erpRequest: async (method,path) => {
    assert.equal(method,'GET');
    calls.push({method,path});
    if(path.startsWith('/api/job-cards')) return {code:200,body:cards};
    return {code:200,body:{completions}};
  },
};
let server = readFileSync(new URL('erp-entry.js',lib),'utf8');
server = server.replace(/import \{ matchingSkills \} from "\.\/learned-rules-store";/, 'const { matchingSkills } = globalThis.__phase8Services;')
  .replace(/import \{ erpError, erpRequest \} from "\.\/erp";/,'const { erpError, erpRequest } = globalThis.__phase8Services;')
  .replace(/import \{ getWorkspaceSkills \} from "\.\/workspace-skills";/,'const { getWorkspaceSkills } = globalThis.__phase8Services;')
  .replace(/import \{ pdfErpMasterRequest \} from "\.\/pdf-erp-cache";/,'const { pdfErpMasterRequest } = globalThis.__phase8Services;')
  .replace('from "./erp-mapping"',`from "${mappingUrl}"`);
const api = await import(`data:text/javascript;base64,${Buffer.from(localImports(server)).toString('base64')}`);
const fixture=JSON.parse(readFileSync(new URL('../fixtures/phase8-job-cards.json',import.meta.url))).cards;
const B={jobNumber:397,jobCardNumber:397,jobName:'Pinwheel Book I Can Colour Princess',processType:'LAMINATION',selectedOperationId:8268,actualMachineId:7,quantity:850,unit:'sheets',workDate:'2026-09-28',createdAt:'2026-10-02'};

test('canonical review and cached save preserve sewing books and warn about the fresh ERP unit', async () => {
  cards=[{ id:1139, jobCardNumber:1139, date:'2026-06-01', title:'Fresh from the word (Margdarshan)' }];
  operations=[{ operationKey:18529, operationName:'SEWING', machineName:'CD-6LX', unit:'sheets', pendingQty:101000, status:'Pending' }];
  const source={ ...B, jobNumber:1139, jobCardNumber:1139, jobName:cards[0].title, processType:'THREAD SEWING', selectedOperationId:18529, quantity:120, unit:'books', sourceMachineName:'CD-6LX', rawText:'Row: Thread=5, Section=12, totalbook=120, totalSection=1440' };
  const result=await api.assessCanonicalEntry(source, {confirmJobNumberMatch:true});
  assert.equal(result.canonical.quantity,120);
  assert.equal(result.canonical.unit,'books');
  assert.equal(result.canonical.erpUnit,'sheets');
  assert.ok(result.warnings.some(note=>/PDF unit “books”.*ERP unit “sheets”/.test(note)));
  const approved={ ...result.canonical, reviewed:true, jobNumberMatchReview:{sourceJobNumber:1139,jobCardNumber:1139,jobCardKey:result.selectedCard.cardKey,confirmedBy:'reviewer',confirmedAt:new Date()} };
  // Simulate prevalidation made before unit warnings were introduced.
  approved.savePrevalidation=createPrevalidation(approved,result.selectedCard,[],'reviewer');
  const cached=await api.assessCanonicalEntry(approved, {operationDetail:Promise.resolve({code:200,body:{...operations[0],jobCardNumber:1139}})});
  assert.equal(cached.prevalidationUsed,true);
  assert.ok(cached.warnings.some(note=>/120 sheets/.test(note)));
  assert.equal(cached.canonical.quantity,120);
});

test('FIX 2: real final verifier accepts JC identity without separate jobNumber, including name fallback', async () => {
  cards=fixture;
  assert.equal((await api.verifySelectedCard(B)).jobCardNumber,397);
  assert.equal((await api.verifySelectedCard({...B,jobCardNumber:814})).jobCardNumber,814);
  await assert.rejects(api.verifySelectedCard({...B,jobNumber:999}),/job name does not match/);
});
test('FIX 5: real canonical validator blocks wrong PRINTING even when warnings were accepted', async () => {
  cards=fixture;
  operations=[{operationKey:8268,operationName:'PRINTING',machineName:'CD-6LX',pendingQty:50,unit:'sheets',status:'Pending'}];
  await assert.rejects(api.assessCanonicalEntry({...B,warningAccepted:true}, {confirmJobNumberMatch:true, conflictResolutionNote:'Mock source identity checked'}), error => error.reasonCode === 'operation_not_in_erp');
});
test('FIX 3: real canonical verifier requires selected FY and scopes operations by load ID', async () => {
  cards=[{id:1,jobCardNumber:397,date:'2025-06-01',title:B.jobName,operationMachineLoads:[{loadId:'old'}]},{id:2,jobCardNumber:397,date:'2026-06-01',title:B.jobName,operationMachineLoads:[{loadId:'new'}]}];
  await assert.rejects(api.verifySelectedCard(B),/multiple FYs/);
  const key=normalizeJobCard(cards[0]).cardKey;
  const card=await api.verifySelectedCard({...B,jobCardKey:key});
  operations=[{operationKey:1,operationName:'LAMINATION',loadId:'old',unit:'sheets',status:'Pending'},{operationKey:8268,operationName:'LAMINATION',loadId:'new',unit:'sheets',status:'Pending'}];
  assert.equal((await api.liveSelection(B,card)).operation,undefined);
  assert.deepEqual((await api.liveSelection({...B,selectedOperationId:1},card)).operations.map(op=>op.operationId),[1]);
});
test('Verify ERP still requires one exact completion with attempt ID, date, quantity and machine', async () => {
  const entry={attemptId:'unique-attempt',payload:{operationId:8268,workDate:'2026-09-28',completedQty:850,actualMachineId:7}};
  const completion={id:99,remarks:'Drive import unique-attempt',workDate:'2026-09-28T00:00:00Z',completedQty:850,actualMachineId:7};
  completions=[completion];
  assert.equal((await api.findSavedCompletion(entry)).id,99);
  for (const changes of [{remarks:'different attempt'},{workDate:'2026-09-29'},{completedQty:849},{actualMachineId:45}]) {
    completions=[{...completion,...changes}];
    assert.equal(await api.findSavedCompletion(entry),null);
  }
  completions=[completion,{...completion,id:100}];
  assert.equal(await api.findSavedCompletion(entry),null);
  assert.ok(calls.every(call=>call.method==='GET'));
});


test('canonical conflict note removes only identity cautions and retains pending warning', async () => {
  cards=[{id:306, jobCardNumber:306, date:'2026-06-01', title:'Dinosaur World', clientName:'ERP Publisher'}];
  operations=[{operationKey:5405, operationName:'PRINTING', machineName:'CD-6LX', pendingQty:5, unit:'sheets', status:'Pending'}];
  const source={jobNumber:306, jobCardNumber:306, jobName:'Completely different title', clientName:'Source Publisher', processType:'PRINTING', selectedOperationId:5405, actualMachineId:7, sourceMachineName:'CD-6LX', quantity:10, unit:'sheets', workDate:'2026-09-28', createdAt:'2026-10-02'};
  await assert.rejects(api.assessCanonicalEntry(source, {confirmJobNumberMatch:true}), error => error.reasonCode === 'job_identity_needs_resolution');
  const result=await api.assessCanonicalEntry(source, {confirmJobNumberMatch:true, conflictResolutionNote:'Source and ERP title difference checked'});
  assert.ok(result.canonical.jobIdentityConflict);
  assert.ok(result.warnings.some(note => /pending|excess/i.test(note)));
  assert.ok(result.warnings.every(note => !/job name does not match|party/i.test(note)), JSON.stringify(result.warnings));
});
