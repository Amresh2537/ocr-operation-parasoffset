import { createHash, randomUUID } from 'node:crypto';
import { dispatchSourceReferences } from '../../bridge/dispatch-references.mjs';
import { normalizeStoredDispatchLine } from './dispatch-source-refresh.mjs';
import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { deliveryReferences, deliverySnapshot, planDeliveryReconciliation, sameDeliverySnapshot } from './dispatch-delivery-reconciliation.mjs';
import { nonJobSource, nonJobPolicy } from './dispatch-non-job.mjs';
import { applyStandingInstructions, listStandingInstructions } from './dispatch-standing-instructions.mjs';
import { withPostingOrderLocks } from './dispatch-posting-rules.mjs';
import { receivedAutomationAllowed } from './dispatch-automation-policy.mjs';
import { dispatchPostingProvenance } from './dispatch-payload-contract.mjs';
import { dispatchProgressFrom } from './dispatch-progress.mjs';
import { isInvoiceCharge, invoiceBillingSourceKey, validateSingleItemInvoiceCharges } from './dispatch-invoice-billing.mjs';

const fail = (message, status = 409) => Object.assign(Error(message), { status });
const open = new Set(['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR']);
const done = row => ['POSTED', 'ALREADY_RECORDED'].includes(row.processingState);

