import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { saveStandingInstruction, listStandingInstructions } from '../src/lib/dispatch-standing-instructions.mjs';
import { nonJobSource, nonJobPolicy, planNonJobDispatch, verifyNonJobTransaction } from '../src/lib/dispatch-non-job.mjs';
import { dispatchWirePayload } from '../src/lib/dispatch-payload-contract.mjs';
import { transactionMatchesPayload } from '../src/lib/dispatch-rules.mjs';
const { previewNonJob, postNonJob, verifyNonJob } = await applicationModule('src/lib/dispatch-non-job-service.mjs',
  { receivedAutomationAllowed: async () => false }, new Set(['src/lib/dispatch-automation-policy.mjs']));

const actor = { type: 'user', userId: 'reviewer' };
const client = 'JAI SANTOSHI MATA WASTE PAPERS';
const rule = { companyKey: 'paras', ruleId: 'jai-santoshi-waste-paper-non-job', version: 0, active: true, mode: 'enforced',
  instruction: 'Allow non-job waste-paper invoices without production order quotas.', match: 'all',
  conditions: [{ field: 'partyName', operator: 'equals', value: client }],
  actions: [{ kind: 'non_job_dispatch', partyName: client, itemName: 'Waste Paper' }], note: 'Explicit user instruction' };
const source = { companyKey: 'paras', voucherGuid: 'invoice-131', sourcePresent: true, quantityRole: 'physical_item',
  voucherNumber: '131/2026-27', voucherTypeName: 'GST SALE', voucherDate: '2026-12-20', challanNo: '11345',
  partyName: client, itemName: 'Waste Paper', quantity: 5130, unit: 'kg', rate: '20', amount: 102600,
  jobReference: '', serialReference: '', reportOnly: true, syncMode: 'RECONCILIATION' };

async function harness() {
  const line = { ...source, _id: new ObjectId(), version: 1, processingState: 'REVIEW_REQUIRED',
    overrides: { values: { jobCardNo: '1842', serialReference: '3509', orderId: 1943 } } };
  const db = memorySaveDb({ dispatch_lines: [line], dispatch_documents: [{ companyKey: 'paras', voucherGuid: line.voucherGuid }] });
  await saveStandingInstruction(db, rule, actor);
  const ledger = [], writes = [], events = [];
  const control = { failure: null, incomplete: false };
  const io = {
    list: async query => structuredClone(ledger.filter(tx => Object.entries(query).every(([key,value]) => String(tx[key]) === String(value)))),
    writesEnabled: () => true, conflicting: async () => false, sourceBlock: () => null,
    record: async payloads => {
      writes.push(payloads.map(dispatchWirePayload));
      if (control.failure) throw control.failure;
      ledger.push(...payloads.map(payload => ({ ...dispatchWirePayload(payload), id: ledger.length + 1673 })));
      return { status: 200 };
    },
    verify: async payloads => {
      const verified = control.incomplete ? [] : payloads.map(payload => ledger.find(tx => verifyNonJobTransaction(payload,tx))).filter(Boolean);
      return { complete: verified.length === payloads.length, verified: structuredClone(verified) };
    },
    transition: async (_db,row,change,event) => { Object.assign(line,change,{version:row.version+1}); events.push(event); return line; },
  };
  const preview = () => previewNonJob(db,line,actor,io);
  const confirm = async summary => postNonJob(db,line,actor,{manualPost:true,summaryToken:summary.token},io);
  return { line, db, ledger, writes, events, io, control, preview, confirm };
}

test('non-job instructions require an exact company and source selection, with versioned activation', async () => {
  for (const patch of [{companyKey:'*'}, {conditions:[{target:'payload',field:'partyName',operator:'equals',value:client}]}])
    await assert.rejects(saveStandingInstruction(memorySaveDb(),{...rule,...patch},actor));
  const db=memorySaveDb();
  await saveStandingInstruction(db,{...rule,mode:'guidance',actions:[]},actor);
  assert.equal(nonJobPolicy(source,await listStandingInstructions(db)),null);
  await saveStandingInstruction(db,{...rule,version:1},actor);
  assert.ok(nonJobPolicy(source,await listStandingInstructions(db)));
  await assert.rejects(saveStandingInstruction(db,rule,actor),/latest version/);
});

