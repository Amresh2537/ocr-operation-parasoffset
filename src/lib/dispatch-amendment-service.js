import "server-only";
import { ObjectId } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { buildDispatchAmendment, amendmentVerified, amendmentSourceSnapshot, amendmentEqual } from './dispatch-amendment.mjs';
import { evaluateDispatchRules, transactionMatchesPayload } from './dispatch-rules.mjs';
import { dispatchSourcePostingBlock } from './dispatch-review-summary.mjs';
import { dispatchPostingStatus } from './dispatch-posting-status.mjs';
import { planSourceInvoiceBilling } from './dispatch-invoice-billing.mjs';
import { legacyInvoiceRecheck, onlyReviewedBlankChallanConflicts } from './dispatch-recheck-evidence.mjs';
import { listDispatchTransactions, listDispatchOrders, patchDispatchTransaction, dispatchWritesEnabled, checkDispatchDuplicate, getDispatchTransactionById, lookupCandidatesForLine } from './dispatch-erp-client';
import { appendDispatchAudit } from './dispatch-audit';
import { verifyLinkedNotes } from './dispatch-linked-notes';
import { listPostingRules, postingCapacity, withPostingOrderLocks } from './dispatch-posting-rules.mjs';
import { applyStandingInstructions, listStandingInstructions } from './dispatch-standing-instructions.mjs';
import { effectiveDispatchSource } from './dispatch-effective-source.mjs';

