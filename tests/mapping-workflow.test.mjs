import test from 'node:test';
import assert from 'node:assert/strict';
import { mappingWorkflow, workflowCounts, workflowGroups, workflowPriority } from '../src/lib/mapping-workflow.mjs';

const approved = { status:'MATCHED', reviewed:true, jobNumber:101, jobCardNumber:102, jobName:'Book', selectedOperationId:10, actualMachineId:7, quantity:100, workDate:'2026-10-01', sourceMachineName:'Printing', operationConfirmedByReviewer:true };

test('verified completion wins over obsolete queue errors and quantity warnings', () => {
 const result = mappingWorkflow({ ...approved, status:'SAVED', completionId:901, saveQueue:{ status:'BLOCKED', result:{ reason:'Old warning' } }, lastValidationError:'Old error', erpPendingQuantity:{ operationId:10, pendingQty:20 } });
 assert.equal(result.key,'saved'); assert.equal(result.action,null);
 assert.match(result.detail,/901/); assert.doesNotMatch(result.detail,/Old/);
});

for (const status of ['PREPARING','QUEUED','RUNNING']) test(`${status} row has no second save action`, () => {
 const result = mappingWorkflow({ ...approved, saveQueue:{ status } });
 assert.equal(result.key,'saving'); assert.equal(result.action,null);
});

for (const status of ['VERIFICATION_REQUIRED','ERP_REJECTED','SENDING']) test(`${status} requires verifying the attempted write`, () => {
 const result = mappingWorkflow({ ...approved, status, attemptId:'attempt' });
 assert.equal(result.key,'verify'); assert.equal(result.action,'verify');
});

test('blocked row exposes its actual queue reason next to its repair action', () => {
 const result = mappingWorkflow({ ...approved, saveQueue:{ status:'BLOCKED', result:{ reason:'Selected Job Card is closed.' } } });
 assert.equal(result.key,'blocked'); assert.equal(result.action,'review');
 assert.equal(result.detail,'Selected Job Card is closed.'); assert.ok(result.next);
});

test('unreviewed automatic match is distinct from an approved row that can save', () => {
 assert.equal(mappingWorkflow({ ...approved, status:'PENDING_REVIEW', reviewed:false, autoReadiness:{ state:'READY' } }).key,'review');
 assert.equal(mappingWorkflow(approved).key,'ready');
 assert.equal(mappingWorkflow(approved).action,'save');
});

test('quantity caution does not falsely block an approved direct save', () => {
 const result = mappingWorkflow({ ...approved, erpPendingQuantity:{ operationId:10, pendingQty:20 }, saveQueue:{ status:'CONFIRMATION_REQUIRED' } });
 assert.equal(result.key,'ready'); assert.equal(result.action,'save');
 assert.match(result.detail,/recorded on direct save/);
});

test('excluded rows do not offer ERP writes', () => {
 for (const status of ['REJECTED','DUPLICATE']) { const result=mappingWorkflow({ ...approved,status }); assert.equal(result.key,'closed'); assert.equal(result.action,null); }
});

test('every row is counted once and sorts into the same status group shown on screen', () => {
 const rows=[{...approved,status:'SAVED',completionId:4731},approved,{...approved,status:'DUPLICATE'},{...approved,saveQueue:{status:'RUNNING'}},{...approved,status:'VERIFICATION_REQUIRED'},{...approved,lastValidationError:'Machine missing'},{...approved,status:'PENDING_REVIEW'}];
 const counts=workflowCounts(rows);
 assert.equal(Object.values(counts).reduce((sum,count)=>sum+count,0),rows.length);
 for (const group of workflowGroups) assert.equal(counts[group.key],1);
 assert.deepEqual(rows.sort((a,b)=>workflowPriority(a)-workflowPriority(b)).map(row=>mappingWorkflow(row).key),workflowGroups.map(group=>group.key));
});
