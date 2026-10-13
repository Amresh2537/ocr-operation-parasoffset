import test from 'node:test';
import assert from 'node:assert/strict';
import { applyProductionPolicy, eligibleMachines, extractedQuantityWarning, productionShift } from '../src/lib/production-policy.mjs';
import { jobNumberReviewBlock } from '../src/lib/job-number-review.mjs';
import { inferOperationFromHistory } from '../src/lib/operation-history.mjs';
import { rankMachineCandidates } from '../src/lib/machine-matcher.mjs';
import { rankOperationCandidates } from '../src/lib/operation-matcher.mjs';
import { saveBlock } from '../src/lib/save-eligibility.mjs';
import { bulkReviewEligibility } from '../src/lib/bulk-review.mjs';
import { sourceOperationMissing, operationSelectionRequired } from '../src/lib/source-operation.mjs';
import { repairExtractedProcess } from '../src/lib/production-auto-match.js';
import { findErpDuplicate } from '../src/lib/production-duplicate.mjs';

const machines = [{id:1,name:'MANUAL LAMINATION'},{id:12,name:'AUTO LAMINATION'},{id:3,name:'BOBST DIE CUTTING'}];
const numberRow = { reviewed:true,status:'MATCHED',jobNumber:779,jobCardNumber:779,jobCardKey:'card779',selectedOperationId:11,actualMachineId:3,processType:'DIE CUTTING' };
const confirmed = {...numberRow,jobNumberMatchReview:{sourceJobNumber:779,jobCardNumber:779,jobCardKey:'card779',confirmedBy:'reviewer',confirmedAt:'2026-10-03'}};

test('reviewed quantity above immutable PDF baseline is a warning; equal/lower is quiet', () => {
 assert.match(extractedQuantityWarning({quantity:110, originalSource:{quantity:100}})[0], /higher than PDF-extracted quantity 100.*saving is allowed/);
 for(const quantity of [99,100]) assert.deepEqual(extractedQuantityWarning({quantity, originalSource:{quantity:100}}), []);
 assert.deepEqual(extractedQuantityWarning({quantity:110}), []);
 assert.equal(extractedQuantityWarning({quantity:110, extractedQuantity:100}).length, 1);
});
test('number equality is a mandatory flag; approval, machine correction and generic caution are insufficient', () => {
 assert.equal(saveBlock({...numberRow, warningAccepted:true,manualMachineCorrection:true}).reasonCode,'job_number_match_confirmation_required');
 assert.equal(saveBlock(confirmed),null);
 assert.ok(jobNumberReviewBlock({...confirmed,jobNumber:780,jobCardNumber:780}));
 assert.ok(jobNumberReviewBlock(confirmed,{jobCardNumber:779,cardKey:'different-fy'}));
 assert.match(bulkReviewEligibility({...numberRow,status:'PENDING_REVIEW'}), /individual review/);
});
test('manual lamination normalizes to AUTO; manual machines never enter candidates even as learned aliases', () => {
 const source=applyProductionPolicy({processType:'Manual Lamination',sourceMachineName:'Manual lamination machine'});
 assert.equal(source.processType,'AUTO LAMINATION'); assert.equal(source.shift,'Day');
 assert.deepEqual(eligibleMachines(machines,source).map(machine=>machine.id),[12]);
 assert.deepEqual(eligibleMachines(machines).map(machine=>machine.id),[12,3]);
 const result=rankMachineCandidates(machines,'Manual lamination machine',{learnedMachineAliases:[{machineId:1,sourceName:'Manual lamination machine'}]});
 assert.equal(result.autoSelected.id,12); assert.ok(result.suggestions.every(item=>item.machine.id!==1));
 const operation=rankOperationCandidates([{operationId:1,operationName:'MANUAL LAMINATION',machineName:'MANUAL LAMINATION'},{operationId:2,operationName:'LAMINATION',machineName:'AUTO LAMINATION'}],source);
 assert.equal(operation.autoSelected.operationId,2);
});
test('SCODIX aliases target the read-only verified ERP SCODIX and spelling aliases remain extendable', () => {
 const operations=[{operationId:1,operationName:'SCODIX'},{operationId:2,operationName:'SPOT UV'}];
 for(const processType of ['SCODIX','Scodix U.V.','Scodex UV','scodixuv']) assert.equal(rankOperationCandidates(operations,{processType}).autoSelected.operationId,1);
 assert.equal(rankOperationCandidates([{operationId:3,operationName:'DIE CUTTING'}],{processType:'die cuting'}).autoSelected.operationId,3);
});
test('missing shift defaults to Day; written Night is preserved and absent/unsupported indicators default to Day', () => {
 assert.equal(productionShift({rawText:'Bobst | Row: Job 779'}),'Day');
 assert.equal(productionShift({rawText:'Bobst night | Row: 1530'}),'Night');
 assert.equal(productionShift({shift:'Evening'}),'Day');
 assert.equal(repairExtractedProcess({rawText:'Header: press',processType:'PRINTING'}).shift,'Day');
});
const source={_id:'current',fileName:'post press.pdf',sourceGroup:'post-press',sourceParty:'Alyna',jobNumber:779,sourceMachineName:'Bobst',sectionLabel:'A',sourceOperationMissing:true};
const histories = [1,2,3].map(day=>({...source,_id:`prior${day}`,fileId:`run${day}`,workDate:`2026-09-0${day}`,reviewed:true,status:'SAVED',operationName:'DIE CUTTING',operationConfirmedByReviewer:true}));
test('operation history requires three consistent scoped group/page/machine runs; no guessing on conflict', () => {
 assert.equal(inferOperationFromHistory(source,histories).name,'DIE CUTTING');
 assert.equal(inferOperationFromHistory(source,histories.slice(0,2)),null);
 for(const change of [{sourceParty:'Other'},{sourceGroup:'binding'},{sourceMachineName:'Other press'},{sectionLabel:'B'}]) assert.equal(inferOperationFromHistory({...source,...change},histories),null);
 assert.equal(inferOperationFromHistory(source,[...histories,{...histories[0],_id:'conflict',operationName:'FOILING'}]),null);
 assert.equal(operationSelectionRequired({...source,selectedOperationId:11,actualMachineId:3,processType:'DIE CUTTING'}),true);
 assert.equal(operationSelectionRequired({...source,selectedOperationId:11,operationConfirmedByReviewer:true}),false);
});
test('explicitly absent header remains missing despite inferred source process', () => {
 const row=repairExtractedProcess({operationExplicit:false,processType:'DIE CUTTING',sourceMachineName:'Bobst',rawText:'Header: Bobst | Row: Book'});
 assert.equal(row.processType,null); assert.equal(sourceOperationMissing(row),true);
});
test('ERP timestamps on the same production date are duplicates, different dates are allowed', () => {
 const row={jobCardNumber:779,selectedOperationId:11,quantity:1530,workDate:'2026-09-28'};
 assert.ok(findErpDuplicate([{completedQty:1530,workDate:'2026-09-28T00:00:00Z'}],row));
 assert.equal(findErpDuplicate([{completedQty:1530,workDate:'2026-09-29T00:00:00Z'}],row),null);
});