const fail = message => Object.assign(new Error(message), { status: 409 });
async function readLine(db, id) {
  if (!/^[a-f\d]{24}$/i.test(String(id))) throw fail('Invalid dispatch line.');
  const line = await db.collection('dispatch_lines').findOne({ _id: new ObjectId(String(id)) });
  if (!line) throw fail('Dispatch line not found.');
  return line;
}
async function transactionsFor(line) {
  const id = line.amendment?.transactionId || line.erpTransactionId;
  if (id) {
    const row = await getDispatchTransactionById(id);
    if (!row) throw fail('The existing ERP transaction was not found by primary key; no replacement may be created.');
    return [row];
  }
  const challanNo = line.amendment?.challanNo || line.sourceBeforeChange?.challanNo || line.challanNo;
  if (!challanNo) throw fail('The original ERP challan is unavailable; manual reconciliation is required.');
  return listDispatchTransactions({ challanNo });
}
export async function previewDispatchAmendment(db, id) {
  const line = await readLine(db, id);
  return freshPreview(db, line);
}
async function freshPreview(db, line) {
  const transactions = await transactionsFor(line);
  const source = effectiveDispatchSource(line);
  const poChanged = transactions.length === 1 && (!amendmentEqual('poNo', transactions[0].poNo, source.poNumber)
    || (line.sourceBeforeChange && !amendmentEqual('poNo', line.sourceBeforeChange.poNumber, source.poNumber)));
  if (poChanged) {
    const blockers = [];
    try {
      await verifyCurrentAmendmentSource(db, line, transactions, { allowPoChange: true });
    } catch (error) {
      blockers.push(String(error.message || error));
    }
    if (!String(source.poNumber || '').trim() || String(source.poNumber).length > 300)
      blockers.push('The corrected PO number must be nonempty and at most 300 characters.');
    // A legacy row can use the current ERP primary key as its PO baseline only
    // after every other current source value has been freshly verified above.
    const candidate = { ...line, poNumber: source.poNumber, sourceBeforeChange: line.sourceBeforeChange || amendmentSourceSnapshot({ ...line, poNumber: transactions[0].poNo }),
      erpTransactionId: line.erpTransactionId ?? transactions[0].id };
    const preview = buildDispatchAmendment(candidate, transactions, { allocationReasons: blockers });
    if (Object.keys(preview.patch).some(field => field !== 'poNo'))
      return buildDispatchAmendment(candidate, transactions, { allocationReasons: [...blockers, 'PO corrections cannot include quantity, billing or other field changes. Review those changes separately.'] });
    return preview;
  }
  const preview = buildDispatchAmendment(line, transactions);
  if (!preview.canApprove) return preview;
  const options = {};
  if ('dispatchQty' in preview.patch && Number(preview.patch.dispatchQty) > Number(preview.baseline.dispatchQty)
    && preview.baseline.isAdhoc !== true && !['Only for Invoice', 'Material Return'].includes(preview.baseline.dispatchType)) {
    options.orders = await listDispatchOrders({ jobCardNo: preview.baseline.jobCardNo });
  }
  if (preview.baseline.dispatchType === 'Only for Invoice' && ('dispatchQty' in preview.patch || 'linkedDnNos' in preview.patch)) {
    options.allocationReasons = [];
    const revised = { ...preview.baseline, ...preview.patch };
    const siblings = await db.collection('dispatch_lines').find({ companyKey: line.companyKey, voucherGuid: line.voucherGuid, sourcePresent: true, _id: { $ne: line._id } }).toArray();
    if (!String(revised.linkedDnNos || '').trim()) options.allocationReasons.push('The invoice must retain verified delivery-note references.');
    else if (siblings.some(row => !['POSTED', 'ALREADY_RECORDED'].includes(row.processingState) || !row.proposedPayloads?.length)) options.allocationReasons.push('Resolve every sibling invoice item before changing its delivery-note allocation.');
    else {
      try {
        await verifyLinkedNotes(db, [...siblings, { ...line, source: undefined, description: '', overrides: undefined,
          itemName: revised.itemName, linkedDnNos: revised.linkedDnNos, proposedPayloads: [revised] }]);
      } catch (error) {
        if (error.code !== 'DISPATCH_REVIEW_HOLD') throw error;
        options.allocationReasons.push(error.message);
      }
    }
  }
  return buildDispatchAmendment(line, transactions, options);
}
async function save(db, line, fields) {
  const result = await db.collection('dispatch_lines').findOneAndUpdate({ _id: line._id, version: line.version },
    { $set: { ...fields, updatedAt: new Date() }, $inc: { version: 1 } }, { returnDocument: 'after' });
  if (!result) throw fail('The source changed in another session. Refresh and review it again.');
  return result;
}
async function withLease(db, id, input, work, { verification = false } = {}) {
  const initial = await readLine(db, id);
  if (initial.version !== input.version) throw fail('This entry changed. Review the latest comparison before approving.');
  const attemptId = randomUUID();
  const locked = await db.collection('dispatch_documents').findOneAndUpdate({ companyKey: initial.companyKey, voucherGuid: initial.voucherGuid,
    $or: [{ writeLock: { $exists: false } }, { 'writeLock.expiresAt': { $lt: new Date() } }] },
  { $set: { writeLock: { attemptId, expiresAt: new Date(Date.now() + 5 * 60_000) } } }, { returnDocument: 'after' });
  if (!locked) throw fail('This voucher is being synced or updated. Refresh and try again.');
  try {
    const line = await readLine(db, id);
    if (line.version !== input.version || (!verification && (!line.sourcePresent || line.processingState !== 'SOURCE_CHANGED_AFTER_POST'
      || locked.isCancelled || (locked.documentState && locked.documentState !== 'RECEIVED')))) throw fail('This voucher changed, was cancelled, or is no longer awaiting amendment review.');
    return await work(line, attemptId);
  } finally {
    await db.collection('dispatch_documents').updateOne({ companyKey: initial.companyKey, voucherGuid: initial.voucherGuid, 'writeLock.attemptId': attemptId }, { $unset: { writeLock: '' } });
  }
}
async function settle(db, line, transactions, actor) {
  const transaction = transactions.find(row => String(row.id) === String(line.amendment.transactionId));
  if (!amendmentVerified(transaction, line.amendment)) return line;
  const sourceChangedAgain = line.sourceFingerprint !== line.amendment.sourceFingerprint || !line.sourcePresent || line.processingState !== 'SOURCE_CHANGED_AFTER_POST';
  const result = await save(db, line, { processingState: sourceChangedAgain ? line.processingState : 'POSTED', amendment: { ...line.amendment, status: 'VERIFIED', verifiedAt: new Date() },
    sourceBeforeChange: sourceChangedAgain ? line.amendment.approvedSource : null, erpTransactionId: transaction.id, erpTransactions: [transaction], existingDispatch: transaction,
    proposedPayloads: [transaction], writePayloads: [transaction], verifiedAt: new Date(), lastTechnicalError: '',
    flags: sourceChangedAgain ? line.flags : (line.flags || []).filter(flag => flag.code !== 'source_changed_after_post') });
  await appendDispatchAudit(db, result, { actor, outcome: result.processingState, apiResponse: { previous: line.amendment.baseline, updated: transaction }, message: 'Approved change verified on the existing ERP transaction; no new entry was created.', resolved: !sourceChangedAgain });
  return result;
}
async function withAmendmentCapacity(db, line, preview, work) {
  const baseline = preview.baseline;
  const increase = Number(preview.patch.dispatchQty) - Number(baseline.dispatchQty);
  if (!(increase > 0) || ['Only for Invoice', 'Material Return'].includes(baseline.dispatchType)) return work([]);
  const findOrder = orders => {
    const matches = orders.filter(order => baseline.dispatchOrderId != null ? String(order.id) === String(baseline.dispatchOrderId)
      : String(order.jobCardNo) === String(baseline.jobCardNo) && String(order.itemName).trim() === String(baseline.itemName).trim());
    if (matches.length !== 1) throw fail('The exact ERP order must be verified before increasing an existing dispatch.');
    return matches[0];
  };
  const order = findOrder(await listDispatchOrders({ jobCardNo: baseline.jobCardNo }));
  return withPostingOrderLocks(db, line.companyKey, [{ dispatchOrderId: order.id, dispatchType: baseline.dispatchType }], async () => {
    const [orders, ledger, rules] = await Promise.all([listDispatchOrders({ jobCardNo: baseline.jobCardNo }),
      listDispatchTransactions({ jobCardNo: baseline.jobCardNo }), listPostingRules(db, { companyKey: line.companyKey })]);
    const audit = postingCapacity(line, findOrder(orders), increase, rules, ledger);
    if (audit.isAdhoc && baseline.isAdhoc !== true) throw fail('The documented ERP update contract cannot enable an excess-quantity override on this existing entry. Reconcile its order before increasing quantity.');
    const fresh = await freshPreview(db, line);
    if (fresh.token !== preview.token) throw fail('ERP data changed while acquiring the order lock. Refresh the amendment.');
    return work([audit]);
  });
}