export async function deliveryContext(db, line, actor, io, corrections = {}) {
  if (['charge_only', 'accounting_only'].includes(line.quantityRole)) return null;
  const draft = { ...line, overrides: { ...line.overrides, values: { ...line.overrides?.values, ...corrections.values },
    quantitySplits: corrections.quantitySplits ?? line.overrides?.quantitySplits ?? [] } };
  const rules = await listStandingInstructions(db, { companyKey: line.companyKey });
  const raw = nonJobSource(normalizeStoredDispatchLine(draft)), policy = nonJobPolicy(raw, rules);
  const source = policy ? raw : dispatchSourceReferences(normalizeStoredDispatchLine(draft));
  if (!source.itemName && !source.description) return null;
  if (!policy && !/^[1-9]\d*$/.test(String(source.jobReference || ''))) return null;
  const identity = dispatchDocumentIdentity(source);
  if (/return/i.test(source.voucherTypeName || '')) return null;
  const requests = [io.list(policy ? { partyName: source.partyName } : { jobCardNo: source.jobReference })];
  if (identity.invoiceNo) requests.push(io.list({ invoiceNo: identity.invoiceNo }));
  if (identity.transactionKey) requests.push(io.list({ challanNo: identity.transactionKey }));
  const ledger = (await Promise.all(requests)).flat();
  let transactions = [...new Map(ledger.map((tx, index) => [tx.id == null ? `missing:${index}` : String(tx.id), tx])).values()];
  let plan = planDeliveryReconciliation(source, transactions, { nonJob: Boolean(policy) });
  if (!plan) return null;
  // Some service list projections omit billing flags. Resolve the selected
  // identities from primary-key readback before producing a confirmation.
  if (typeof io.get === 'function') {
    const sparse = [...plan.physicals, ...(plan.existingBilling ? [plan.existingBilling] : [])]
      .filter(tx => tx.isBillable == null || tx.isAdhoc == null);
    if (sparse.length) {
      const full = await Promise.all(sparse.map(tx => io.get(tx.id)));
      if (full.some((tx, index) => !tx || String(tx.id) !== String(sparse[index].id))) throw fail('ERP delivery details could not be verified.');
      transactions = transactions.map(tx => full.find(row => String(row.id) === String(tx.id)) || tx);
      plan = planDeliveryReconciliation(source, transactions, { nonJob: Boolean(policy) });
      if (!plan) throw fail('ERP delivery identity changed during readback. Recheck the original document.');
    }
  }
  const block = reason => plan.issues.push({ code: 'delivery_source_review', severity: 'block', reason });
  const sourceBlock = io.sourceBlock(draft);
  if (sourceBlock) block(sourceBlock);
  if (plan.patch && await io.conflicting(db, line)) block('This source document number is reused by another identity. Reconcile it before changing ERP billing.');
  if (source.sourcePresent === false || source.voucherDate < dispatchProgressFrom
    || ['charge_only', 'accounting_only'].includes(source.quantityRole)) block('A current physical source document is required.');
  const localDnEvidence = [];
  const dnNames = plan.physicals.map(tx => tx.dnNo).filter(Boolean);
  if (!identity.delivery && dnNames.length) {
    const [notes, documents] = await Promise.all([
      db.collection('dispatch_lines').find({ companyKey: line.companyKey, voucherNumber: { $in: dnNames }, sourcePresent: true }).toArray(),
      db.collection('dispatch_documents').find({ companyKey: line.companyKey, voucherNumber: { $in: dnNames } }).toArray(),
    ]);
    if (documents.some(doc => doc.isCancelled || ['SOURCE_CANCELLED', 'SOURCE_REMOVED'].includes(doc.documentState)))
      block('The original delivery note is cancelled or removed. Reconcile its existing ERP entry before billing.');
    localDnEvidence.push(...documents.map(doc => [doc.voucherGuid, doc.documentState, Boolean(doc.isCancelled)]));
    for (const note of notes.filter(row => /delivery|^dn$/i.test(row.voucherTypeName || '') && !['charge_only', 'accounting_only'].includes(row.quantityRole))) {
      const normalized = normalizeStoredDispatchLine(note);
      const originalDn = policy ? nonJobSource(normalized) : dispatchSourceReferences(normalized);
      const proof = planDeliveryReconciliation(originalDn, plan.physicals, { nonJob: Boolean(policy) });
      if (!proof) continue;
      localDnEvidence.push([String(note._id), originalDn.quantity, originalDn.rate, originalDn.unit, originalDn.challanNo,
        originalDn.jobReference, originalDn.serialReference, note.sourceFingerprint]);
      if (proof.issues.length || ['SOURCE_CANCELLED', 'SOURCE_REMOVED', 'REJECTED'].includes(note.processingState))
        block('The original D/N quantity or identity does not agree with ERP. Reconcile that delivery before accepting invoice billing.');
    }
  }
  // A split invoice cannot be turned into one inferred billing line.
  const siblings = await db.collection('dispatch_lines').find({ companyKey: line.companyKey, voucherGuid: line.voucherGuid, sourcePresent: true }).toArray();
  if (siblings.some(row => String(row._id) !== String(line._id) && !['charge_only', 'accounting_only'].includes(row.quantityRole))) return null;
  let chargeEvidence = [];
  try { chargeEvidence = validateSingleItemInvoiceCharges(source, siblings); }
  catch (error) { block(error.message); }
  const original = dispatchSourceReferences(normalizeStoredDispatchLine({ ...line, overrides: undefined, linkedInvoiceMatch: undefined }));
  if (!identity.delivery && original.linkedDnNos && !source.linkedDnNos) block('The original delivery-note references cannot be cleared to bypass allocation.');
  const inferred = line.linkedInvoiceMatch;
  if (!identity.delivery && line.sourceFingerprint && inferred?.sourceFingerprint === line.sourceFingerprint && inferred.inferredDnNo
    && deliveryReferences(source.linkedDnNos).join(',') !== deliveryReferences(inferred.inferredDnNo).join(','))
    block('The inferred delivery-note reference changed. Reconcile its source evidence before linking another delivery.');
  const expectedTransactions = plan.evidence.map(tx => plan.patches.find(patch => String(patch.id) === String(tx.id))?.expected || tx);
  const policyPayloads = expectedTransactions.map(tx => ({ ...tx, poNo: source.poNumber || plan.physical.poNo || '' }));
  const instruction = applyStandingInstructions(source, [...policyPayloads, ...(!identity.delivery ? [{ ...policyPayloads[0],
    dispatchType: 'Only for Invoice', dispatchQty: String(source.quantity), effectiveQty: '0',
    rate: source.rate == null ? undefined : String(source.rate).split('/')[0].trim(),
    jobValue: source.invoiceBilling?.jobValue ?? source.amount,
    linkedDnNos: plan.physicals.map(tx => tx.dnNo || tx.challanNo).join(', ') }] : [])], rules);
  plan.issues.push(...instruction.flags);
  // Optional omissions must not leave old DN placeholder financial values on
  // an invoice. Such a policy conflict needs review, not a partial billing PATCH.
  if (plan.patches.some(patch => {
    const index = expectedTransactions.findIndex(tx => String(tx.id) === String(patch.id));
    return Object.keys(patch.patch).some(key => !Object.hasOwn(instruction.payloads[index], key));
  }))
    block('A standing instruction removes a required billing/link field. Resolve the policy conflict before linking.');
  if (plan.issues.length) plan.outcome = 'REVIEW_REQUIRED';
  const summary = { deliveryReconciliation: true, nonJob: Boolean(policy), mode: plan.mode,
    canSubmit: plan.outcome !== 'REVIEW_REQUIRED', documentNumber: identity.documentNumber, challanNo: identity.transactionKey,
    itemName: plan.physical.itemName, sourceBuyer: source.partyName, erpBuyer: plan.physical.partyName,
    job: policy ? null : Number(source.jobReference), serial: source.serialReference || null,
    documentQuantity: Number(source.quantity), orderedQuantity: null, alreadyDispatched: plan.totalQuantity,
    additionalPhysicalQuantity: 0, resultingDispatched: plan.totalQuantity, remainingQuantity: null,
    tolerancePercent: null, allowedQuantity: null, invoiceAmount: identity.delivery ? null : source.invoiceBilling?.jobValue ?? source.amount ?? null,
    linkedDocuments: plan.evidence.map(tx => ({ id: tx.id, dnNo: tx.dnNo, invoiceNo: tx.invoiceNo, challanNo: tx.challanNo,
      quantity: Number(tx.dispatchQty), physicalQuantity: Number(tx.effectiveQty) })), issues: plan.issues, version: Number(line.version || 0) };
  summary.token = createHash('sha256').update(JSON.stringify({ id: String(line._id), version: line.version, actor: actor?.userId,
    source: [source.voucherDate, source.voucherNumber, source.partyName, source.itemName, source.description, source.jobReference,
      source.serialReference, source.challanNo, source.linkedDnNos, source.quantity, source.rate, source.amount, source.invoiceBilling],
    plan, transactions: transactions.map(deliverySnapshot).sort((a, b) => Number(a.id) - Number(b.id)),
    rules: rules.map(rule => [rule.ruleId, rule.version, rule.active]), policy,
    localDnEvidence: localDnEvidence.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))), chargeEvidence })).digest('hex');
  return { source, plan, policy, summary, draft, chargeEvidence };
}

