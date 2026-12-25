import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { transactionMatchesPayload } from '../src/lib/dispatch-rules.mjs';

const actor = { type: 'user', userId: 'reviewer' };
const itemName = 'Clinical Methods in Pediatrics 6/E';
const common = { jobCardNo: 1668, jobCardId: 1769, dispatchOrderId: 2225, partyName: 'CBS PUBLISHERS', itemName, isAdhoc: false };
async function harness({ quantity = 1000, voucherTypeName = 'GST SALE', voucherNumber = '2914/2026-27', challanNo = '2511', mapped = true, mappingError = false } = {}) {
  const row = { _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'manual', sourcePresent: true, sourceFingerprint: 'source',
    version: 1, processingState: 'REVIEW_REQUIRED', jobReference: '1668', serialReference: '3169',
    voucherTypeName, voucherNumber, voucherDate: '2026-12-19', challanNo, quantity, itemName, description: itemName, partyName: common.partyName, amount: quantity * 84.4 };
  const ledger = [[1,1500,'2430','POPL/1573/26-27'],[2,2400,'2439','POPL/1577/26-27'],[3,2400,'2450','POPL/1581/26-27']]
    .map(([id, qty, challan, dn]) => ({ ...common, id, challanNo: challan, dnNo: dn, invoiceNo: '', dispatchType: 'Delivery Note',
      dispatchDate: '2026-12-18', dispatchQty: String(qty), effectiveQty: String(qty), rate: '0', jobValue: '0', isBillable: false }));
  const balance = () => ledger.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0);
  const db = memorySaveDb({ dispatch_lines: [row], dispatch_documents: [{ companyKey: row.companyKey, voucherGuid: row.voucherGuid }] });
  const sent = [], patches = [], audits = [], transactionReads = [];
  let orderQty = 7700;
  const control = { beforeWrite: null, afterWrite: null, beforeVerification: null, afterWriteBalanceRead: null };
  const services = {
    dispatchWritesEnabled: () => true,
    findFmsEntries: async () => [{ id: 18957, jobNo: 1668, jobCardId: 1769, serialNumber: 3169, partyName: common.partyName, itemName, qty: orderQty, date: '01/12/2026' }],
    listDispatchOrders: async () => [{ id: 2225, jobCardNo: 1668, jobCardId: 1769, partyName: common.partyName, itemName, orderQty, pendingQty: Math.max(0, orderQty-balance()) }],
    listDispatchTransactions: async filter => { transactionReads.push(filter); return structuredClone(ledger); },
    getDispatchTransactionById: async id => structuredClone(ledger.find(tx => Number(tx.id) === Number(id))),
    readDispatchItemBalance: async () => {
      const actual = { dispatchedQty: balance(), pendingQty: Math.max(0,7700-balance()) };
      if (sent.length && control.afterWriteBalanceRead) return await control.afterWriteBalanceRead(actual) ?? actual;
      return actual;
    },
    dispatchWriteMode: () => 'legacy-batch',
    recordManualDispatchPayloads: async payloads => {
      if (control.beforeWrite) await control.beforeWrite();
      sent.push(structuredClone(payloads));
      ledger.push(...payloads.map((payload,index) => ({ ...payload, id: 100+ledger.length+index })));
      if (mapped) for (const payload of payloads) for (const id of payload.linkedDnIds || []) ledger.find(tx => tx.id === id).invoiceNo = payload.invoiceNo;
      if (control.afterWrite) await control.afterWrite();
      return { status: 200 };
    },
    patchDispatchTransaction: async (id, patch) => { patches.push({ id, patch }); if (mappingError) throw Error('D/N ownership link mapping is unavailable'); Object.assign(ledger.find(tx => tx.id === id),patch); return {status:200}; },
    verifyDispatchPayloads: async (payloads, options) => {
      if (control.beforeVerification) await control.beforeVerification();
      const verified = payloads.map(payload => ledger.find(tx => transactionMatchesPayload(tx,payload,options))).filter(Boolean);
      return { complete: verified.length === payloads.length, verified: structuredClone(verified), missing: payloads.filter(payload => !ledger.some(tx => transactionMatchesPayload(tx,payload,options))) };
    },
    appendDispatchAudit: async (_db,_line,event) => audits.push(event),
  };
  const app = await applicationModule('src/lib/dispatch-processing.js', services, new Set(['src/lib/dispatch-erp-client.js','src/lib/dispatch-audit.js']));
  const preview = () => app.previewManualDispatchLine(db,row._id,{version:row.version},actor);
  const confirm = summary => app.submitManualDispatchLine(db,row._id,{version:summary.version,summaryToken:summary.token},actor);
  return { row, ledger, db, sent, patches, audits, transactionReads, balance, services, preview, confirm, app, control, setOrderQty: value => { orderQty = value; } };
}

