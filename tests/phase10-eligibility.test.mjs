import test from 'node:test';
import assert from 'node:assert/strict';
import { approvedSaveRows, saveBlock } from '../src/lib/save-eligibility.mjs';
const row={status:'MATCHED',reviewed:true,jobNumber:123,jobCardNumber:269,processType:'PRINTING',selectedOperationId:1,actualMachineId:7};
test('already saved trial row is skipped with reason and approved count zero',()=>{
 const saved={...row,status:'TRIAL_SAVED',trialCompletionId:'trial-1'};
 assert.equal(saveBlock(saved).reasonCode,'already_saved_in_trial');
 assert.equal(approvedSaveRows([saved]).length,0);
 assert.equal(approvedSaveRows([{...row,trialCompletionId:'trial-1'}]).length,0);
});
test('missing both source identity fields blocks even manually matched JC 269',()=>{
 assert.equal(saveBlock({...row,jobNumber:null,jobName:null}).reasonCode,'missing_job_name');
 assert.equal(approvedSaveRows([{...row,jobNumber:null,jobName:'  '}]).length,0);
 assert.equal(saveBlock({...row,jobNumber:null,jobName:'B P Bharat 2 Kind'}).reasonCode,'missing_job_no');
});
test('confirmation, missing card and uncertain writes have distinct reasons',()=>{
 assert.equal(saveBlock({...row,pendingWarnings:['confirm date']}).reasonCode,'needs_confirmation');
 assert.equal(saveBlock({...row,jobCardNumber:null}).reasonCode,'no_job_card');
 assert.equal(saveBlock({...row,attemptId:'attempt'}).reasonCode,'needs_verification');
});