async function authorize(db, line, actor, options) {
  if (['mcp', 'user'].includes(actor?.type) && !actor.userId) throw fail('An authenticated posting action is required.', 403);
  if (options.manualPost) {
    if (actor?.type !== 'user' || !actor.userId) throw fail('Sign in to confirm the delivery summary.', 403);
    if (!options.summaryToken) throw fail('Review and confirm the delivery quantity summary first.');
    return;
  }
  if (options.receivedPushRunId) {
    const run = await db.collection('dispatch_push_runs').findOne({ _id: options.receivedPushKey || 'received-push', runId: options.receivedPushRunId, status: 'BUSY' });
    const target = run?.queue?.[run.cursor];
    if (target?.companyKey !== line.companyKey || target?.voucherGuid !== line.voucherGuid
      || run.actor?.type === 'automatic-received' && !await receivedAutomationAllowed(db, run)) throw fail('The active queue does not authorize this voucher.');
    return;
  }
  if (actor?.type === 'mcp' && actor.userId) return;
  if (line.reportOnly || line.syncMode !== 'LIVE') throw fail('Report-only documents need an explicit authenticated posting action.');
  if (actor?.type === 'automatic-ai-review') throw fail('Use the verified delivery/invoice queue for linking existing deliveries.');
  // Ordinary LIVE processing already has source-owned posting authorization.
}