export async function approveDispatchAmendment(db, id, input, actor, { automaticPolicy } = {}) {
  if (!actor?.userId) throw fail('Sign in to approve dispatch changes.');
  if (input.approved !== true || !String(input.note || '').trim()) throw fail('Explicit approval and a review note are required.');
  if (!dispatchWritesEnabled()) throw fail('ERP updates are disabled on this server.');
  return withLease(db, id, input, async (line, attemptId) => {
    if (actor?.type !== 'mcp' && !automaticPolicy && (line.reportOnly || line.syncMode !== 'LIVE')) throw fail('Report-only vouchers cannot update ERP.');
    const preview = await freshPreview(db, line);
    if (preview.token !== input.token) throw fail('Source or ERP data changed since the comparison was displayed. Refresh and approve the latest values.');
    if (!preview.canApprove) throw fail(preview.reasons.join(' '));
    if (automaticPolicy && (Object.keys(preview.patch).length !== 1 || !Object.hasOwn(preview.patch, 'poNo')))
      throw fail('Only a PO number correction may be applied automatically. Quantity, billing and other changes require review.');
    return withAmendmentCapacity(db, line, preview, async postingRuleAudit => {
    const duplicate = await checkDispatchDuplicate({ challanNo: preview.patch.challanNo || undefined, invoiceNo: preview.baseline.invoiceNo || undefined, dnNo: preview.baseline.dnNo || undefined, excludeId: preview.transactionId });
    if (duplicate?.challanExists || duplicate?.invoiceExists || duplicate?.dnExists) throw fail('Another ERP entry uses this document number; reconcile it first.');
    if (automaticPolicy) {
      const policy = await db.collection('dispatch_settings').findOne({ _id: 'received-automation' });
      if (!policy?.enabled || policy.companyKey !== line.companyKey || policy.companyKey !== automaticPolicy.companyKey || policy.generation !== automaticPolicy.generation)
        throw fail('Automatic source reconciliation has been disabled or its authorization changed.');
    }
    const instructions = applyStandingInstructions(effectiveDispatchSource(line), [{ ...preview.baseline, ...preview.patch }],
      await listStandingInstructions(db, { companyKey: line.companyKey }));
    if (instructions.flags.length) throw fail(instructions.flags.map(flag => flag.reason).join(' '));
    const withheld = Object.keys(preview.patch).filter(field => !Object.hasOwn(instructions.payloads[0], field));
    if (withheld.length) throw fail(`Current standing instructions withhold ${withheld.join(', ')}. Review this amendment before updating ERP.`);
    // Persist exact approved values and the reviewer before any ERP request.
    let current = await save(db, line, { appliedStandingInstructions: instructions.applied, ...(postingRuleAudit.length ? { postingRuleAudit } : {}), amendment: { ...preview, sourceFingerprint: line.sourceFingerprint, approvedSource: amendmentSourceSnapshot(line), status: 'VERIFICATION_REQUIRED', attemptId, approvedBy: actor, approvedAt: new Date(), note: input.note }, lastTechnicalError: '' });
    await appendDispatchAudit(db, current, { actor, outcome: 'AMENDMENT_APPROVED', attemptId,
      apiCall: { endpoint: `/api/dispatch-service/transactions/${preview.transactionId}`, method: 'PATCH', previous: preview.baseline, patch: preview.patch, note: input.note }, message: 'User approved changes to the existing ERP entry.', resolved: false });
    try {
      await patchDispatchTransaction(preview.transactionId, preview.patch, { idempotencyKey: attemptId });
    } catch (error) {
      current = await save(db, current, { lastTechnicalError: `Update outcome needs verification: ${String(error.message).slice(0, 700)}. Do not resend.` });
    }
    let transactions;
    try { transactions = await transactionsFor(current); }
    catch (error) {
      return save(db, current, { lastTechnicalError: `ERP update could not be verified: ${String(error.message).slice(0, 700)}. No automatic retry will be made.` });
    }
    return settle(db, current, transactions, actor);
    });
  });
}
export async function verifyDispatchAmendment(db, id, input, actor) {
  return withLease(db, id, input, async line => {
    if (line.amendment?.status !== 'VERIFICATION_REQUIRED') throw fail('No uncertain amendment is awaiting verification.');
    // GET only. An uncertain PATCH must never be resent by verification.
    return settle(db, line, await transactionsFor(line), actor);
  }, { verification: true });
}

