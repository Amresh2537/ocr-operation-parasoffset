import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { saveStandingInstruction } from '../src/lib/dispatch-standing-instructions.mjs';
import { dispatchWirePayload } from '../src/lib/dispatch-payload-contract.mjs';
import { verifyNonJobTransaction } from '../src/lib/dispatch-non-job.mjs';
import { planDeliveryReconciliation, sameDeliverySnapshot } from '../src/lib/dispatch-delivery-reconciliation.mjs';
const { deliveryContext, postDeliveryReconciliation, verifyDeliveryReconciliation } = await applicationModule('src/lib/dispatch-delivery-service.mjs',
  { receivedAutomationAllowed: async () => false }, new Set(['src/lib/dispatch-automation-policy.mjs']));

const actor = { type: 'user', userId: 'reviewer' }, mcp = { type: 'mcp', userId: 'operator' };
const source = { companyKey: 'paras', voucherGuid: 'invoice', voucherNumber: '2918/2026-27', voucherTypeName: 'GST SALE',
  voucherDate: '2026-12-20', partyName: 'OM BOOK INTERNATIONAL', itemName: 'Lakshmi', description: 'Lakshmi',
  quantity: 3085, unit: 'pcs', rate: '20', amount: 61700, jobReference: '927', serialReference: '1970',
  challanNo: '1870', sourcePresent: true, quantityRole: 'physical_item', reportOnly: true, syncMode: 'RECONCILIATION' };
const dn = { id: 1673, challanNo: '1870', dnNo: 'POPL/1588/26-27', invoiceNo: '', dispatchType: 'Delivery Note',
  dispatchDate: '2026-12-18', partyName: source.partyName, itemName: source.itemName, jobCardNo: 927, jobCardId: 1040,
  dispatchOrderId: 2225, serialNumber: 1970, isAdhoc: false, isBillable: false, unit: 'pcs',
  dispatchQty: '3085', effectiveQty: '3085', rate: '0', jobValue: '0' };
const rule = { companyKey: 'paras', ruleId: 'waste-non-job', version: 0, active: true, mode: 'enforced', instruction: 'Non-job waste-paper dispatches.',
  conditions: [], actions: [{ kind: 'non_job_dispatch', partyName: 'JAI SANTOSHI MATA WASTE PAPERS', itemName: 'Waste Paper' }], note: 'User instruction' };

async function harness({ nonJob = false, incoming = {}, saved = {}, ledger: initialLedger } = {}) {
  const line = { ...source, ...(nonJob ? { partyName: rule.actions[0].partyName, itemName: 'Waste Paper', description: 'Waste Paper',
    jobReference: '', serialReference: '', unit: 'kg' } : {}), ...incoming, _id: new ObjectId(), version: 1, processingState: 'REVIEW_REQUIRED' };
  const physical = { ...dn, ...(nonJob ? { partyName: line.partyName, itemName: line.itemName, jobCardNo: 0, jobCardId: null,
    dispatchOrderId: null, serialNumber: null, isAdhoc: true, unit: line.unit } : {}), ...saved };
  const ledger = initialLedger || [physical], writes = [], events = [];
  const db = memorySaveDb({ dispatch_lines: [line], dispatch_documents: [{ companyKey: line.companyKey, voucherGuid: line.voucherGuid }] });
  if (nonJob) await saveStandingInstruction(db, rule, actor);
  const control = { failure: null, afterApply: false, ignored: false, quantityDrift: false, beforePatch: null };
  const io = {
    list: async query => structuredClone(ledger.filter(tx => Object.entries(query).every(([key, value]) => String(tx[key]) === String(value)))),
    get: async id => structuredClone(ledger.find(tx => Number(tx.id) === Number(id))),
    patch: async (id, patch) => {
      writes.push({ id, patch: structuredClone(patch) });
      if (control.beforePatch) await control.beforePatch();
      if (control.failure && !control.afterApply) throw control.failure;
      if (!control.ignored) Object.assign(ledger.find(tx => Number(tx.id) === Number(id)), patch);
      if (control.quantityDrift) ledger.find(tx => Number(tx.id) === Number(id)).effectiveQty = '9999';
      if (control.failure) throw control.failure;
      return { status: 200 };
    },
    sourceBlock: () => null, conflicting: async () => false, writesEnabled: () => true,
    transition: async (_db, row, change, event) => {
      await db.collection('dispatch_lines').updateOne({ _id: row._id, version: row.version }, { $set: change, $inc: { version: 1 } });
      events.push(event); return db.collection('dispatch_lines').findOne({ _id: row._id });
    },
  };
  const context = () => deliveryContext(db,line,actor,io);
  const confirm = summary => postDeliveryReconciliation(db,line,actor,{manualPost:true,summaryToken:summary.token},io);
  return { line, ledger, db, writes, events, io, control, context, confirm };
}