test('only the exact company, client and item without printed production references qualify', async () => {
  const h=await harness(), rules=await listStandingInstructions(h.db);
  for (const patch of [{companyKey:'other'},{partyName:client+' OTHER'},{itemName:'Waste Paperboard'},{jobReference:'1842'},{serialReference:'3509'}])
    assert.equal(nonJobPolicy({...source,...patch},rules),null);
  assert.ok(nonJobPolicy(nonJobSource(h.line),rules));
  assert.equal(nonJobSource(h.line).jobReference,'');
  assert.equal(h.line.overrides.values.jobCardNo,'1842');
});

test('positive source quantity is used without a production order or quantity cap', async () => {
  const h=await harness(); h.line.quantity=150000;h.line.amount=3000000;
  const summary=await h.preview();
  assert.equal(summary.mode,'NON_JOB_INVOICE');assert.equal(summary.orderedQuantity,null);
  assert.equal(summary.additionalPhysicalQuantity,150000);assert.equal(h.writes.length,0);
  const result=await h.confirm(summary);
  assert.equal(result.processingState,'POSTED');assert.equal(h.writes.length,1);
  const payload=h.writes[0][0];
  assert.equal(payload.isAdhoc,true);assert.equal(payload.jobCardNo,0);
  assert.equal(payload.dispatchQty,'150000');assert.equal(payload.effectiveQty,'150000');
  assert.equal(payload.dispatchOrderId,undefined);assert.equal(payload.jobCardId,undefined);
  assert.equal(payload.jobValue,'3000000');assert.equal(payload._nonJobPolicy,undefined);
  assert.ok(h.events.some(event=>event.outcome==='POSTING'));
});

test('invalid quantity/date, linked documents and production splits remain blocked', async () => {
  const h=await harness(),rules=await listStandingInstructions(h.db);
  for(const patch of [{quantity:0},{quantity:-1},{voucherDate:'2026-02-30'},{voucherNumber:'',challanNo:''},
    {linkedDnNos:'POPL/1/26-27'},{voucherTypeName:'Delivery Note'}, {amount:-10}, {overrides:{quantitySplits:[{quantity:1}]}}]) {
    assert.equal(planNonJobDispatch({...source,...patch},rules,[]).outcome,'REVIEW_REQUIRED',JSON.stringify(patch));
  }
});

test('existing invoice is recognized across challan differences, while conflicting identity or quantity cannot create another', async () => {
  const h=await harness(),rules=await listStandingInstructions(h.db);
  const payload=planNonJobDispatch(source,rules,[]).payloads[0];
  h.ledger.push({...payload,id:1672,challanNo:'OLD-KEY'});
  const summary=await h.preview();assert.equal(summary.mode,'ALREADY_RECORDED');assert.equal(summary.additionalPhysicalQuantity,0);
  assert.equal((await h.confirm(summary)).processingState,'ALREADY_RECORDED');assert.equal(h.writes.length,0);
  for(const patch of [{partyName:'OTHER'},{dispatchQty:'5000'},{effectiveQty:'0'},{isAdhoc:false},{jobCardNo:1842},
    {dispatchDate:'2026-12-19'},{jobValue:'1'},{dispatchOrderId:1}])
    assert.equal(planNonJobDispatch(source,rules,[{...h.ledger[0],...patch}]).outcome,'REVIEW_REQUIRED');
});

test('no posting permission or no confirmation prevents writes, including report-only rows', async () => {
  const h=await harness();
  await assert.rejects(postNonJob(h.db,h.line,{type:'system'},{},h.io),/explicit authenticated/);
  await assert.rejects(postNonJob(h.db,h.line,actor,{manualPost:true},h.io),/summary/);
  await assert.rejects(postNonJob(h.db,h.line,{type:'mcp',userId:'reviewer'},{receivedPushRunId:'invalid'},h.io),/active queue/);
  assert.equal(h.writes.length,0);assert.equal(h.line.reportOnly,true);
});

test('an explicit MCP post or exact active customer queue may process a report-only non-job invoice', async () => {
  for(const queued of [false,true]) {
    const h=await harness(),mcp={type:'mcp',userId:'operator'};
    const options=queued?{receivedPushRunId:'run-1',receivedPushKey:'client-queue'}:{};
    if(queued)h.db.state.dispatch_push_runs=[{_id:'client-queue',runId:'run-1',status:'BUSY',cursor:0,
      actor:mcp,queue:[{companyKey:source.companyKey,voucherGuid:source.voucherGuid}]}];
    const result=await postNonJob(h.db,h.line,queued?{type:'received-push'}:mcp,options,h.io);
    assert.equal(result.processingState,'POSTED');assert.equal(h.writes.length,1);
    assert.equal(transactionMatchesPayload(h.ledger[0],h.writes[0][0],{strictDocument:true}),true);
    assert.equal(h.line.reportOnly,true);assert.equal(h.line.syncMode,'RECONCILIATION');
  }
});