// PO corrections use the same fresh identity, allocation and billing checks as
// read-only reconciliation. Only the PO comparison is relaxed; ERP is untouched.
async function verifyCurrentAmendmentSource(db, line, transactions, { allowPoChange = false } = {}) {
  let source = { ...effectiveDispatchSource(line), invoiceBilling: undefined };
  const sourceBlock = dispatchSourcePostingBlock(source);
  if (sourceBlock) throw fail(sourceBlock);
  if (!source.partyName || !(Number(source.jobReference || source.jobCardNo) > 0))
    throw fail('The current buyer and JOB must be known before clearing a source-change hold.');
  const ids = [...new Set([line.erpTransactionId, ...(line.erpTransactions || []).map(row => row.id)].filter(id => id != null).map(String))];
  // Legacy recognition did not always persist its ERP ID. A fresh single
  // candidate may supply it, but only after all source checks below pass.
  if (ids.length > 1 || transactions.length !== 1 || !/^[1-9]\d*$/.test(String(transactions[0].id))
    || (ids.length === 1 && String(transactions[0].id) !== ids[0]))
    throw fail('A single existing ERP transaction must be identified before rechecking.');
  const tx = transactions[0];
  const [lookup, siblings] = await Promise.all([
    lookupCandidatesForLine(source),
    db.collection('dispatch_lines').find({ companyKey: line.companyKey, voucherGuid: line.voucherGuid,
      sourcePresent: true, _id: { $ne: line._id } }).toArray(),
  ]);
  const billingPlan = planSourceInvoiceBilling([source, ...siblings.map(row => ({ ...effectiveDispatchSource(row), invoiceBilling: undefined }))]);
  source = { ...source, invoiceBilling: billingPlan?.items.find(item => String(item.row._id) === String(line._id))?.billing };
  const candidates = allowPoChange ? transactions.map(row => ({ ...row, poNo: source.poNumber || '' })) : transactions;
  const evaluate = current => {
    const evaluation = evaluateDispatchRules({ source: current, transactions: candidates, orders: lookup.orders || [],
      jobEntries: lookup.jobEntries || [], strictDocument: true, siblingSources: siblings.map(effectiveDispatchSource) });
    if (evaluation.outcome === 'ALREADY_RECORDED') {
      // Order-based recognition returns matched payloads rather than an
      // existingTransaction. Verify that allocation against this same ID.
      const matched = evaluation.payloads?.length === 1
        && transactionMatchesPayload(candidates[0], evaluation.payloads[0], { strictDocument: true }) ? tx : null;
      return { ...evaluation, existingTransaction: evaluation.existingTransaction || matched };
    }
    const recorded = legacyInvoiceRecheck(current, candidates, lookup.jobEntries || []);
    return recorded ? { outcome: 'ALREADY_RECORDED', existingTransaction: recorded, flags: [] } : evaluation;
  };
  const result = evaluate(source);
  if (result.outcome !== 'ALREADY_RECORDED' || String(result.existingTransaction?.id) !== String(tx.id)
    || siblings.some(row => row.quantityRole !== 'charge_only' && evaluate(effectiveDispatchSource(row)).outcome === 'ALREADY_RECORDED'))
    throw fail('The current source does not uniquely match the existing ERP entry. Review the source change; no ERP write was sent.');
  // Recognition rules tolerate historical metadata differences. Clearing a
  // source-change hold additionally requires current date, quantity and value.
  const delivery = /delivery|^dn$/i.test(source.voucherTypeName || '');
  const expectedType = delivery ? 'Delivery Note' : source.linkedDnNos ? 'Only for Invoice' : 'Invoice';
  const expected = { dispatchDate: source.voucherDate, dispatchQty: source.quantity,
    effectiveQty: expectedType === 'Only for Invoice' ? '0' : source.quantity, dispatchType: expectedType };
  if (!allowPoChange && !amendmentEqual('poNo', tx.poNo, source.poNumber))
    throw fail(`ERP PO number differs from the current source (Tally: ${source.poNumber || '(blank)'}; ERP: ${tx.poNo || '(blank)'}). No ERP write was sent.`);
  if (source.linkedDnNos) {
    const refs = value => [...new Set(String(value || '').split(/[,;\s]+/).filter(Boolean))].sort();
    if (JSON.stringify(refs(source.linkedDnNos)) !== JSON.stringify(refs(tx.linkedDnNos || tx.dnNo)))
      throw fail('Linked delivery notes differ from the existing ERP entry. No ERP write was sent.');
  }
  if (!delivery) {
    expected.rate = source.rate;
    // A Tally per-unit suffix is comparable to ERP's numeric rate only
    // when it names the source unit exactly; never infer a rate conversion.
    const rate = String(source.rate ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*\/\s*([a-z][a-z ._-]*)$/i);
    const unit = String(source.unit || source.sourceOriginal?.unit || '').trim().toLowerCase();
    if (rate && unit && rate[2].trim().toLowerCase() === unit) expected.rate = rate[1];
    expected.jobValue = source.invoiceBilling?.jobValue ?? source.amount;
  }
  if (Object.entries(expected).some(([field, value]) => value == null || value === '' || !amendmentEqual(field, tx[field], value)))
    throw fail('ERP date, quantity, dispatch type or billing differs from the current source. Review the existing entry; no ERP write was sent.');
  return { source, tx, result };
}