test('same delivery under a different ERP/document key accepts invoice billing with zero new physical quantity', () => {
  const plan = planDeliveryReconciliation({ ...source, challanNo: 'INVOICE-KEY', linkedDnNos: dn.dnNo }, [dn]);
  assert.equal(plan.outcome,'READY_TO_POST');assert.equal(plan.mode,'INVOICE_ONLY');assert.equal(plan.additionalPhysicalQuantity,0);
  assert.deepEqual(plan.patch,{ dispatchType:'Invoice',invoiceNo:source.voucherNumber,isBillable:true,jobValue:'61700',rate:'20' });
  assert.equal(plan.expected.challanNo,'1870');assert.equal(plan.expected.effectiveQty,'3085');
});

test('quantity/rate equality alone never merges different deliveries, clients, products or jobs', () => {
  for(const patch of [{challanNo:'OTHER',dnNo:'OTHER'},{partyName:'OTHER'},{itemName:'Other Lakshmi'},{jobCardNo:928},{serialNumber:1971}])
    assert.equal(planDeliveryReconciliation(source,[{...dn,...patch}]),null,JSON.stringify(patch));
});

test('quantity, units, reused DN, future date and financial-year mismatches remain under review', () => {
  for(const patch of [{dispatchQty:'3000',effectiveQty:'3000'},{effectiveQty:'6170'},{unit:'kg'},
    {dispatchDate:'2026-12-21'},{dispatchDate:'2025-12-18'}, {invoiceNo:'OTHER-INVOICE'}])
    assert.equal(planDeliveryReconciliation(source,[{...dn,...patch}]).outcome,'REVIEW_REQUIRED',JSON.stringify(patch));
  assert.equal(planDeliveryReconciliation(source,[dn,{...dn,id:1674,challanNo:'another-key',dnNo:dn.dnNo}],{}).outcome,'REVIEW_REQUIRED');
  assert.equal(planDeliveryReconciliation({...source,linkedDnNos:dn.dnNo},[dn,{...dn,id:1674,challanNo:'another-key'}]).outcome,'REVIEW_REQUIRED');
  assert.equal(planDeliveryReconciliation({...source,voucherTypeName:'Delivery Challan',voucherNumber:'DIFFERENT'},[dn]).outcome,'REVIEW_REQUIRED');
});

test('legacy invoice-only billing prevents another invoice even when the DN owner field was never saved', () => {
  const billed = { ...dn, id: 1674, dispatchType:'Only for Invoice', effectiveQty:'0', invoiceNo:'OTHER-INVOICE', linkedDnNos:dn.dnNo,
    rate:'20', jobValue:'61700', isBillable:true };
  const plan = planDeliveryReconciliation(source,[dn,billed]);
  assert.equal(plan.outcome,'REVIEW_REQUIRED');assert.match(plan.issues[0].reason,/already bills/);
});

test('an invoice number belonging to a different buyer cannot bill this delivery', () => {
  const plan=planDeliveryReconciliation(source,[dn,{...dn,id:1674,partyName:'OTHER',invoiceNo:source.voucherNumber,dispatchType:'Invoice'}]);
  assert.equal(plan.outcome,'REVIEW_REQUIRED');assert.ok(plan.issues.some(issue=>/another ERP buyer/.test(issue.reason)));
});