function lockPayloads(context) {
  return context.plan.physicals.map(tx => context.policy ? { ...tx, _nonJobPolicy: context.policy }
    : { dispatchType: 'Only for Invoice', invoiceNo: `delivery:${tx.id}`, jobCardNo: tx.jobCardNo, itemName: tx.itemName });
}

export async function postDeliveryReconciliation(db, original, actor, options, io) {
  if (done(original)) return original;
  if (original.deliveryWrite) return verifyDeliveryReconciliation(db, original, actor, io);
  const initial = await deliveryContext(db, original, actor, io, options.corrections);
  if (!initial) return null;
  await authorize(db, original, actor, options);
  if (!io.writesEnabled()) throw fail('ERP posting is disabled on this server.', 503);
  if (!open.has(original.processingState) || original.attemptId || original.erpTransactionId) throw fail('Verify the existing ERP attempt before linking.');
  return withPostingOrderLocks(db, original.companyKey, lockPayloads(initial), async () => {
    let line = await db.collection('dispatch_lines').findOne({ _id: original._id });
    if (!line || Number(line.version || 0) !== Number(original.version || 0)) throw fail('This entry changed. Review a fresh summary.');
    const context = await deliveryContext(db, line, actor, io, options.corrections);
    if (!context) throw fail('The delivery match or rule changed. Recheck this entry.');
    const { plan, summary } = context;
    if (options.summaryToken && summary.token !== options.summaryToken) throw fail('The delivery, invoice or rules changed. Review a fresh summary.');
    if (!summary.canSubmit) throw fail(plan.issues.map(issue => issue.reason).join(' '));
    if (plan.patch && await io.conflicting(db, line)) throw fail('This source document number is reused by another identity. Reconcile it first.');
    // Retain a local claim while an outcome is unknown, even after the short
    // lease expires. A second voucher must not issue a competing PATCH.
    const pendingRows = await db.collection('dispatch_lines').find({ companyKey: line.companyKey, _id: { $ne: line._id },
      processingState: { $in: ['POSTING', 'VERIFICATION_REQUIRED'] } }).toArray();
    const ids = new Set(plan.physicals.map(tx => String(tx.id)));
    const pending = pendingRows.find(row => (row.deliveryWrite?.physicalIds || [row.deliveryWrite?.physicalId]).some(id => ids.has(String(id))));
    if (pending) throw fail('A previous request on this delivery is awaiting verification. Verify it before another billing entry.');
    const attemptId = randomUUID();
    const document = await db.collection('dispatch_documents').findOneAndUpdate({ companyKey: line.companyKey, voucherGuid: line.voucherGuid,
      $or: [{ writeLock: { $exists: false } }, { 'writeLock.expiresAt': { $lt: new Date() } }] },
    { $set: { writeLock: { attemptId, expiresAt: new Date(Date.now() + 300000) } } }, { returnDocument: 'after' });
    if (!document) throw fail('This source document is being synced or posted. Wait for the current request.');
    try {
      if (document.isCancelled || document.isOptional && !dispatchDocumentIdentity(context.source).delivery || document.sourcePresent === false)
        throw fail('This source document is cancelled, removed or optional accounting.');
      for (const expected of plan.evidence) if (!sameDeliverySnapshot(await io.get(expected.id), expected))
        throw fail('ERP delivery or billing changed before submission. Review a fresh summary.');
      if (!plan.patch) return io.transition(db, line, { processingState: 'ALREADY_RECORDED', erpTransactionId: plan.physical.id,
        erpTransactions: plan.evidence, existingDispatch: plan.physical, verifiedAt: new Date(), flags: [], lastTechnicalError: '',
        manualSaveSummary: summary, deliveryReconciliation: { mode: plan.mode, evidence: plan.evidence }, proposedPayloads: [],
      }, { actor, outcome: 'ALREADY_RECORDED', transactionId: plan.physical.id, message: 'The same delivery and invoice are already recorded. No quantity or billing was added.', resolved: true });
      const write = { version: 1, physicalId: plan.physical.id, before: plan.evidence, expected: plan.expected, patch: plan.patch, mode: plan.mode,
        physicalIds: plan.physicals.map(tx => tx.id), patches: plan.patches,
        expectedTransactions: plan.evidence.map(tx => plan.patches.find(patch => String(patch.id) === String(tx.id))?.expected || tx),
        chargeEvidence: context.chargeEvidence };
      line = await io.transition(db, line, { processingState: 'POSTING', attemptId, deliveryWrite: write, writeIntentAt: new Date(),
        ...(options.corrections ? { overrides: context.draft.overrides } : {}), manualSaveSummary: summary,
        postingProvenance: dispatchPostingProvenance(line, actor, attemptId), proposedPayloads: [],
      }, { actor, outcome: 'POSTING', attemptId, apiCall: { method: 'PATCH', transactionId: plan.physical.id, patch: plan.patch, plans: plan.patches },
        message: 'Reuse the verified existing delivery; attach billing/reference only. Physical quantity stays unchanged.', resolved: false });
      let response, error, sent = 0;
      for (const patch of plan.patches) {
        try {
          response = await io.patch(patch.id, patch.patch, { idempotencyKey: `${attemptId}:${patch.id}`, auth: 'service' });
          sent++;
        } catch (failure) { error = failure; break; }
      }
      const rejected = !sent && error && !error.unknownOutcome && error.status >= 400 && error.status < 500;
      return finish(db, line, actor, io, { response, error, rejected });
    } finally {
      await db.collection('dispatch_documents').updateOne({ companyKey: original.companyKey, voucherGuid: original.voucherGuid,
        'writeLock.attemptId': attemptId }, { $unset: { writeLock: '' } });
    }
  });
}