// Missing historical snapshots must not prevent recognizing an exact current
// ERP match. This path only reads ERP and never authorizes a create or PATCH.
export async function recheckDispatchAmendment(db, id, input, actor) {
  if (!actor?.userId) throw fail('Sign in to recheck this ERP entry.');
  return withLease(db, id, input, async line => {
    if (line.amendment?.status === 'VERIFICATION_REQUIRED' || line.entryEdit?.status === 'VERIFICATION_REQUIRED')
      throw fail('Verify the previous update before rechecking this entry.');
    const { source, tx, result } = await verifyCurrentAmendmentSource(db, line, await transactionsFor(line));
    const saved = await save(db, line, { processingState: 'ALREADY_RECORDED', sourceBeforeChange: null,
      postingStatus: dispatchPostingStatus({ ...line, processingState: 'ALREADY_RECORDED', verifiedAt: new Date() }),
      existingDispatch: tx, erpTransactions: [tx], erpTransactionId: tx.id, proposedPayloads: [tx], writePayloads: [tx],
      invoiceBilling: source.invoiceBilling || null,
      ...(onlyReviewedBlankChallanConflicts(source) ? { tallySheetPendingReconciliation: false,
        sourceReconciliation: { reason: 'Reviewed retained challan verified against current ERP and invoice header.',
          sourceFingerprint: line.sourceFingerprint, sheetSha256: line.tallySheetEvidence?.sha256, at: new Date(), actor } } : {}),
      flags: result.flags || [], ruleResult: 'changed_source_verified_existing_erp', lastTechnicalError: '',
      verifiedAt: new Date(), amendment: { status: 'RECONCILED', verifiedAt: new Date(), verifiedBy: actor, sourceFingerprint: line.sourceFingerprint } });
    await appendDispatchAudit(db, saved, { actor, outcome: 'ALREADY_RECORDED', transactionId: tx.id,
      message: 'Current source verified against the existing ERP transaction. No ERP create or update was sent.', resolved: true });
    return saved;
  });
}
export async function rejectDispatchAmendment(db, id, input, actor) {
  return withLease(db, id, input, async line => {
    if (line.amendment?.status === 'VERIFICATION_REQUIRED') throw fail('Verify the earlier ERP update before rejecting this change.');
    const result = await save(db, line, { processingState: 'REJECTED', amendment: { status: 'REJECTED', rejectedAt: new Date(), rejectedBy: actor, note: input.note, rejectedSource: amendmentSourceSnapshot(line) } });
    await appendDispatchAudit(db, result, { actor, outcome: 'REJECTED', message: `Source amendment rejected; existing ERP entry retained. ${input.note}`, resolved: true });
    return result;
  });
}

