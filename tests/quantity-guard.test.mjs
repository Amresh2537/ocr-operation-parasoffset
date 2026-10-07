import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingQuantityBlock, storedQuantityBlock } from '../src/lib/quantity-guard.mjs';
import { saveBlock, approvedSaveRows } from '../src/lib/save-eligibility.mjs';
const row={status:'MATCHED',reviewed:true,jobName:'Alyna',jobNumber:778,jobCardNumber:779,selectedOperationId:13732,actualMachineId:11,processType:'DIE CUTTING',quantity:1530};
test('over pending is an explicit warning, not a UI eligibility block',()=>{
 const entry={...row,erpPendingQuantity:{operationId:13732,pendingQty:120},acceptedWarnings:['Completed quantity 1530 exceeds ERP pending quantity 120.']};
 assert.equal(saveBlock(entry),null); assert.equal(approvedSaveRows([entry]).length,1);
 assert.equal(storedQuantityBlock(entry).reason,'Qty 1530, pending 120, excess 1410');
 assert.equal(storedQuantityBlock({...entry,selectedOperationId:13735}),null);
});
test('equal quantities have no excess; zero pending requires confirmation; unknown remains unverified',()=>{
 assert.equal(pendingQuantityBlock(120,120),null);assert.equal(pendingQuantityBlock(1,0).excessQty,1);
 for(const pending of [null,undefined,'',NaN])assert.equal(pendingQuantityBlock(1,pending),null);
 assert.equal(saveBlock({...row,jobNumber:null}).reasonCode,'missing_job_no');
});
