import { nonJobSource, nonJobPolicy, planNonJobDispatch, nonJobSummary, verifyNonJobTransaction } from './dispatch-non-job.mjs';
import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { listStandingInstructions } from './dispatch-standing-instructions.mjs';
import { withPostingOrderLocks } from './dispatch-posting-rules.mjs';
import { dispatchPostingProvenance, signedDispatchPayload } from './dispatch-payload-contract.mjs';
import { receivedAutomationAllowed } from './dispatch-automation-policy.mjs';
import { dispatchProgressFrom } from './dispatch-progress.mjs';
import { randomUUID } from 'node:crypto';
import { validateSingleItemInvoiceCharges } from './dispatch-invoice-billing.mjs';

const fail = (message, status = 409) => Object.assign(Error(message), { status });
const done = line => ['POSTED','ALREADY_RECORDED'].includes(line.processingState);
export async function nonJobContext(db, line, io, corrections = {}) {
  const draft = { ...line, overrides: { ...line.overrides, values: { ...line.overrides?.values, ...corrections.values }, quantitySplits: corrections.quantitySplits ?? line.overrides?.quantitySplits ?? [] } };
  const source = nonJobSource(draft);
  if (source.jobReference || source.serialReference) return null;
  const rules = await listStandingInstructions(db, { companyKey: source.companyKey });
  if (!nonJobPolicy(source, rules)) return null;
  const identity = dispatchDocumentIdentity(source);
  const requests = [io.list({ partyName: source.partyName }), identity.invoiceNo ? io.list({ invoiceNo: identity.invoiceNo }) : [], identity.transactionKey ? io.list({ challanNo: identity.transactionKey }) : []];
  const ledger = (await Promise.all(requests)).flat();
  const transactions = [...new Map(ledger.map((tx,index) => [tx.id == null ? `missing:${index}` : String(tx.id),tx])).values()];
  const plan = planNonJobDispatch(source, rules, transactions);
  if (!identity.delivery) {
    const siblings = await db.collection('dispatch_lines').find({ companyKey: line.companyKey, voucherGuid: line.voucherGuid, sourcePresent: true }).toArray();
    try { source.invoiceChargeEvidence = validateSingleItemInvoiceCharges(source, siblings); }
    catch (error) { plan.flags.push({ code: 'non_job_invoice_charges', severity: 'block', reason: error.message }); plan.outcome = 'REVIEW_REQUIRED'; }
  }
  const sourceIssue = io.sourceBlock(line);
  if (sourceIssue || line.sourcePresent !== true || line.voucherDate < dispatchProgressFrom
    || ['charge_only', 'accounting_only'].includes(line.quantityRole)) {
    plan.flags.push({ code: 'non_job_source_unavailable', severity: 'block', reason: sourceIssue || 'A current physical source invoice is required.' });
    plan.outcome = 'REVIEW_REQUIRED';
  }
  return { source, plan, transactions, draft };
}
export async function previewNonJob(db, line, actor, io, corrections) {
  const context = await nonJobContext(db,line,io,corrections);
  return context ? nonJobSummary(line,context.source,context.plan,context.transactions,actor) : null;
}
async function authorized(db, line, actor, options) {
  if (options.manualPost && (actor?.type !== 'user' || !actor.userId)) throw fail('A signed-in user is required for manual posting.',403);
  if (options.receivedPushRunId) {
    const run=await db.collection('dispatch_push_runs').findOne({_id:options.receivedPushKey||'received-push',runId:options.receivedPushRunId,status:'BUSY'});
    const selected=run?.queue?.[run.cursor];
    if (selected?.companyKey!==line.companyKey || selected?.voucherGuid!==line.voucherGuid
      || (run.actor?.type==='automatic-received' && !await receivedAutomationAllowed(db,run))) throw fail('The active queue does not authorize this voucher.');
    return;
  }
  if (actor?.type==='mcp' && actor.userId) return;
  if (options.manualPost) return;
  if (line.reportOnly || line.syncMode!=='LIVE') throw fail('Report-only non-job invoices require an explicit authenticated posting action.');
  throw fail('Non-job posting requires an authorized queue or an explicit authenticated posting action.');
}
export async function postNonJob(db, original, actor, options, io) {
  if(done(original))return original;
  const initial=await nonJobContext(db,original,io,options.corrections);
  if(!initial)return null;
  if(!io.writesEnabled())throw fail('ERP posting is disabled on this server.',503);
  await authorized(db,original,actor,options);
  if(options.manualPost && !options.summaryToken)throw fail('Review and confirm the non-job invoice summary before saving.');
  if(original.sourcePresent!==true || original.voucherDate<dispatchProgressFrom || ['charge_only','accounting_only'].includes(original.quantityRole))throw fail('A current physical source invoice is required.');
  if(!['UNPROCESSED','REVIEW_REQUIRED','READY_TO_POST','ERROR'].includes(original.processingState) || original.attemptId || original.erpTransactionId)
    throw fail('Verify the existing ERP attempt before another non-job submission.');
  const keyPayload={isAdhoc:true,jobCardNo:0,partyName:initial.source.partyName,itemName:initial.source.itemName,_nonJobPolicy:initial.plan.policy};
  return withPostingOrderLocks(db,original.companyKey,[keyPayload],async()=>{
    let line=await db.collection('dispatch_lines').findOne({_id:original._id});
    if(!line || Number(line.version||0)!==Number(original.version||0))throw fail('The invoice changed. Refresh before posting.');
    const context=await nonJobContext(db,line,io,options.corrections);
    if(!context)throw fail('The executable non-job rule changed or was disabled. Recheck this invoice.');
    const {source,plan}=context;
    const summary=nonJobSummary(line,source,plan,context.transactions,actor);
    if(options.summaryToken && options.summaryToken!==summary.token)throw fail('The invoice, ERP history or non-job rule changed. Review a fresh summary.');
    if(!summary.canSubmit)throw fail(summary.issues.map(issue=>issue.reason).join(' '));
    if(await io.conflicting(db,line))throw fail('This invoice number is reused by another source identity. Reconcile it first.');
    const sourceBlock=io.sourceBlock(line);if(sourceBlock)throw fail(sourceBlock);
    const siblings=await db.collection('dispatch_lines').find({companyKey:line.companyKey,voucherGuid:line.voucherGuid,sourcePresent:true}).toArray();
    if(siblings.some(row=>String(row._id)!==String(line._id) && !['charge_only','accounting_only'].includes(row.quantityRole)))
      throw fail('Multi-item non-job invoices require explicit verified line allocation before posting.');
    if(plan.outcome==='ALREADY_RECORDED')return io.transition(db,line,{processingState:'ALREADY_RECORDED',erpTransactionId:plan.existingTransaction.id,
      erpTransactions:[plan.existingTransaction],existingDispatch:plan.existingTransaction,verifiedAt:new Date(),flags:[],manualSaveSummary:summary,
      nonJobPolicy:plan.policy,proposedPayloads:[],lastTechnicalError:''},{actor,outcome:'ALREADY_RECORDED',transactionId:plan.existingTransaction.id,message:'Existing non-job invoice verified; no new ERP write.',resolved:true});
    const attemptId=randomUUID();
    const document=await db.collection('dispatch_documents').findOneAndUpdate({companyKey:line.companyKey,voucherGuid:line.voucherGuid,
      $or:[{writeLock:{$exists:false}},{'writeLock.expiresAt':{$lt:new Date()}}]},{$set:{writeLock:{attemptId,expiresAt:new Date(Date.now()+300000)}}},{returnDocument:'after'});
    if(!document)throw fail('This source invoice is being synced or posted. Wait for its current request.');
    try{
      if(document.isCancelled || document.isOptional && !dispatchDocumentIdentity(source).delivery || document.sourcePresent === false)
        throw fail('The source invoice is cancelled, optional or removed. Refresh before posting.');
      const provenance=dispatchPostingProvenance(line,actor,attemptId);
      const payloads=plan.payloads.map(payload=>({...signedDispatchPayload(payload,provenance),_nonJobPolicy:plan.policy}));
      line=await io.transition(db,line,{processingState:'POSTING',attemptId,writeIntentAt:new Date(),nonJobPolicy:plan.policy,nonJobWrite:true,
        ...(options.corrections ? {overrides:context.draft.overrides} : {}),
        proposedPayloads:payloads,writePayloads:payloads,postingProvenance:provenance,manualSaveSummary:summary,
        appliedStandingInstructions:plan.policy.rules,writeVerificationOptions:{strictDocument:true},flags:plan.flags,
      },{actor,outcome:'POSTING',attemptId,apiCall:{payloads},message:'Executable non-job policy: standalone invoice, no production JC/S.No or order quota. Duplicate and source checks verified.',resolved:false});
      let response,error,verification;
      try{response=await io.record(payloads,{idempotencyKey:attemptId});}catch(failure){error=failure;}
      const rejected=error && !error.unknownOutcome && error.status>=400 && error.status<500;
      if(!rejected)try{verification=await io.verify(payloads,{strictDocument:true});}catch(failure){error ||= failure;}
      const complete=verification?.complete===true && verification.verified?.length===payloads.length
        && payloads.every((payload,index)=>verifyNonJobTransaction(payload,verification.verified[index]));
      return io.transition(db,line,{processingState:complete?'POSTED':rejected?'REVIEW_REQUIRED':'VERIFICATION_REQUIRED',
        erpTransactionId:complete?verification.verified[0].id:null,erpTransactions:verification?.verified||[],erpResponse:response||{error:error?.message||'ERP verification required'},
        verifiedAt:complete?new Date():null,lastTechnicalError:complete?'':error?.message||'ERP did not verify this non-job invoice. Do not submit it again.',
      },{actor,outcome:complete?'POSTED':rejected?'REVIEW_REQUIRED':'VERIFICATION_REQUIRED',attemptId,apiResponse:response||{error:error?.message},
        message:complete?'Non-job invoice verified in ERP; no production job/order was used.':'Non-job invoice outcome recorded; verify the original request before any retry.',resolved:complete});
    }finally{await db.collection('dispatch_documents').updateOne({companyKey:original.companyKey,voucherGuid:original.voucherGuid,'writeLock.attemptId':attemptId},{$unset:{writeLock:''}});}
  });
}
export async function verifyNonJob(db,line,actor,io){
  if(!line.attemptId || !line.writePayloads?.length)throw fail('No non-job attempt is available to verify.');
  const document=await db.collection('dispatch_documents').findOne({companyKey:line.companyKey,voucherGuid:line.voucherGuid});
  if(new Date(document?.writeLock?.expiresAt||0)>new Date())throw fail('The original ERP write is still in progress.');
  const verification=await io.verify(line.writePayloads,{strictDocument:true});
  const complete=verification.complete && verification.verified?.length===line.writePayloads.length
    && line.writePayloads.every((payload,index)=>verifyNonJobTransaction(payload,verification.verified[index]));
  return io.transition(db,line,{processingState:complete?'POSTED':'VERIFICATION_REQUIRED',erpTransactions:verification.verified||[],
    erpTransactionId:complete?verification.verified[0].id:null,verifiedAt:complete?new Date():null,lastVerificationAt:new Date(),
    lastTechnicalError:complete?'':'The existing non-job write is still unverified. No resend was made.',
  },{actor,outcome:complete?'POSTED':'VERIFICATION_REQUIRED',attemptId:line.attemptId,apiResponse:verification,message:'Read-only verification of the original non-job request; no resend.',resolved:complete});
}
