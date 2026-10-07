import test from 'node:test';
import assert from 'node:assert/strict';
import { errorResponse } from '../src/lib/http.js';
test('structured warning response is actionable but logs never contain secret/token-bearing error objects', async () => {
 const original = console.error;const logs=[];console.error=line=>logs.push(line);
 try {
  const error=Object.assign(new Error('New warning'),{status:409,reasonCode:'save_warning_confirmation_required',requiresConfirmation:true,warnings:['Check qty'],warningConfirmationToken:'private-confirmation-token',config:{headers:{Authorization:'private-api-key'}}});
  const response=errorResponse(error,400);assert.equal(response.status,409);const body=await response.json();assert.equal(body.warningConfirmationToken,'private-confirmation-token');assert.deepEqual(body.warnings,['Check qty']);
  assert.equal(logs.join('').includes('private-'),false);assert.equal(logs.join('').includes('Authorization'),false);
 }finally{console.error=original;}
});