test('ERP readback must prove a non-job invoice with the requested identity, quantities and billing', async () => {
  const h=await harness(),rules=await listStandingInstructions(h.db),payload=planNonJobDispatch(source,rules,[]).payloads[0];
  const saved={...payload,id:1673};assert.equal(verifyNonJobTransaction(payload,saved),true);
  for(const patch of [{id:0},{jobCardNo:'invalid'},{jobCardNo:1842},{jobCardId:1943},{isAdhoc:false},
    {dispatchType:'Delivery Note'},{isBillable:false},{dnNo:'DN1'},{linkedDnNos:'DN1'},{effectiveQty:'0'},{dispatchQty:'9999'},{jobValue:'1'},{rate:'1'},
    {partyName:'OTHER'},{challanNo:'OTHER'},{invoiceNo:'OTHER'},{dispatchDate:'2026-12-19'}])
    assert.equal(verifyNonJobTransaction(payload,{...saved,...patch}),false,JSON.stringify(patch));
});

test('changed ERP history and rule version invalidate a manual confirmation', async () => {
  for(const change of [async h=>{h.line.quantity=5000;},async h=>{await saveStandingInstruction(h.db,{...rule,version:1},actor);},
    async h=>{h.ledger.push({id:1,invoiceNo:source.voucherNumber,partyName:'OTHER'});}]) {
    const h=await harness(),summary=await h.preview();await change(h);
    await assert.rejects(h.confirm(summary),/changed|different/);assert.equal(h.writes.length,0);
  }
});

test('cancelled source and multi-item invoices cannot bypass document allocation', async () => {
  for(const change of [h=>{h.db.state.dispatch_documents[0].isCancelled=true;},
    h=>{h.db.state.dispatch_lines.push({...source,_id:new ObjectId(),itemName:'Other item'});}]) {
    const h=await harness(),summary=await h.preview();change(h);
    await assert.rejects(h.confirm(summary),/cancelled|Multi-item/);assert.equal(h.writes.length,0);
    assert.equal(h.db.state.dispatch_documents[0].writeLock,undefined);
  }
});

test('unknown write outcome can only be verified, never resent', async () => {
  const h=await harness(),summary=await h.preview();h.control.failure=Object.assign(Error('timeout'),{unknownOutcome:true});
  assert.equal((await h.confirm(summary)).processingState,'VERIFICATION_REQUIRED');assert.equal(h.writes.length,1);
  await assert.rejects(postNonJob(h.db,h.line,actor,{manualPost:true,summaryToken:summary.token},h.io),/Verify the existing/);
  assert.equal((await verifyNonJob(h.db,h.line,actor,h.io)).processingState,'VERIFICATION_REQUIRED');assert.equal(h.writes.length,1);
  h.ledger.push({...h.writes[0][0],id:1673});
  assert.equal((await verifyNonJob(h.db,h.line,actor,h.io)).processingState,'POSTED');assert.equal(h.writes.length,1);
});

test('fresh non-job evaluation and manual submit use production application hooks without FMS workarounds', async () => {
  const h=await harness();
  const services={
    getClientAliases:async()=>[], listDispatchTransactions:h.io.list,
    findFmsEntries:async()=>assert.fail('Non-job invoices must not look up a production FMS row'),
    recordDispatchPayloads:h.io.record, verifyDispatchPayloads:h.io.verify,
    dispatchWritesEnabled:()=>true,appendDispatchAudit:async()=>{},
  };
  const app=await applicationModule('src/lib/dispatch-processing.js',services,new Set(['src/lib/dispatch-erp-client.js','src/lib/dispatch-audit.js']));
  const evaluated=await app.evaluateDispatchLine(h.db,h.line._id,{actor,autoPost:false});
  assert.equal(evaluated.processingState,'READY_TO_POST');assert.equal(h.writes.length,0);
  const summary=await app.previewManualDispatchLine(h.db,h.line._id,{version:evaluated.version},actor);
  const result=await app.submitManualDispatchLine(h.db,h.line._id,{version:summary.version,summaryToken:summary.token},actor);
  assert.equal(result.processingState,'POSTED');assert.equal(h.writes.length,1);
});