// The company posting authorization also covers subsequent original-document
// revisions. Reuse the same primary-key update, source lease and read-back.
export async function reconcileAutomaticDispatchAmendments(db, policy, { limit = 20 } = {}) {
  if (!policy?.enabled || !policy.companyKey || !dispatchWritesEnabled()) return { updated: 0, held: 0, verifying: 0 };
  const rows = await db.collection('dispatch_lines').find({ companyKey: policy.companyKey, sourcePresent: true,
    processingState: 'SOURCE_CHANGED_AFTER_POST', voucherDate: { $gte: '2026-04-01' } }).sort({ updatedAt: 1 }).limit(limit).toArray();
  const totals = { updated: 0, held: 0, verifying: 0 };
  const actor = { type: 'automatic-source-reconciliation', userId: String(policy.enabledBy || 'company-policy') };
  for (const row of rows) {
    try {
      let result;
      if (row.amendment?.status === 'VERIFICATION_REQUIRED') result = await verifyDispatchAmendment(db, row._id, { version: row.version }, actor);
      else {
        const preview = await previewDispatchAmendment(db, row._id);
        if (!preview.canApprove) {
          totals.held++;
          // Keep the precise contract/allocation reason visible; never replace
          // an unsupported edit with a new dispatch.
          await db.collection('dispatch_lines').updateOne({ _id: row._id, version: row.version }, { $set: {
            amendmentBlockers: preview.reasons, amendmentCheckedAt: new Date() } });
          continue;
        }
        result = await approveDispatchAmendment(db, row._id, { version: row.version, token: preview.token,
          approved: true, note: 'PO number corrected after fresh quantity and billing verification under saved company posting authorization.' }, actor, { automaticPolicy: policy });
      }
      if (result.processingState === 'POSTED') totals.updated++;
      else totals.verifying++;
    } catch (error) {
      totals.held++;
      await db.collection('dispatch_lines').updateOne({ _id: row._id, version: row.version }, { $set: {
        amendmentBlockers: [String(error.message || error).slice(0, 1000)], amendmentCheckedAt: new Date() } });
    }
  }
  return totals;
}