test('preview reads ERP quantities without writing; confirmation records the validated quantity and only then reports success', async () => {
  const h=await harness(), summary=await h.preview();
  assert.equal(summary.canSubmit,true); assert.equal(summary.additionalPhysicalQuantity,1000);
  assert.equal(h.sent.length,0); assert.equal(h.row.attemptId,undefined);
  const result=await h.confirm(summary);
  assert.equal(result.processingState,'POSTED'); assert.equal(h.balance(),7300);
  assert.equal(result.manualSaveSummary.alreadyDispatched,6300);
  assert.equal(result.manualSaveSummary.resultingDispatched,7300);
  assert.ok(h.audits.some(event => event.outcome==='MANUAL_REVIEW_APPROVED'));
  assert.equal(h.sent.length,1);
});

test('final save starts transaction and item-balance readback together after the write', async () => {
  const h = await harness(), summary = await h.preview();
  let release, started, balanceStarted = false;
  const gate = new Promise(resolve => { release = resolve; });
  const verificationStarted = new Promise(resolve => { started = resolve; });
  h.control.beforeVerification = async () => { started(); await gate; };
  h.control.afterWriteBalanceRead = () => { balanceStarted = true; };
  const saving = h.confirm(summary);
  await verificationStarted;
  try { assert.equal(balanceStarted, true, 'The independent balance read must not wait for transaction readback'); }
  finally { release(); await saving; }
  assert.equal(h.row.processingState, 'POSTED');
  assert.equal(h.sent.length, 1);
});

test('a delivery-backed final save avoids a repeated pre-lock probe and still checks fresh evidence under lock', async () => {
  const h = await harness({ quantity: 2400, voucherNumber: '2901/2026-27', challanNo: '2450' });
  const summary = await h.preview();
  h.transactionReads.length = 0;
  const saved = await h.confirm(summary);
  assert.equal(saved.processingState, 'POSTED');
  assert.equal(h.transactionReads.length, 6, 'One job/invoice/challan probe before locking and one fresh probe under lock');
  assert.equal(h.sent.length, 0);
  assert.equal(h.patches.length, 1);
});

test('a failed concurrent balance read keeps the saved transaction unverified and retry never resends it', async () => {
  const h = await harness(), summary = await h.preview();
  h.control.afterWriteBalanceRead = () => { throw Error('Item balance unavailable'); };
  const saved = await h.confirm(summary);
  assert.equal(saved.processingState, 'VERIFICATION_REQUIRED');
  assert.match(saved.lastTechnicalError, /balance unavailable/);
  assert.equal(h.sent.length, 1);
  h.control.afterWriteBalanceRead = null;
  const verified = await h.app.verifyDispatchLine(h.db, h.row._id, { actor });
  assert.equal(verified.processingState, 'POSTED');
  assert.equal(h.sent.length, 1);
});

test('an ERP balance that lags the written transaction gets one fresh read without resending the save', async () => {
  const h = await harness(), summary = await h.preview(), before = h.balance();
  let reads = 0;
  h.control.afterWriteBalanceRead = actual => ++reads === 1 ? { ...actual, dispatchedQty: before } : actual;
  const saved = await h.confirm(summary);
  assert.equal(saved.processingState, 'POSTED');
  assert.equal(reads, 2);
  assert.equal(h.sent.length, 1);
});

test('a persistently wrong item balance stays unverified after one fresh read', async () => {
  const h = await harness(), summary = await h.preview(), before = h.balance();
  let reads = 0;
  h.control.afterWriteBalanceRead = actual => { reads++; return { ...actual, dispatchedQty: before }; };
  const saved = await h.confirm(summary);
  assert.equal(saved.processingState, 'VERIFICATION_REQUIRED');
  assert.equal(reads, 2);
  assert.equal(h.sent.length, 1);
});

test('a timed-out balance read is not retried automatically and remains safe to verify later', async () => {
  const h = await harness(), summary = await h.preview();
  let reads = 0;
  h.control.afterWriteBalanceRead = () => { reads++; throw Object.assign(Error('Item balance timed out'), { code: 'DISPATCH_TIMEOUT' }); };
  const saved = await h.confirm(summary);
  assert.equal(saved.processingState, 'VERIFICATION_REQUIRED');
  assert.equal(reads, 1);
  assert.equal(h.sent.length, 1);
  assert.equal(h.db.state.dispatch_order_locks.length, 0);
  assert.equal(h.db.state.dispatch_documents[0].writeLock, undefined);
  h.control.afterWriteBalanceRead = null;
  assert.equal((await h.app.verifyDispatchLine(h.db, h.row._id, { actor })).processingState, 'POSTED');
  assert.equal(h.sent.length, 1);
});

