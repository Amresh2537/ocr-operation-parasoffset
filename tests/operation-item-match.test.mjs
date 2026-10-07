import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rankOperationCandidates } from '../src/lib/operation-matcher.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
const fixture = JSON.parse(readFileSync(new URL('./fixtures/jc779-readonly-2026-10-04.json',import.meta.url)));
const operations = fixture.operations.map(operation => ({ ...operation, operationId: operation.operationKey, jobCardNumber: 779 }));
const source = { jobCardNumber:779, processType:'DIE CUTTING', actualMachineId:11,sourceMachineName:'BOBST DIE CUTTING' };
for(const [field,text,id] of [['jobName','Ludo box',13732],['reference','Bingo',13735],['itemName','Bingo Game Box',13735],['jobName','Alyna - Ankit toy - Ludo box',13732]]) {
 test(`read-only JC779 fixture: ${field} ${text} suggests #${id}; PDF mapping remains unverified`,()=>{
  assert.equal(fixture.mapping,'unverified');
  const result=rankOperationCandidates(operations,{...source,[field]:text});
  assert.equal(result.autoSelected.operationId,id);assert.equal(result.itemMatchRequired,true);assert.equal(result.ambiguous,false);
 });
}
for(const facts of [{jobName:'Unknown product'}, {}, {jobName:'Ludo Bingo'}, {jobName:'Ludo',reference:'Bingo'}]) {
 test(`unmatched/ambiguous component signals ${JSON.stringify(facts)} never auto-select`,()=>{
  const result=rankOperationCandidates(operations,{...source,...facts});assert.equal(result.autoSelected,null);assert.equal(result.ambiguous,true);
 });
}
test('item identity beats machine hints; a different JC cannot enter the candidate pool',()=>{
 const mixed=[{...operations[0],machineName:'Other machine'},operations[1],{...operations[1],operationId:999,jobCardNumber:888}];
 assert.equal(rankOperationCandidates(mixed,{...source,jobName:'Ludo box'}).autoSelected.operationId,13732);
});
test('actual canonical review warning calls out wrong component instead of silently accepting same operation type',async()=>{
 const {matchWarnings}=await applicationModule('src/lib/erp-mapping.js',{},new Set());
 const warnings=matchWarnings({...source,jobName:'Ludo box',quantity:10},operations[1],operations);
 assert.ok(warnings.some(message=>/PDF process.*reviewer|PDF item\/name\/reference/i.test(message)));
 const correct=matchWarnings({...source,jobName:'Ludo box',quantity:10},operations[0],operations);
 assert.equal(correct.some(message=>message.includes('could not be matched confidently')),false);
});
