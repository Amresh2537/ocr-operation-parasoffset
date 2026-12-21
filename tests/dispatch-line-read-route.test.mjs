import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
const token = 'a'.repeat(64);
const summary = { token, canSubmit: true, mode: 'NEW_INVOICE', issues: [] };

test('HTTP entry read returns saved corrections and recovered challan without modifying immutable source values', async () => {
  const row = { _id: '123456789012345678901234', voucherNumber: '2565/2026-27', jobReference: '9999', serialReference: '2686', challanNo: '', linkedDnNos: '',
    dispatchDocumentNumber: '1971', quantity: 3005, processingState: 'REVIEW_REQUIRED', version: 3,
    overrides: { values: { jobCardNo: '1310', serialReference: '2693', linkedDnNos: 'POPL/1402/26-27' } } };
  const before = structuredClone(row);
  let projection;
  const { GET } = await applicationModule('src/app/api/dispatch/lines/[id]/route.js', {
    canAccessDispatch: async () => true,
    database: async () => ({ collection: () => ({ findOne: async (_filter, options) => { projection = options.projection; return row; } }) }),
    errorResponse: error => Response.json({ error: error.message }, { status: 500 }),
  }, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js', 'src/lib/erp.js', 'src/lib/dispatch-processing.js', 'src/lib/dispatch-invoice-billing.js']));
  const response = await GET(new Request('http://test/api/dispatch/lines/' + row._id), { params: Promise.resolve({ id: row._id }) });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.challanNo, '1971');
  assert.equal(body.jobReference, '1310');
  assert.equal(body.serialReference, '2693');
  assert.equal(body.linkedDnNos, 'POPL/1402/26-27');
  assert.equal(projection.dispatchDocumentNumber, 1);
  assert.equal(projection.attemptId, 1, 'The close action must see existing write attempts');
  assert.deepEqual(row, before);
});

test('manual ERP save passes signed-in identity and current version to the guarded writer', async () => {
  let received;
  const id = '123456789012345678901234';
  const { POST } = await applicationModule('src/app/api/dispatch/lines/[id]/route.js', {
    canAccessDispatch: async () => true,
    erpSession: async () => ({ user: { userId: 'operator' } }), database: async () => ({}),
    previewManualDispatchLine: async () => summary,
    prepareReviewedInvoiceBilling: async (_db, _id, _actor, version) => ({ version }),
    postDispatchLine: async (_db, rowId, options) => {
      received = { rowId, options };
      return { _id: id, version: 5, processingState: 'POSTED', erpTransactionId: 3661 };
    }, errorResponse: error => Response.json({ error: error.message }, { status: 400 }),
  }, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js', 'src/lib/erp.js', 'src/lib/dispatch-processing.js', 'src/lib/dispatch-invoice-billing.js']));
  const response = await POST(new Request('http://test/api/dispatch/lines/' + id, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'save_to_erp', summaryToken: token, version: 4 }) }), { params: Promise.resolve({ id }) });
  assert.equal(response.status, 200);
  assert.equal(received.rowId, id);
  assert.deepEqual(received.options, { actor: { type: 'user', userId: 'operator', phone: undefined }, expectedVersion: 4, manualPost: true, manualQuantitySummary: summary });
  assert.equal((await response.json()).erpTransactionId, 3661);
});