test('a failed parallel balance read does not release locks while transaction verification is still pending', async () => {
  const h = await harness(), summary = await h.preview();
  let started, release;
  const verificationStarted = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  h.control.beforeVerification = async () => { started(); await gate; };
  h.control.afterWriteBalanceRead = () => { throw Error('Balance connection failed'); };
  const saving = h.confirm(summary);
  await verificationStarted;
  try {
    assert.equal(h.row.processingState, 'POSTING');
    assert.ok(h.db.state.dispatch_order_locks.length > 0);
    assert.ok(h.db.state.dispatch_documents[0].writeLock);
  } finally { release(); await saving; }
  assert.equal(h.row.processingState, 'VERIFICATION_REQUIRED');
  assert.equal(h.db.state.dispatch_order_locks.length, 0);
  assert.equal(h.db.state.dispatch_documents[0].writeLock, undefined);
});

test('a timeout after ERP committed the write is resolved by readback without another submission', async () => {
  const h = await harness(), summary = await h.preview();
  h.control.afterWrite = () => { throw Object.assign(Error('Save acknowledgement timed out'), { unknownOutcome: true, status: 502 }); };
  const saved = await h.confirm(summary);
  assert.equal(saved.processingState, 'POSTED');
  assert.equal(h.sent.length, 1);
  assert.equal(h.balance(), summary.resultingDispatched);
});

test('a timeout before ERP records the write stays uncertain and a repeat save never reposts', async () => {
  const h = await harness(), summary = await h.preview();
  let attempts = 0;
  h.control.beforeWrite = () => { attempts++; throw Object.assign(Error('Save timed out'), { unknownOutcome: true, status: 502 }); };
  const saved = await h.confirm(summary);
  assert.equal(saved.processingState, 'VERIFICATION_REQUIRED');
  const checked = await h.app.submitManualDispatchLine(h.db, h.row._id, { version: h.row.version }, actor);
  assert.equal(checked.processingState, 'VERIFICATION_REQUIRED');
  assert.equal(attempts, 1);
  assert.equal(h.sent.length, 0);
});

test('an explicit ERP rejection releases locks without post-write verification or a second request', async () => {
  const h = await harness(), summary = await h.preview();
  let attempts = 0, verifications = 0;
  h.control.beforeWrite = () => { attempts++; throw Object.assign(Error('ERP rejected this item'), { status: 422, unknownOutcome: false }); };
  h.control.beforeVerification = () => { verifications++; };
  const saved = await h.confirm(summary);
  assert.equal(saved.processingState, 'REVIEW_REQUIRED');
  assert.equal(saved.manualSubmission.status, 'REJECTED');
  assert.equal(attempts, 1);
  assert.equal(verifications, 0);
  assert.equal(h.sent.length, 0);
  assert.equal(h.db.state.dispatch_order_locks.length, 0);
  assert.equal(h.db.state.dispatch_documents[0].writeLock, undefined);
});

test('over-entry remains blocked at submission even if the caller ignores the disabled confirm button', async () => {
  const h=await harness({quantity:1488}), summary=await h.preview();
  assert.equal(summary.canSubmit,false);
  await assert.rejects(h.confirm(summary),/cannot override/);
  assert.equal(h.sent.length,0); assert.equal(h.row.attemptId,undefined); assert.equal(h.db.state.dispatch_order_locks.length,0);
});

test('a saved DN automatically supplies invoice-only billing without adding physical quantity or a second delivery', async () => {
  const h=await harness({quantity:2400,voucherNumber:'2901/2026-27',challanNo:'2450'}), summary=await h.preview();
  assert.equal(summary.mode,'INVOICE_ONLY'); assert.equal(summary.additionalPhysicalQuantity,0);
  const result=await h.confirm(summary);
  assert.equal(result.processingState,'POSTED',result.lastTechnicalError);
  assert.equal(h.balance(),6300); assert.equal(h.sent.length,0); assert.equal(h.patches.length,1);
  assert.equal(h.ledger.length,3);assert.equal(h.ledger.find(tx=>tx.id===3).dispatchType,'Invoice');
  assert.equal(h.ledger.find(tx=>tx.id===3).invoiceNo,'2901/2026-27');
});

test('a saved invoice can receive the missing DN link with one PATCH and no new transaction', async () => {
  const h=await harness({quantity:2400,voucherTypeName:'Delivery Challan',voucherNumber:'POPL/1581/26-27',challanNo:'2450'});
  Object.assign(h.ledger[2],{dispatchType:'Invoice',invoiceNo:'2901/2026-27',dnNo:'',rate:'84.4',jobValue:'202560',isBillable:true});
  const summary=await h.preview(); assert.equal(summary.mode,'LINK_DELIVERY');
  const result=await h.confirm(summary);
  assert.equal(result.processingState,'POSTED'); assert.equal(h.sent.length,0); assert.equal(h.patches.length,1);
  assert.equal(h.ledger.length,3); assert.equal(h.balance(),6300); assert.equal(h.ledger[2].jobValue,'202560');
});