test('an explicit year-qualified prior-year DN can be billed later; a reused numeric challan is insufficient',()=>{
  const previous={...dn,dispatchDate:'2026-03-31',dnNo:'POPL/1588/25-26'};
  const invoice={...source,voucherDate:'2026-04-02',linkedDnNos:previous.dnNo};
  assert.equal(planDeliveryReconciliation(invoice,[previous]).outcome,'READY_TO_POST');
  assert.equal(planDeliveryReconciliation({...invoice,linkedDnNos:''},[previous]).outcome,'REVIEW_REQUIRED');
});

test('invoice-first arrival links a later DN without changing invoice value or physical quantity', async () => {
  const h=await harness({ incoming:{voucherTypeName:'Delivery Challan',voucherNumber:dn.dnNo,amount:0},
    saved:{dispatchType:'Invoice',invoiceNo:source.voucherNumber,dnNo:'',rate:'20',jobValue:'61700',isBillable:true} });
  const {summary}=await h.context();assert.equal(summary.mode,'LINK_DELIVERY');
  const result=await h.confirm(summary);
  assert.equal(result.processingState,'POSTED');assert.deepEqual(h.writes[0].patch,{dnNo:dn.dnNo,linkedDnNos:dn.dnNo});
  assert.equal(h.ledger[0].effectiveQty,'3085');assert.equal(h.ledger[0].jobValue,'61700');assert.equal(h.ledger.length,1);
});

test('normal and non-job invoices update the existing delivery by primary key and keep one physical row', async () => {
  for(const nonJob of [false,true]) {
    const h=await harness({nonJob,incoming:{challanNo:'INVOICE-KEY',linkedDnNos:dn.dnNo}});
    const {summary}=await h.context();assert.equal(h.writes.length,0);assert.equal(summary.additionalPhysicalQuantity,0);
    const result=await h.confirm(summary);
    assert.equal(result.processingState,'POSTED');assert.equal(h.writes.length,1);assert.equal(h.ledger.length,1);
    assert.equal(h.ledger[0].dispatchQty,'3085');assert.equal(h.ledger[0].effectiveQty,'3085');assert.equal(h.ledger[0].jobValue,'61700');
    assert.equal(h.ledger[0].invoiceNo,source.voucherNumber);assert.equal(h.ledger[0].dnNo,dn.dnNo);
    assert.equal(h.line.reportOnly,true);
    assert.ok(h.events.some(event=>event.apiCall?.method==='PATCH'));
  }
});

test('another source view of an already billed invoice or delivery causes no ERP write', async () => {
  for(const incoming of [{}, {voucherTypeName:'Delivery Challan',voucherNumber:dn.dnNo}]) {
    const h=await harness({incoming,saved:{dispatchType:'Invoice',invoiceNo:source.voucherNumber,rate:'20',jobValue:'61700',isBillable:true}});
    const {summary}=await h.context();assert.equal(summary.mode,'ALREADY_RECORDED');
    assert.equal((await h.confirm(summary)).processingState,'ALREADY_RECORDED');assert.equal(h.writes.length,0);
  }
});

test('confirmation binds fresh ERP evidence and rule versions; cancelled documents cannot be linked', async () => {
  for(const mutate of [h=>{h.ledger[0].dispatchQty='3000';},h=>{h.ledger[0].invoiceNo='OTHER';},
    async h=>{await saveStandingInstruction(h.db,{...rule,version:1},actor);},h=>{h.db.state.dispatch_documents[0].isCancelled=true;}]) {
    const h=await harness({nonJob:true}),{summary}=await h.context();await mutate(h);
    await assert.rejects(h.confirm(summary),/changed|cancelled|review|Review/);assert.equal(h.writes.length,0);
  }
});