test('unknown production date is flagged conservatively, never silently treated as a safe cross-date completion', () => {
 const row={jobCardNumber:779,selectedOperationId:11,quantity:1530,workDate:'2026-09-28'};
 assert.ok(findErpDuplicate([{completedQty:1530}],row));
});

test('lamination fixed #12 ignores alternative auto machines, #48 and learned overrides',()=>{
 const source={processType:'Manual lamination',sourceMachineName:'MANUAL LAMINATION',learnedOperationAliases:[{sourceKey:'auto lamination',group:'post_press',erpName:'DIE CUTTING'}]};
 assert.deepEqual(eligibleMachines([{id:12,name:'AUTO LAMINATION'},{id:48,name:'MANUAL LAMINATION'},{id:99,name:'AUTO LAMINATION'}],source).map(m=>m.id),[12]);
 const result=rankOperationCandidates([{operationId:1,operationName:'LAMINATION'},{operationId:2,operationName:'DIE CUTTING'}],source);
 assert.equal(result.autoSelected.operationId,1);assert.equal(result.suggestions.some(s=>s.operation.operationId===2),false);
});
test('Spot U.V. now auto-selects distinct client-confirmed SPOT UV',()=>{
 const result=rankOperationCandidates([{operationId:1,operationName:'SCODIX'},{operationId:2,operationName:'SPOT UV'}],{processType:'Spot U.V.'});
 assert.equal(result.autoSelected.operationId,2);
});

test('shift Day default note survives parsing and written night is never overwritten',()=>{
 assert.equal(applyProductionPolicy({rawText:'Register header | Row: qty 10',shift:'Night'}).shiftNote,'Shift defaulted to Day');
 const night=applyProductionPolicy({sourceRow:'Page 8 Night Row 5',rawText:'Bobst'});
 assert.equal(night.shift,'Night');assert.equal(night.shiftDefaultedToDay,false);
 assert.equal(applyProductionPolicy({shift:'Night',shiftConfirmedByReviewer:true}).shift,'Night');
});

test('explicit Corrugation rows on a Folder Gluer page retain their row operation', () => {
 const entry = { operationExplicit: true, processType: 'CORRUGATION', rawText: 'Header: Folder Gluer | Date:12/10/2026 | Section: (2) Job Name: Semona Copper water Jar (Corrugation) | Row: Qty:3240 pcs' };
 assert.equal(repairExtractedProcess(entry).processType, 'CORRUGATION');
 const headerOnly = { operationExplicit: true, processType: 'CORRUGATION', rawText: 'Header: Folder Gluer | Section: Job Name: Cream | Row: Qty:3450 pcs' };
 assert.equal(repairExtractedProcess(headerOnly).processType, 'FOLDER_GLUING');
});