test('stale draft, new transaction, changed order capacity and changed client rules cannot reuse a confirmation snapshot', async () => {
  for (const change of [h=>{h.row.quantity=999;},h=>{h.ledger.push({...h.ledger[0],id:5,challanNo:'NEW',dispatchQty:'1',effectiveQty:'1'});},
    h=>{h.db.state.dispatch_posting_rules=[{_id:'rule',companyKey:'paras',partyName:common.partyName,version:1,active:true,tolerancePercent:2}];},
    h=>{h.setOrderQty(6500);}]) {
    const h=await harness(),summary=await h.preview(); change(h);
    await assert.rejects(h.confirm(summary),/changed|fresh|cannot override/);
    assert.equal(h.sent.length,0);
  }
});

test('a successful billing response without verified DN ownership remains pending, and verification never resends', async () => {
  const h=await harness({quantity:2400,voucherNumber:'2901/2026-27',challanNo:'2450',mapped:false,mappingError:true});
  const result=await h.confirm(await h.preview());
  assert.equal(result.processingState,'VERIFICATION_REQUIRED'); assert.match(result.lastTechnicalError,/mapping is unavailable/);
  const verified=await h.app.verifyDispatchLine(h.db,h.row._id,{actor});
  assert.equal(verified.processingState,'VERIFICATION_REQUIRED'); assert.equal(h.sent.length,0);assert.equal(h.patches.length,1); assert.equal(h.balance(),6300);
});

test('concurrent vouchers for the same allocation cannot both pass their quantity check and write', async () => {
  const h=await harness();
  const other={...h.row,_id:new ObjectId(),voucherGuid:'other',voucherNumber:'2915/2026-27',challanNo:'2512'};
  h.db.state.dispatch_lines.push(other);
  h.db.state.dispatch_documents.push({companyKey:other.companyKey,voucherGuid:other.voucherGuid});
  const firstSummary=await h.preview();
  const secondSummary=await h.app.previewManualDispatchLine(h.db,other._id,{version:1},actor);
  let signalWrite, releaseWrite;
  const started=new Promise(resolve=>{signalWrite=resolve;});
  const gate=new Promise(resolve=>{releaseWrite=resolve;});
  h.control.beforeWrite=async()=>{signalWrite();await gate;};
  const first=h.confirm(firstSummary);
  await started;
  try {
    await assert.rejects(h.app.submitManualDispatchLine(h.db,other._id,{version:1,summaryToken:secondSummary.token},actor),/Another dispatch/);
  } finally {releaseWrite();}
  assert.equal((await first).processingState,'POSTED');
  assert.equal(h.sent.length,1);assert.equal(h.balance(),7300);
});

test('an existing source DN must be verified first; an unlinked bill cannot create physical quantity in its place', async()=>{
  const h=await harness();
  h.db.state.dispatch_lines.push({...h.row,_id:new ObjectId(),voucherGuid:'source-dn',voucherNumber:'POPL/1587/26-27',voucherTypeName:'Delivery Challan'});
  const summary=await h.preview();
  assert.equal(summary.canSubmit,false);
  assert.ok(summary.issues.some(issue=>issue.code==='source_delivery_unverified'));
  await assert.rejects(h.confirm(summary),/Record or reconcile that delivery first/);
  assert.equal(h.sent.length,0);
});

test('existing DN accepts the invoice billing by primary key without another physical entry',async()=>{
  const h=await harness({quantity:2400,voucherNumber:'2901/2026-27',challanNo:'2450',mapped:false});
  const before=structuredClone(h.ledger[2]);
  const saved=await h.confirm(await h.preview());
  assert.equal(saved.processingState,'POSTED');assert.equal(h.balance(),6300);
  assert.deepEqual(h.patches,[{id:3,patch:{dispatchType:'Invoice',invoiceNo:'2901/2026-27',isBillable:true,jobValue:'202560'}}]);
  assert.deepEqual(h.ledger[2],{...before,invoiceNo:'2901/2026-27',dispatchType:'Invoice',isBillable:true,jobValue:'202560'});
  assert.equal(h.sent.length,0);assert.equal(saved.deliveryWrite.physicalId,3);
});

test('charge and accounting rows cannot create physical deliveries through a direct manual call',async()=>{
  for(const role of ['charge_only','accounting_only']){
    const h=await harness();h.row.quantityRole=role;
    await assert.rejects(h.preview(),/cannot add delivery quantity/);
    assert.equal(h.sent.length,0);
  }
});