test('explicit manual approval invokes the direct submission workflow with the signed-in actor', async () => {
  const id = '123456789012345678901234';
  let received;
  const { POST } = await applicationModule('src/app/api/dispatch/lines/[id]/route.js', {
    canAccessDispatch: async () => true, erpSession: async () => ({ user: { userId: 'operator' } }), database: async () => ({}),
    previewManualDispatchLine: async () => summary,
    prepareReviewedInvoiceBilling: async (_db, _id, _actor, version) => ({ version }),
    submitManualDispatchLine: async (_db, rowId, input, actor) => {
      received = { rowId, input, actor };
      return { _id: id, version: 7, processingState: 'POSTED', erpTransactionId: 3661 };
    },
    postDispatchLine: async () => assert.fail('Must use the combined approval workflow'),
    errorResponse: error => Response.json({ error: error.message }, { status: 400 }),
  }, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js', 'src/lib/erp.js', 'src/lib/dispatch-processing.js', 'src/lib/dispatch-invoice-billing.js']));
  const response = await POST(new Request('http://test/api/dispatch/lines/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'save_to_erp', summaryToken: token, version: 4, manualApproval: true }) }), { params: Promise.resolve({ id }) });
  assert.equal(response.status, 200);
  assert.equal(received.rowId, id);
  assert.equal(received.input.version, 4);
  assert.equal(received.actor.userId, 'operator');
  assert.equal(received.actor.type, 'user');
});

test('manual submission rejects oversized split drafts before the guarded writer', async () => {
  const id = '123456789012345678901234'; let writes = 0;
  const { POST } = await applicationModule('src/app/api/dispatch/lines/[id]/route.js', {
    canAccessDispatch: async () => true,
    submitManualDispatchLine: async () => { writes++; },
    errorResponse: error => Response.json({ error: error.message }, { status: 400 }),
  }, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js', 'src/lib/erp.js', 'src/lib/dispatch-processing.js', 'src/lib/dispatch-invoice-billing.js']));
  const response = await POST(new Request('http://test', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'save_to_erp', version: 4, manualApproval: true, summaryToken: token,
      corrections: { values: { quantity: '0' }, quantitySplits: Array.from({ length: 51 }, () => ({ orderId: null, quantity: '' })) } }) }), { params: Promise.resolve({ id }) });
  assert.equal(response.status, 400); assert.equal(writes, 0);
});

test('same-customer API confirmation is passed to guarded correction before posting', async () => {
  const id = '123456789012345678901234', calls = [];
  const { POST } = await applicationModule('src/app/api/dispatch/lines/[id]/route.js', {
    canAccessDispatch: async () => true, erpSession: async () => ({ user: { userId: 'operator' } }), database: async () => ({}),
    previewManualDispatchLine: async () => summary,
    prepareReviewedInvoiceBilling: async (_db, _id, _actor, version) => ({ version }),
    saveDispatchOverride: async (_db, _id, input, actor) => {
      calls.push('confirm'); assert.equal(actor.userId, 'operator');
      assert.deepEqual(input.sameCustomer, { orderId: 1506, partyName: 'PACXGEN INTERNATIONAL' });
      assert.equal(input.processWithUpload, false); return { version: 6 };
    },
    postDispatchLine: async (_db, _id, options) => { calls.push('save'); assert.equal(options.expectedVersion, 6); return { processingState: 'POSTED', version: 7 }; },
    errorResponse: error => Response.json({ error: error.message }, { status: 400 }),
  }, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js', 'src/lib/erp.js', 'src/lib/dispatch-processing.js', 'src/lib/dispatch-invoice-billing.js']));
  const response = await POST(new Request('http://test/api/dispatch/lines/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'save_to_erp', summaryToken: token, version: 4, corrections: { values: {}, sameCustomer: { orderId: 1506, partyName: 'PACXGEN INTERNATIONAL' } } }) }), { params: Promise.resolve({ id }) });
  assert.equal(response.status, 200); assert.deepEqual(calls, ['confirm', 'save']);
});

test('manual ERP save without a login cannot invoke the writer', async () => {
  const id = '123456789012345678901234';
  let writes = 0;
  const { POST } = await applicationModule('src/app/api/dispatch/lines/[id]/route.js', {
    canAccessDispatch: async () => true, erpSession: async () => null,
    postDispatchLine: async () => { writes++; },
  }, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js', 'src/lib/erp.js', 'src/lib/dispatch-processing.js', 'src/lib/dispatch-invoice-billing.js']));
  const response = await POST(new Request('http://test/api/dispatch/lines/' + id, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'save_to_erp', summaryToken: token, version: 4 }) }), { params: Promise.resolve({ id }) });
  assert.equal(response.status, 401);
  assert.equal(writes, 0);
});

test('one-click ERP save applies corrections without auto-posting and then posts the corrected version', async () => {
  const id = '123456789012345678901234', calls = [];
  const { POST } = await applicationModule('src/app/api/dispatch/lines/[id]/route.js', {
    canAccessDispatch: async () => true, erpSession: async () => ({ user: { userId: 'operator' } }), database: async () => ({}),
    previewManualDispatchLine: async () => summary,
    prepareReviewedInvoiceBilling: async (_db, _id, _actor, version) => ({ version }),
    saveDispatchOverride: async (_db, rowId, input, actor) => {
      calls.push('correct'); assert.equal(rowId, id); assert.equal(input.version, 4);
      assert.equal(input.processWithUpload, false); assert.equal(input.values.orderId, 1600); assert.equal(actor.userId, 'operator');
      return { version: 6, processingState: 'READY_TO_POST' };
    },
    postDispatchLine: async (_db, rowId, options) => {
      calls.push('post'); assert.equal(rowId, id); assert.equal(options.expectedVersion, 6); assert.equal(options.manualPost, true);
      return { _id: id, version: 8, processingState: 'POSTED', erpTransactionId: 3662 };
    }, errorResponse: error => Response.json({ error: error.message }, { status: 400 }),
  }, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js', 'src/lib/erp.js', 'src/lib/dispatch-processing.js', 'src/lib/dispatch-invoice-billing.js']));
  const response = await POST(new Request('http://test/api/dispatch/lines/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'save_to_erp', summaryToken: token, version: 4, corrections: { values: { orderId: 1600 }, note: 'Verified matching product' } }) }), { params: Promise.resolve({ id }) });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, ['correct', 'post']);
  assert.equal((await response.json()).erpTransactionId, 3662);
});

test('invalid one-click corrections stop before any ERP posting', async () => {
  const id = '123456789012345678901234'; let writes = 0;
  const { POST } = await applicationModule('src/app/api/dispatch/lines/[id]/route.js', {
    canAccessDispatch: async () => true, erpSession: async () => ({ user: { userId: 'operator' } }), database: async () => ({}),
    previewManualDispatchLine: async () => summary,
    prepareReviewedInvoiceBilling: async (_db, _id, _actor, version) => ({ version }),
    saveDispatchOverride: async () => { throw new Error('The job card number was not confirmed by the live ERP.'); },
    postDispatchLine: async () => { writes++; },
    errorResponse: error => Response.json({ error: error.message }, { status: 400 }),
  }, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js', 'src/lib/erp.js', 'src/lib/dispatch-processing.js', 'src/lib/dispatch-invoice-billing.js']));
  const response = await POST(new Request('http://test/api/dispatch/lines/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'save_to_erp', summaryToken: token, version: 4, corrections: { values: { jobCardNo: '9999' } } }) }), { params: Promise.resolve({ id }) });
  assert.equal(response.status, 400);
  assert.equal(writes, 0);
  assert.match((await response.json()).error, /not confirmed/);
});

test('neither save mode can bypass a missing, stale or blocked quantity summary', async () => {
  const id = '123456789012345678901234';
  for (const manualApproval of [false, true]) for (const kind of ['missing','stale','blocked']) {
    let writes=0;
    const { POST } = await applicationModule('src/app/api/dispatch/lines/[id]/route.js', {
      canAccessDispatch: async()=>true, erpSession: async()=>({user:{userId:'operator'}}), database: async()=>({}),
      prepareReviewedInvoiceBilling: async()=>({version:1}),
      previewManualDispatchLine: async()=>({ token: kind==='stale'?'b'.repeat(64):token, canSubmit:kind!=='blocked', issues:[{reason:'Quantity exceeds remaining balance'}] }),
      submitManualDispatchLine: async()=>{writes++;}, postDispatchLine: async()=>{writes++;},
      errorResponse:error=>Response.json({error:error.message},{status:error.status||400}),
    },new Set(['src/lib/mongodb.js','src/lib/mode.js','src/lib/http.js','src/lib/erp.js','src/lib/dispatch-processing.js','src/lib/dispatch-invoice-billing.js']));
    const response=await POST(new Request('http://test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      action:'save_to_erp',version:1,manualApproval,...(kind==='missing'?{}:{summaryToken:token}),
    })}),{params:Promise.resolve({id})});
    assert.equal(response.status,409);assert.equal(writes,0);
  }
});

test('preview returns a blocked summary without invoking an ERP writer', async()=>{
  const id='123456789012345678901234';
  const { POST }=await applicationModule('src/app/api/dispatch/lines/[id]/route.js',{
    canAccessDispatch:async()=>true,erpSession:async()=>({user:{userId:'operator'}}),database:async()=>({}),
    prepareReviewedInvoiceBilling:async()=>({version:2}),
    previewManualDispatchLine:async(_db,_id,input,actor)=>{assert.equal(input.version,2);assert.equal(actor.userId,'operator');return {token,canSubmit:false,additionalPhysicalQuantity:1488,alreadyDispatched:6300,issues:[{reason:'Only 1400 remain'}]};},
    submitManualDispatchLine:async()=>assert.fail('Preview must not post'),
  },new Set(['src/lib/mongodb.js','src/lib/mode.js','src/lib/http.js','src/lib/erp.js','src/lib/dispatch-processing.js','src/lib/dispatch-invoice-billing.js']));
  const response=await POST(new Request('http://test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'preview_manual',manualApproval:true,version:1})}),{params:Promise.resolve({id})});
  assert.equal(response.status,200);assert.equal((await response.json()).summary.canSubmit,false);
});
