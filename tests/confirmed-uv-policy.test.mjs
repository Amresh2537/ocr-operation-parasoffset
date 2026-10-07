import test from 'node:test';
import assert from 'node:assert/strict';
import { rankOperationCandidates } from '../src/lib/operation-matcher.mjs';
import { safeOperationAliasLines, conflictingOperationAlias } from '../src/lib/confirmed-operation-policy.mjs';
import { suggestLearnedRules, scopedMatchingSkills } from '../src/lib/learned-rules.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
const operations = [{ operationId:1, operationName:'SCODIX', machineId:11,machineName:'SAME UV MACHINE' },{operationId:2,operationName:'SPOT UV',machineId:11,machineName:'SAME UV MACHINE'}];
for (const [processType,id] of [['Scodix U.V.',1],['Scodex UV',1],['Scodix',1],['Spot U.V.',2],['Spot UV',2]]) {
 test(`${processType} selects its distinct operation on the same machine`,()=>{
  const result=rankOperationCandidates(operations,{processType,sourceMachineName:'SAME UV MACHINE',actualMachineId:11,operationAliases:'Spot UV = SCODIX',learnedOperationAliases:[{group:'post_press',sourceKey:'spot uv',erpName:'SCODIX'}]});
  assert.equal(result.autoSelected.operationId,id);assert.equal(result.suggestions.length,1);
 });
}
test('old conflicting learned rules and workspace aliases cannot apply or regain auto selection',()=>{
 const entry={fileName:'post press.pdf',sourceParty:'A',processType:'Spot UV'};
 const rule={_id:'old',type:'operation_alias',group:'post-press',party:'a',pdf_text:'Spot UV',erp_target:'SCODIX',active:true};
 assert.equal(suggestLearnedRules(entry,[rule]).suggestions.operationName,undefined);
 assert.deepEqual(scopedMatchingSkills(entry,[rule]).learnedOperationAliases,[]);
 assert.equal(safeOperationAliasLines('Spot UV = SCODIX\nScodix U.V. = SCODIX\nSpot U.V. = SPOT UV'),'Scodix U.V. = SCODIX\nSpot U.V. = SPOT UV');
 assert.equal(conflictingOperationAlias('Spot U.V.','SCODIX'),true);
 assert.equal(rankOperationCandidates([operations[0]],{processType:'Spot UV'}).autoSelected,null);
});
test('manual/save validator rejects cross-family UV dropdown choices even with reviewer overrides',async()=>{
 const {validateMatch}=await applicationModule('src/lib/erp-mapping.js',{},new Set());
 const source={jobNumber:1,jobCardNumber:1,workDate:'2026-09-28',quantity:10,manualMachineCorrection:true};
 for(const [processType,selected,expected] of [['Spot UV',operations[0],'SPOT UV'],['Scodix',operations[1],'SCODIX']]) {
  assert.ok(validateMatch({...source,processType},{...selected,unit:'sheets'},{id:11,name:'SAME UV MACHINE'}).some(error=>error.includes(`operation ${expected}`)));
 }
});