test('posting requires a confirmed user, authenticated MCP action or exact authorized queue', async () => {
  const h=await harness();
  await assert.rejects(postDeliveryReconciliation(h.db,h.line,{type:'system'},{},h.io),/Report-only/);
  await assert.rejects(postDeliveryReconciliation(h.db,h.line,actor,{manualPost:true},h.io),/summary/);
  await assert.rejects(postDeliveryReconciliation(h.db,h.line,mcp,{receivedPushRunId:'wrong'},h.io),/authorize/);
  assert.equal(h.writes.length,0);
  assert.equal((await postDeliveryReconciliation(h.db,h.line,mcp,{},h.io)).processingState,'POSTED');
});

test('a successful response with ignored fields or changed quantities remains unverified; verification never resends', async () => {
  for(const drift of ['ignored','quantityDrift']) {
    const h=await harness(),{summary}=await h.context();h.control[drift]=true;
    const result=await h.confirm(summary);assert.equal(result.processingState,'VERIFICATION_REQUIRED');assert.equal(h.writes.length,1);
    const checked=await verifyDeliveryReconciliation(h.db,result,actor,h.io);
    assert.equal(checked.processingState,'VERIFICATION_REQUIRED');assert.equal(h.writes.length,1);
  }
});

test('unknown PATCH outcomes retain a delivery claim and are verified without replay', async () => {
  const h=await harness(),{summary}=await h.context();h.control.failure=Object.assign(Error('timeout'),{unknownOutcome:true});
  const pending=await h.confirm(summary);assert.equal(pending.processingState,'VERIFICATION_REQUIRED');
  const other={...source,_id:new ObjectId(),voucherGuid:'other',voucherNumber:'2919/2026-27',version:1,processingState:'READY_TO_POST'};
  h.db.state.dispatch_lines.push(other);h.db.state.dispatch_documents.push({companyKey:'paras',voucherGuid:'other'});
  await assert.rejects(postDeliveryReconciliation(h.db,other,mcp,{},h.io),/awaiting verification/);assert.equal(h.writes.length,1);
  Object.assign(h.ledger[0],pending.deliveryWrite.patch);
  assert.equal((await verifyDeliveryReconciliation(h.db,pending,actor,h.io)).processingState,'POSTED');assert.equal(h.writes.length,1);
});

test('timeout after a successful update is resolved from ERP readback without another write', async () => {
  const h=await harness(),{summary}=await h.context();h.control.failure=Object.assign(Error('timeout'),{unknownOutcome:true});h.control.afterApply=true;
  assert.equal((await h.confirm(summary)).processingState,'POSTED');assert.equal(h.writes.length,1);
});