async function finish(db, line, actor, io, { response, error, rejected = false } = {}) {
  let saved, verified = [], complete = false;
  if (!rejected) try {
    const expected = line.deliveryWrite.expectedTransactions || line.deliveryWrite.before.map(tx =>
      String(tx.id) === String(line.deliveryWrite.physicalId) ? line.deliveryWrite.expected : tx);
    verified = await Promise.all(expected.map(tx => io.get(tx.id)));
    saved = verified.find(tx => String(tx?.id) === String(line.deliveryWrite.physicalId));
    complete = expected.every((tx, index) => sameDeliverySnapshot(verified[index], tx));
    if (Array.isArray(line.deliveryWrite.chargeEvidence) && line.deliveryWrite.mode === 'INVOICE_ONLY') {
      const rows = await db.collection('dispatch_lines').find({ companyKey: line.companyKey, voucherGuid: line.voucherGuid, sourcePresent: true }).toArray();
      const current = rows.filter(isInvoiceCharge).map(row => JSON.stringify([String(row._id), invoiceBillingSourceKey(row)])).sort();
      if (JSON.stringify(current) !== JSON.stringify(line.deliveryWrite.chargeEvidence)) complete = false;
    }
  } catch (failure) { error ||= failure; }
  const state = complete ? 'POSTED' : rejected ? 'REVIEW_REQUIRED' : 'VERIFICATION_REQUIRED';
  return io.transition(db, line, { processingState: state, erpTransactionId: complete ? saved.id : null,
    erpTransactions: verified.filter(Boolean), verifiedAt: complete ? new Date() : null, lastVerificationAt: new Date(),
    flags: [], erpResponse: response || { error: error?.message },
    lastTechnicalError: complete ? '' : error?.message || 'ERP has not verified the original delivery update. Do not resend it.',
  }, { actor, outcome: state, attemptId: line.attemptId, apiResponse: response || { error: error?.message },
    message: complete ? 'Delivery/invoice link and billing verified; physical quantity unchanged.' : 'Original delivery update needs verification. No additional dispatch or resend.', resolved: complete });
}

export async function verifyDeliveryReconciliation(db, line, actor, io) {
  if (!line.deliveryWrite || !line.attemptId) throw fail('No delivery update exists to verify.');
  if (done(line)) return line;
  const document = await db.collection('dispatch_documents').findOne({ companyKey: line.companyKey, voucherGuid: line.voucherGuid });
  if (new Date(document?.writeLock?.expiresAt || 0) > new Date()) throw fail('The original delivery update is still in progress.');
  return finish(db, line, actor, io);
}
