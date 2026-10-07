import test from 'node:test';
import assert from 'node:assert/strict';
import { pageOperationEligible, pageOperationUpdate } from '../src/lib/page-operation.mjs';
import { operationSelectionRequired } from '../src/lib/source-operation.mjs';
import { inferOperationFromRules } from '../src/lib/operation-history.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { ObjectId } from 'mongodb';
const fileId='507f1f77bcf86cd799439099';
test('page operation applies only to missing unlocked rows and never grants row approval',async()=>{
 const rows=[{_id:1,fileId:new ObjectId(fileId),page:8,status:'PENDING_REVIEW',sourceOperationMissing:true},{_id:2,status:'MATCHED',sourceOperationMissing:true},{_id:3,status:'SAVED',sourceOperationMissing:true},{_id:4,status:'TRIAL_SAVED',sourceOperationMissing:true},{_id:5,status:'PENDING_REVIEW',sourceOperationMissing:false,processType:'PRINTING'},{_id:6,status:'VERIFICATION_REQUIRED',sourceOperationMissing:true,attemptId:'write'}];
 const updated=[];const services={requireErpSession:async()=>({user:{userId:'reviewer'}}),pdfErpMasterRequest:async()=>({code:200,body:[{operationName:'DIE CUTTING'}]}),database:async()=>({collection:()=>({find:()=>({toArray:async()=>rows}),updateOne:async(q,update)=>{updated.push({q,update});return {modifiedCount:1};}})}),errorResponse:e=>Response.json({error:e.message},{status:400})};
 const {POST}=await applicationModule('src/app/api/entries/page-operation/route.js',services,new Set(['src/lib/mongodb.js','src/lib/erp.js','src/lib/pdf-erp-cache.js','src/lib/http.js']));
 const call=operationName=>POST(new Request('http://mock/page',{method:'POST',body:JSON.stringify({fileId,page:8,operationName,note:'Page source checked'})}));
 assert.equal((await call('CREATE NEW')).status,400);assert.equal(updated.length,0);
 const result=await call('DIE CUTTING');assert.equal(result.status,200);assert.equal((await result.json()).updated,2);
 for(const {update} of updated){assert.equal(update.$set.reviewed,false);assert.equal(operationSelectionRequired(update.$set),true);assert.ok(update.$unset.selectedOperationId!==undefined);}
 assert.equal(pageOperationEligible(rows[3]),false);
});
test('scoped learned context gives suggestions only; different pattern or machine gives none',()=>{
 const source={sourceGroup:'post-press',sourceParty:'Alyna',sourceMachineName:'Bobst',pagePattern:'day/night register'};
 const rule={type:'operation_alias',group:'post-press',party:'alyna',sourceMachine:'bobst',pagePattern:'day/night register',active:true,confirmationCount:1,erp_target:'DIE CUTTING'};
 assert.equal(inferOperationFromRules(source,[rule]).reliable,false);
 for(const change of [{sourceGroup:'binding'},{sourceParty:'Other'},{sourceMachineName:'Other'},{pagePattern:'other'}])assert.equal(inferOperationFromRules({...source,...change},[rule]),null);
 assert.equal(pageOperationUpdate('DIE CUTTING','reviewer','PDF checked').$set.operationConfirmedByReviewer,false);
});