test('concurrent invoices cannot both claim the same delivery', async () => {
  const h=await harness();let started,release;
  const begun=new Promise(resolve=>{started=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  h.control.beforePatch=async()=>{started();await gate;};
  const other={...source,_id:new ObjectId(),voucherGuid:'other',voucherNumber:'2919/2026-27',version:1,processingState:'READY_TO_POST'};
  h.db.state.dispatch_lines.push(other);h.db.state.dispatch_documents.push({companyKey:'paras',voucherGuid:'other'});
  const first=postDeliveryReconciliation(h.db,h.line,mcp,{},h.io);await begun;
  try {await assert.rejects(postDeliveryReconciliation(h.db,other,mcp,{},h.io),/Another dispatch/);} finally {release();}
  assert.equal((await first).processingState,'POSTED');assert.equal(h.writes.length,1);
});

test('application evaluation, manual confirmation, voucher posting and retry use the same reconciliation path', async () => {
  for(const nonJob of [false,true]) {
    const h=await harness({nonJob});
    const services={getClientAliases:async()=>[],listDispatchTransactions:h.io.list,getDispatchTransactionById:h.io.get,
      patchDispatchTransaction:h.io.patch,dispatchWritesEnabled:()=>true,appendDispatchAudit:async()=>{},
      findFmsEntries:async()=>assert.fail('An exact saved delivery must not require another production quota/mapping lookup'),
      recordDispatchPayloads:async()=>assert.fail('Linking must not POST another physical transaction')};
    const app=await applicationModule('src/lib/dispatch-processing.js',services,new Set(['src/lib/dispatch-erp-client.js','src/lib/dispatch-audit.js']));
    const evaluated=await app.evaluateDispatchLine(h.db,h.line._id,{actor,autoPost:false});
    assert.equal(evaluated.processingState,'READY_TO_POST');assert.equal(h.writes.length,0);
    const summary=await app.previewManualDispatchLine(h.db,h.line._id,{version:evaluated.version},actor);
    const result=await app.submitManualDispatchLine(h.db,h.line._id,{version:summary.version,summaryToken:summary.token},actor);
    assert.equal(result.processingState,'POSTED');assert.equal(h.writes.length,1);
    const again=await app.postDispatchLine(h.db,h.line._id,{actor:mcp});assert.equal(again.processingState,'POSTED');assert.equal(h.writes.length,1);
  }
});

test('ERP readback must preserve identity, physical quantity, date and billing fields', () => {
  assert.equal(sameDeliverySnapshot(dn,dn),true);
  for(const patch of [{id:2},{effectiveQty:'0'},{dispatchQty:'1'},{partyName:'OTHER'},{jobCardNo:0},{jobValue:'1'}])
    assert.equal(sameDeliverySnapshot({...dn,...patch},dn),false);
});

test('a new non-job DN posts quantity once, then an invoice with a different key adds billing to that same row', async () => {
  const h=await harness({nonJob:true,ledger:[],incoming:{voucherTypeName:'Delivery Challan',voucherNumber:dn.dnNo}});
  const sent=[];
  const services={getClientAliases:async()=>[],listDispatchTransactions:h.io.list,getDispatchTransactionById:h.io.get,
    patchDispatchTransaction:h.io.patch,dispatchWritesEnabled:()=>true,appendDispatchAudit:async()=>{},
    findFmsEntries:async()=>assert.fail('Non-job documents do not need a production master'),
    recordDispatchPayloads:async payloads=>{sent.push(...payloads.map(dispatchWirePayload));h.ledger.push(...sent.map(payload=>({...payload,id:1673})));return {status:200};},
    verifyDispatchPayloads:async payloads=>{const verified=payloads.map(payload=>h.ledger.find(tx=>verifyNonJobTransaction(payload,tx))).filter(Boolean);return {complete:verified.length===payloads.length,verified};},
  };
  const app=await applicationModule('src/lib/dispatch-processing.js',services,new Set(['src/lib/dispatch-erp-client.js','src/lib/dispatch-audit.js']));
  const dnResult=await app.postDispatchLine(h.db,h.line._id,{actor:mcp});
  assert.equal(dnResult.processingState,'POSTED');assert.equal(sent.length,1);
  assert.equal(sent[0].dispatchType,'Delivery Note');assert.equal(sent[0].rate,undefined);assert.equal(sent[0].jobValue,undefined);
  const invoice={...source,partyName:h.line.partyName,itemName:'Waste Paper',description:'Waste Paper',unit:'kg',jobReference:'',serialReference:'',
    challanNo:'different-invoice-key',linkedDnNos:dn.dnNo,_id:new ObjectId(),version:1,processingState:'UNPROCESSED',voucherGuid:'invoice-new'};
  h.db.state.dispatch_lines.push(invoice);h.db.state.dispatch_documents.push({companyKey:'paras',voucherGuid:invoice.voucherGuid});
  const [result]=await app.postDispatchVoucher(h.db,'paras',invoice.voucherGuid,{actor:mcp});
  assert.equal(result.processingState,'POSTED');assert.equal(sent.length,1);assert.equal(h.writes.length,1);assert.equal(h.ledger.length,1);
  assert.equal(h.ledger[0].effectiveQty,'3085');assert.equal(h.ledger[0].jobValue,'61700');assert.equal(h.ledger[0].invoiceNo,invoice.voucherNumber);
});

test('matching guidance and invoice-only scoped holds still block the linking path',async()=>{
  for(const mode of ['guidance','enforced']){
    const h=await harness();
    await saveStandingInstruction(h.db,{...rule,ruleId:'review-billing',mode,actions:mode==='guidance'?[]:[{kind:'hold',message:'Review invoice billing.'}],
      conditions:[{target:'payload',field:'dispatchType',operator:'equals',value:'Only for Invoice'}]},actor);
    const {summary}=await h.context();assert.equal(summary.canSubmit,false);
    await assert.rejects(h.confirm(summary),/backend|billing/);assert.equal(h.writes.length,0);
  }
});

test('manual corrections cannot clear an active inferred DN reference to bill another delivery',async()=>{
  const h=await harness();h.line.sourceFingerprint='original';h.line.linkedInvoiceMatch={sourceFingerprint:'original',inferredDnNo:'OTHER-DN'};
  h.line.overrides={values:{linkedDnNos:''}};
  const {summary}=await h.context();assert.equal(summary.canSubmit,false);
  await assert.rejects(h.confirm(summary),/inferred delivery-note/);assert.equal(h.writes.length,0);
});

test('original DN quantity conflicts and cancellation cannot hide behind ERP financial placeholders',async()=>{
  for(const change of [{quantity:3000},{processingState:'SOURCE_CANCELLED'}]){
    const h=await harness();
    h.db.state.dispatch_lines.push({...source,_id:new ObjectId(),voucherGuid:'source-dn',voucherNumber:dn.dnNo,voucherTypeName:'Delivery Challan',...change});
    const {summary}=await h.context();assert.equal(summary.canSubmit,false);
    await assert.rejects(h.confirm(summary),/original D\/N|original delivery/);assert.equal(h.writes.length,0);
  }
});

test('DN rates do not identify the delivery and invoice billing uses the source invoice rate',async()=>{
  const h=await harness({saved:{rate:'15'}});
  h.db.state.dispatch_lines.push({...source,_id:new ObjectId(),voucherGuid:'source-dn',voucherNumber:dn.dnNo,voucherTypeName:'Delivery Challan',rate:'12'});
  const {summary}=await h.context();assert.equal(summary.canSubmit,true);
  assert.equal((await h.confirm(summary)).processingState,'POSTED');assert.equal(h.ledger[0].rate,'20');assert.equal(h.ledger[0].effectiveQty,'3085');
  const note=planDeliveryReconciliation({...source,voucherTypeName:'Delivery Challan',voucherNumber:dn.dnNo,rate:'12'},h.ledger);
  assert.equal(note.outcome,'ALREADY_RECORDED');
});

function multiLedger(nonJob=false) {
  return [1000,2085].map((qty,index)=>({...dn,id:1673+index,dnNo:`POPL/${1588+index}/26-27`,challanNo:String(1870+index),
    dispatchQty:String(qty),effectiveQty:String(qty),rate:String(5+index),
    ...(nonJob?{partyName:rule.actions[0].partyName,itemName:'Waste Paper',isAdhoc:true,jobCardNo:0,jobCardId:null,dispatchOrderId:null,serialNumber:null,unit:'kg'}:{})}));
}

test('multiple DNs match by their summed quantity, item and job; rates may differ',async()=>{
  for(const nonJob of [false,true]) {
    const ledger=multiLedger(nonJob);
    const h=await harness({nonJob,ledger,incoming:{linkedDnNos:ledger.map(tx=>tx.dnNo).join(', '),challanNo:'INVOICE-KEY'}});
    const {summary}=await h.context();assert.equal(summary.canSubmit,true);assert.equal(summary.alreadyDispatched,3085);
    assert.equal(summary.additionalPhysicalQuantity,0);assert.equal(summary.linkedDocuments.length,2);
    const result=await h.confirm(summary);assert.equal(result.processingState,'POSTED');assert.equal(h.writes.length,2);assert.equal(h.ledger.length,2);
    assert.equal(h.ledger.reduce((sum,tx)=>sum+Number(tx.effectiveQty),0),3085);
    assert.equal(h.ledger.reduce((sum,tx)=>sum+Number(tx.jobValue),0),61700);
    assert.ok(h.ledger.every(tx=>tx.invoiceNo===source.voucherNumber&&tx.rate==='20'));
    const again={...h.line,_id:new ObjectId(),voucherGuid:'another-view',version:1,processingState:'UNPROCESSED'};
    delete again.attemptId;delete again.deliveryWrite;delete again.erpTransactionId;
    h.db.state.dispatch_lines.push(again);h.db.state.dispatch_documents.push({companyKey:'paras',voucherGuid:again.voucherGuid});
    const verified=await postDeliveryReconciliation(h.db,again,mcp,{},h.io);
    assert.equal(verified.processingState,'ALREADY_RECORDED');assert.equal(h.writes.length,2);
  }
});

test('multiple DNs retain the explicit invoice number when it differs from the voucher number', () => {
  const ledger = multiLedger(), invoiceNo = 'PRINTED-INVOICE-42';
  const incoming = { ...source, invoiceNo, linkedDnNos: ledger.map(tx => tx.dnNo).join(', ') };
  const plan = planDeliveryReconciliation(incoming, ledger);
  assert.equal(plan.outcome, 'READY_TO_POST');
  assert.ok(plan.patches.every(entry => entry.patch.invoiceNo === invoiceNo));
  const posted = ledger.map(tx => ({ ...tx, ...plan.patches.find(entry => entry.id === tx.id).patch }));
  assert.equal(planDeliveryReconciliation(incoming, posted).outcome, 'ALREADY_RECORDED');
  const legacy = { ...dn, id: 900, dnNo: '', linkedDnNos: incoming.linkedDnNos,
    dispatchType: 'Only for Invoice', invoiceNo, effectiveQty: '0', jobValue: '61700', rate: '20', isBillable: true };
  const repair = planDeliveryReconciliation(incoming, [...ledger, legacy]);
  assert.equal(repair.outcome, 'READY_TO_POST');
  assert.ok(repair.patches.every(entry => Object.keys(entry.patch).join(',') === 'invoiceNo' && entry.patch.invoiceNo === invoiceNo));
});

test('missing DNs, wrong sum, overlapping identities and wrong item/job cannot pass aggregate matching',async()=>{
  for(const alter of [rows=>{rows[1].dispatchQty='2000';rows[1].effectiveQty='2000';},rows=>{rows.pop();},
    rows=>{rows[1].itemName='Other item';},rows=>{rows[1].jobCardNo=928;},rows=>{rows[1].serialNumber=1971;},
    rows=>{rows[1].invoiceNo='OTHER-INVOICE';},rows=>{rows.push({...rows[1],id:999});}]) {
    const ledger=multiLedger(),refs=ledger.map(tx=>tx.dnNo).join(', ');alter(ledger);
    const h=await harness({ledger,incoming:{linkedDnNos:refs}}),{summary}=await h.context();
    assert.equal(summary.canSubmit,false);await assert.rejects(h.confirm(summary));assert.equal(h.writes.length,0);
  }
});

test('aggregate billing keeps exact currency totals and repeated reference order cannot bill again',async()=>{
  const ledger=multiLedger().map(tx=>({...tx,dispatchQty:'1',effectiveQty:'1'}));
  const h=await harness({ledger,incoming:{quantity:2,amount:'0.01',rate:'0.005',linkedDnNos:ledger.map(tx=>tx.dnNo).join(', ')}});
  const {summary}=await h.context();assert.equal((await h.confirm(summary)).processingState,'POSTED');
  assert.equal(h.ledger.reduce((sum,tx)=>sum+Number(tx.jobValue),0),0.01);
  const repeated=planDeliveryReconciliation({...h.line,linkedDnNos:ledger.map(tx=>tx.dnNo).reverse().join(', ')},ledger);
  assert.equal(repeated.outcome,'ALREADY_RECORDED');
});

test('a partial aggregate PATCH stays unverified and overlapping invoices cannot touch any claimed DN',async()=>{
  const ledger=multiLedger(),h=await harness({ledger,incoming:{linkedDnNos:ledger.map(tx=>tx.dnNo).join(', ')}});
  const patch=h.io.patch;
  h.io.patch=async(id,values)=>{if(Number(id)===1674){h.writes.push({id,patch:values});throw Object.assign(Error('timeout'),{unknownOutcome:true});}return patch(id,values);};
  const {summary}=await h.context(),result=await h.confirm(summary);assert.equal(result.processingState,'VERIFICATION_REQUIRED');assert.equal(h.writes.length,2);
  assert.equal((await verifyDeliveryReconciliation(h.db,result,actor,h.io)).processingState,'VERIFICATION_REQUIRED');assert.equal(h.writes.length,2);
  const other={...source,_id:new ObjectId(),voucherGuid:'other',voucherNumber:'2919/2026-27',quantity:2085,amount:41700,
    linkedDnNos:ledger[1].dnNo,version:1,processingState:'READY_TO_POST'};
  h.db.state.dispatch_lines.push(other);h.db.state.dispatch_documents.push({companyKey:'paras',voucherGuid:'other'});
  await assert.rejects(postDeliveryReconciliation(h.db,other,mcp,{},h.io),/awaiting verification/);assert.equal(h.writes.length,2);
});

test('legacy aggregate invoice-only billing is retained once while DN ownership is repaired',async()=>{
  const ledger=multiLedger(),refs=ledger.map(tx=>tx.dnNo).join(', ');
  ledger.push({...dn,id:900,challanNo:'BILL-KEY',dnNo:'',linkedDnNos:refs,dispatchType:'Only for Invoice',invoiceNo:source.voucherNumber,
    dispatchQty:'3085',effectiveQty:'0',jobValue:'61700',rate:'20',isBillable:true});
  const h=await harness({ledger,incoming:{linkedDnNos:refs}}),{summary}=await h.context();assert.equal(summary.canSubmit,true);
  assert.equal((await h.confirm(summary)).processingState,'POSTED');
  assert.equal(h.writes.length,2);assert.ok(h.writes.every(write=>Object.keys(write.patch).join(',')==='invoiceNo'));
  assert.equal(h.ledger.reduce((sum,tx)=>sum+Number(tx.effectiveQty),0),3085);
  assert.equal(h.ledger.reduce((sum,tx)=>sum+Number(tx.jobValue),0),61700);
});

test('invoice linking includes verified packing charges and blocks missing or stale allocation',async()=>{
  for(const prepared of [null,'61700','60000']){
    const h=await harness({incoming:{amount:'60000',...(prepared?{invoiceBilling:{jobValue:prepared}}:{})}});
    h.db.state.dispatch_lines.push({...source,_id:new ObjectId(),quantityRole:'charge_only',itemName:'PACKING',quantity:1,amount:'1700'});
    const {summary}=await h.context();assert.equal(summary.canSubmit,prepared==='61700');
    if(summary.canSubmit){assert.equal((await h.confirm(summary)).processingState,'POSTED');assert.equal(h.ledger[0].jobValue,'61700');}
    else {await assert.rejects(h.confirm(summary),/charges|invoice value/);assert.equal(h.writes.length,0);}
  }
});

test('a charge added during a billing request prevents false success and is never corrected by resending',async()=>{
  const h=await harness(),{summary}=await h.context();
  h.control.beforePatch=async()=>{h.db.state.dispatch_lines.push({...source,_id:new ObjectId(),quantityRole:'charge_only',itemName:'PACKING',quantity:1,amount:'100'});};
  const pending=await h.confirm(summary);assert.equal(pending.processingState,'VERIFICATION_REQUIRED');assert.equal(h.writes.length,1);
  assert.equal((await verifyDeliveryReconciliation(h.db,pending,actor,h.io)).processingState,'VERIFICATION_REQUIRED');assert.equal(h.writes.length,1);
});
