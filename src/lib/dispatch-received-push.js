import "server-only";
import { randomUUID } from 'node:crypto';
import { dispatchProgressFrom } from './dispatch-progress.mjs';
import { dispatchSourceReferences } from '../../bridge/dispatch-references.mjs';
import { evaluateDispatchLine, postDispatchVoucher, runDispatchMaintenance } from './dispatch-processing';
import { dispatchWritesEnabled } from './dispatch-erp-client';
import { verifyLinkedNotes } from './dispatch-linked-notes';
import { appendDispatchAudit } from './dispatch-audit';
import { receivedAutomationAllowed, receivedAutomationPolicy } from './dispatch-automation-policy.mjs';
import { admitReceivedVouchers, compareReceivedVouchers, queueAdmissionUpdate, prioritizeReceivedVouchers } from './dispatch-queue-admission.mjs';
import { releaseAuthorizedDispatchSources } from './dispatch-source-authorization';
import { prepareAutomaticInvoiceBilling } from './dispatch-invoice-billing';
import { dispatchSourcePostingBlock } from './dispatch-review-summary.mjs';
import { isLegacySheetDelivery } from './dispatch-effective-source.mjs';
import { reconcileAutomaticDispatchAmendments } from './dispatch-amendment-service';
import { runDispatchAiFallback } from './dispatch-ai-fallback';

const OPEN = ['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR'];
const DONE = ['POSTED', 'ALREADY_RECORDED'];
const delivery = value => /delivery|^dn$/i.test(value || '');
const failure = (message, status = 409) => Object.assign(new Error(message), { status });
const runCollection = db => db.collection('dispatch_push_runs');

export function receivedPushSnapshot(run) {
  if (!run) return null;
  const { runId, status, cursor, totals, startedAt, updatedAt, actor, lastResult } = run;
  return { runId, status, processedVouchers: cursor, totalVouchers: run.queueLength ?? run.queue.length, totals, startedAt, updatedAt,
    startedBy: actor?.userId, nextType: run.nextType ?? run.queue?.[cursor]?.voucherTypeName ?? null, lastResult,
    canEnd: status === 'RUNNING' || (status === 'BUSY' && Date.now() - new Date(updatedAt).getTime() > 10 * 60_000) };
}

export async function endReceivedPush(db, runId, actor) {
  const run = await runCollection(db).findOne({ _id: 'received-push', runId });
  if (!run || !receivedPushSnapshot(run).canEnd) throw failure('The current voucher may still be processing. Refresh status; an interrupted step can be ended after ten minutes.');
  const next = { status: 'STOPPED', endedBy: actor.userId, updatedAt: new Date() };
  const result = await runCollection(db).updateOne({ _id: run._id, runId, status: run.status, updatedAt: run.updatedAt }, { $set: next });
  if (!result.modifiedCount) throw failure('The run changed while ending it. Refresh its status.');
  return receivedPushSnapshot({ ...run, ...next });
}

async function recoverLegacyDeliveries(db, scope) {
  const to = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const legacy = await db.collection('dispatch_lines').find({ ...scope, sourcePresent: true, processingState: 'SOURCE_OPTIONAL',
    voucherDate: { $gte: dispatchProgressFrom, $lte: to }, attemptId: { $in: [null] } }).limit(500).toArray();
  for (const row of legacy.filter(isLegacySheetDelivery)) {
    if (row.erpTransactionId) continue;
    await db.collection('dispatch_lines').updateOne({ _id: row._id, version: row.version, processingState: 'SOURCE_OPTIONAL' },
      { $set: { processingState: 'UNPROCESSED', legacyDeliveryRecoveredAt: new Date() }, $inc: { version: 1 } });
    await db.collection('dispatch_documents').updateOne({ companyKey: row.companyKey, voucherGuid: row.voucherGuid, documentState: 'SOURCE_OPTIONAL' },
      { $set: { documentState: 'RECEIVED', legacyDeliveryRecoveredAt: new Date() } });
  }
}

export async function receivedPushPreview(db, { scope = {}, automatic = false } = {}) {
  const to = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const rows = await db.collection('dispatch_lines').find({ ...scope, sourcePresent: true,
    quantityRole: { $nin: ['charge_only', 'accounting_only'] },
    voucherDate: { $gte: dispatchProgressFrom, $lte: to }, processingState: { $in: OPEN },
    $and: [...(scope.$and || []), { $or: [{ attemptId: { $exists: false } }, { attemptId: null }] },
      ...(automatic ? [{ $or: [{ processingState: 'UNPROCESSED' }, { evaluatedAt: { $exists: false } }, { evaluatedAt: { $lt: new Date(Date.now() - 5 * 60_000) } }] }] : [])],
  }, { projection: { companyKey: 1, voucherGuid: 1, voucherTypeName: 1, voucherNumber: 1, voucherDate: 1, sourceAlterId: 1, sourceFingerprint: 1,
    processingState: 1, flags: 1, erpTransactionId: 1, policyRecheckToken: 1 }, maxTimeMS: 10000 }).limit(50001).toArray();
  if (rows.length > 50000) throw failure('The received-data queue is too large for one run. Narrow the source scope before pushing.', 400);
  const groups = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.companyKey, row.voucherGuid]);
    if (!groups.has(key)) groups.set(key, { companyKey: row.companyKey, voucherGuid: row.voucherGuid, voucherTypeName: row.voucherTypeName, voucherNumber: row.voucherNumber, voucherDate: row.voucherDate, lines: [] });
    groups.get(key).lines.push({ id: String(row._id), sourceAlterId: row.sourceAlterId, sourceFingerprint: row.sourceFingerprint || null });
    if (row.policyRecheckToken && !row.erpTransactionId) {
      const group = groups.get(key);
      group.policyRecheckTokens = [...new Set([...(group.policyRecheckTokens || []), row.policyRecheckToken])].sort();
    }
    if (automatic && row.processingState === 'ERROR' && !row.erpTransactionId
      && (row.flags || []).some(flag => flag.severity === 'technical' || flag.code === 'integration_not_configured'))
      groups.get(key).retryableTechnical = true;
  }
  const queue = [...groups.values()].sort(compareReceivedVouchers);
  return { from: dispatchProgressFrom, to, candidates: rows.length, vouchers: queue.length,
    deliveryNotes: queue.filter(row => delivery(row.voucherTypeName)).length, invoices: queue.filter(row => !delivery(row.voucherTypeName)).length,
    writesEnabled: dispatchWritesEnabled(), queue };
}

export async function startReceivedPush(db, actor, { key = 'received-push', scope = {}, automatic = false } = {}) {
  if (!dispatchWritesEnabled()) throw failure('ERP posting is disabled on this server. Enable DISPATCH_WRITE_ENABLED before starting a push.', 503);
  const previous = await runCollection(db).findOne({ _id: key });
  if (previous?.status === 'BUSY' || (previous?.status === 'RUNNING' && !automatic)) return receivedPushSnapshot(previous);
  await recoverLegacyDeliveries(db, scope);
  const preview = await receivedPushPreview(db, { scope, automatic });
  if (previous?.status === 'RUNNING') {
    // Receive new vouchers from any source without waiting for an older
    // history snapshot to finish. Never change a claimed/in-flight voucher,
    // or requeue the completed prefix. DNs still precede pending invoices.
    const admission = admitReceivedVouchers(previous, preview.queue);
    if (!admission) return receivedPushSnapshot(previous);
    const change = queueAdmissionUpdate(previous, admission.queue);
    const changed = await runCollection(db).updateOne(change.filter, change.update);
    return receivedPushSnapshot(changed.modifiedCount ? { ...previous, ...change.update.$set } : await runCollection(db).findOne({ _id: key }));
  }
  if (automatic && !preview.queue.length) return previous ? receivedPushSnapshot(previous) : null;
  const now = new Date();
  const run = { _id: key, runId: randomUUID(), status: preview.queue.length ? 'RUNNING' : 'COMPLETED',
    queue: preview.queue, cursor: 0, actor, startedAt: now, updatedAt: now, totals: { posted: 0, alreadyRecorded: 0, held: 0, errors: 0 }, lastResult: null };
  if (!previous) {
    try { await runCollection(db).insertOne(run); }
    catch (error) { if (error.code === 11000) throw failure('Another push run was started. Refresh its status.'); throw error; }
  } else {
    const { _id: ignoredId, ...replacement } = run;
    void ignoredId;
    const replaced = await runCollection(db).updateOne({ _id: previous._id, runId: previous.runId, status: previous.status }, { $set: replacement });
    if (!replaced.modifiedCount) throw failure('The previous push run changed. Refresh its status.');
  }
  return receivedPushSnapshot(run);
}


async function processVoucher(db, run, item) {
  let rows = await db.collection('dispatch_lines').find({ companyKey: item.companyKey, voucherGuid: item.voucherGuid, sourcePresent: true }).sort({ sourceLineIndex: 1 }).toArray();
  const policy = await receivedAutomationPolicy(db);
  if (policy?.enabled && policy.companyKey === item.companyKey && policy.automaticInvoiceBilling && !delivery(item.voucherTypeName))
    rows = await prepareAutomaticInvoiceBilling(db, rows, { ...run.actor, type: 'automatic-invoice-billing', runId: run.runId });
  const physical = rows.filter(row => !DONE.includes(row.processingState) && row.quantityRole !== 'charge_only');
  const sourceHeld = physical.filter(row => dispatchSourcePostingBlock(row));
  const candidates = physical.filter(row => !dispatchSourcePostingBlock(row));
  if (run.actor?.type === 'automatic-backfill' && physical.some(row => row.reportOnly || row.syncMode !== 'BACKFILL')) {
    return { posted: 0, alreadyRecorded: 0, held: physical.length, errors: 0, message: 'Automatic posting paused: the voucher is now report-only or belongs to the current-data worker.' };
  }
  if (!candidates.length && sourceHeld.length) {
    const reasons = [...new Set(sourceHeld.map(dispatchSourcePostingBlock).filter(Boolean))].slice(0, 3);
    return { posted: 0, alreadyRecorded: 0, held: sourceHeld.length, errors: 0,
      message: `Source details need correction: ${reasons.map(reason => reason.slice(0, 250)).join(' ')} No ERP request sent.` };
  }
  if (!candidates.length && rows.some(row => row.quantityRole === 'charge_only' && !DONE.includes(row.processingState))) return { posted: 0, alreadyRecorded: rows.filter(row => DONE.includes(row.processingState)).length, held: 0, errors: 0, message: 'Charge context retained; no physical dispatch quantity to post.' };
  if (!candidates.length) return { posted: 0, alreadyRecorded: rows.length, held: 0, errors: 0, message: 'Already completed; no resend.' };
  const snapshot = new Map(item.lines.map(line => [line.id, line]));
  if (candidates.some(row => {
    const original = snapshot.get(String(row._id));
    return !original || !OPEN.includes(row.processingState) || row.attemptId || row.sourceAlterId !== original.sourceAlterId || (row.sourceFingerprint || null) !== original.sourceFingerprint;
  })) return { posted: 0, alreadyRecorded: 0, held: candidates.length, errors: 0, message: 'Source changed, a previous attempt exists, or a sibling is locked. Review before pushing.' };
  const evaluated = [];
  let verifiedLinkedDnPayloads = [];
  // Match independent item lines concurrently; ERP writes remain voucher-atomic.
  for (let offset = 0; offset < candidates.length; offset += 3) {
    const results = await Promise.allSettled(candidates.slice(offset, offset + 3).map(row =>
      evaluateDispatchLine(db, row._id, { actor: { ...run.actor, type: 'received-push', runId: run.runId }, autoPost: false, strictDocument: true })));
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    evaluated.push(...results.map(result => result.value));
  }
  // Concurrent evaluations can see a shared challan before its existing
  // sibling's verified allocation is saved. Recheck only that dependency once
  // after all independent line results have settled.
  if (evaluated.some(row => row.processingState === 'ALREADY_RECORDED')) {
    for (const [index, row] of evaluated.entries()) {
      const blocks = (row.flags || []).filter(flag => ['block', 'technical'].includes(flag.severity));
      if (row.processingState === 'REVIEW_REQUIRED' && blocks.length && blocks.every(flag => flag.code === 'multi_chalan_dedup_gap')) {
        evaluated[index] = await evaluateDispatchLine(db, row._id, {
          actor: { ...run.actor, type: 'received-push', runId: run.runId }, autoPost: false, strictDocument: true,
        });
      }
    }
  }
  if (!delivery(item.voucherTypeName)) {
    const linked = evaluated.filter(row => !DONE.includes(row.processingState) && dispatchSourceReferences(row).linkedDnNos
      && !(row.ruleResult === 'same_physical_delivery' && row.deliveryReconciliation));
    if (linked.length) {
      verifiedLinkedDnPayloads = await verifyLinkedNotes(db, linked);
      for (const [index, row] of evaluated.entries()) {
        if (linked.includes(row)) evaluated[index] = await evaluateDispatchLine(db, row._id, { actor: { ...run.actor, type: 'received-push', runId: run.runId }, autoPost: false, linkedDnQuantityVerified: true, strictDocument: true, verifiedLinkedDnPayloads });
      }
    }
  }
  const alreadyRecorded = evaluated.filter(row => row.processingState === 'ALREADY_RECORDED').length;
  if (alreadyRecorded === evaluated.length) return { posted: 0, alreadyRecorded, held: sourceHeld.length, errors: 0, message: 'Existing ERP records found; no duplicate write.' };
  const ready = evaluated.filter(row => row.processingState === 'READY_TO_POST' && !row.flags?.some(flag => ['block', 'technical'].includes(flag.severity)));
  const held = evaluated.filter(row => !DONE.includes(row.processingState) && !ready.includes(row));
  const unsafeReady = evaluated.some(row => row.processingState === 'READY_TO_POST' && !ready.includes(row));
  // The writer already supports verified ready items alongside held siblings.
  // Linked invoices remain indivisible: their DN allocation must cover every
  // invoiced item, including the unresolved siblings.
  const incompleteLinkedInvoice = held.length + sourceHeld.length > 0 && !delivery(item.voucherTypeName)
    && [...evaluated, ...sourceHeld].some(row => dispatchSourceReferences(row).linkedDnNos);
  if (!ready.length || unsafeReady || incompleteLinkedInvoice) {
    return { posted: 0, alreadyRecorded, held: evaluated.length - alreadyRecorded + sourceHeld.length, errors: evaluated.filter(row => row.processingState === 'ERROR').length, message: 'Voucher held: resolve its review flags. No new ERP write was sent.' };
  }
  const results = await postDispatchVoucher(db, item.companyKey, item.voucherGuid, { actor: { ...run.actor, type: 'received-push', initiatedByType: run.actor.type, runId: run.runId }, receivedPushRunId: run.runId, receivedPushKey: run._id, verifiedLinkedDnPayloads });
  return { posted: results.filter(row => row.processingState === 'POSTED').length,
    alreadyRecorded: alreadyRecorded + results.filter(row => row.processingState === 'ALREADY_RECORDED').length,
    held: held.length + sourceHeld.length + results.filter(row => !DONE.includes(row.processingState)).length,
    errors: held.filter(row => row.processingState === 'ERROR').length + results.filter(row => ['ERROR', 'VERIFICATION_REQUIRED'].includes(row.processingState)).length,
    message: 'Voucher processed; only verified ERP results are counted as recorded.' };
}

export async function stepReceivedPush(db, runId, key = 'received-push') {
  if (!dispatchWritesEnabled()) throw failure('ERP posting has been disabled. The push is paused.', 503);
  const run = await runCollection(db).findOneAndUpdate({ _id: key, runId, status: 'RUNNING' }, { $set: { status: 'BUSY', updatedAt: new Date() } }, { returnDocument: 'after' });
  if (!run) throw failure('This run is processing, stopped or completed. Refresh its status before continuing.');
  if (run.actor?.type === 'automatic-received' && !(await receivedAutomationAllowed(db, run))) {
    const stopped = { status: 'STOPPED', updatedAt: new Date() };
    await runCollection(db).updateOne({ _id: key, runId, status: 'BUSY' }, { $set: stopped });
    return receivedPushSnapshot({ ...run, ...stopped });
  }
  const item = run.queue[run.cursor];
  if (!item) throw failure('No pending voucher exists in this run.');
  let result;
  try { result = await processVoucher(db, run, item); }
  catch (error) {
    const message = String(error.message || 'Voucher processing failed').slice(0, 1000);
    const technicalFailure = !error.unknownOutcome && (
      /^DISPATCH_(?:TIMEOUT|UNREACHABLE|HTTP_(?:401|403|408|429|5\d\d))$/.test(error.code || '')
      || ['ERP_LIST_INCOMPLETE', 'ERP_LIST_INVALID', 'ERP_SERVICE_KEY_MISSING'].includes(error.code));
    const rows = await db.collection('dispatch_lines').find({ companyKey: item.companyKey, voucherGuid: item.voucherGuid, sourcePresent: true, processingState: { $in: OPEN } }).toArray();
    for (const row of rows.filter(row => !row.attemptId && !row.erpTransactionId)) {
      // Preserve known/uncertain write outcomes. A failed pre-write ERP read is
      // retryable technical work, not a business approval request. Automatic
      // admission applies its normal cooldown and once-per-run retry bound.
      const flags = [{ code: technicalFailure ? 'integration_not_configured' : 'received_push_review',
        severity: technicalFailure ? 'technical' : 'block', reason: message },
      ...(row.flags || []).filter(flag => !['received_push_review', 'integration_not_configured'].includes(flag.code))];
      const set = { processingState: technicalFailure ? 'ERROR' : 'REVIEW_REQUIRED', flags,
        lastTechnicalError: technicalFailure ? message : '', evaluatedAt: new Date(), version: Number(row.version || 0) + 1, updatedAt: new Date() };
      const changed = await db.collection('dispatch_lines').updateOne({ _id: row._id, version: row.version === undefined ? { $exists: false } : row.version }, { $set: set });
      if (changed.modifiedCount) await appendDispatchAudit(db, { ...row, ...set }, { actor: { ...run.actor, type: 'received-push', runId }, outcome: set.processingState, flags, message, resolved: false });
    }
    result = { posted: 0, alreadyRecorded: 0, held: item.lines.length, errors: error.code === 'DISPATCH_REVIEW_HOLD' ? 0 : 1, message };
  }
  const cursor = run.cursor + 1;
  const lastResult = { voucherNumber: item.voucherNumber, voucherTypeName: item.voucherTypeName, ...result };
  const totals = Object.fromEntries(Object.keys(run.totals).map(key => [key, run.totals[key] + result[key]]));
  const next = { cursor, status: cursor === run.queue.length ? 'COMPLETED' : 'RUNNING', totals, lastResult, updatedAt: new Date() };
  const saved = await runCollection(db).updateOne({ _id: run._id, runId, status: 'BUSY', cursor: run.cursor }, { $set: next });
  if (!saved.modifiedCount) throw failure('This run was ended or replaced. Check recorded line results before starting another run.');
  return receivedPushSnapshot({ ...run, ...next });
}

// Called by the bridge's independent processing worker. Uses the same strict,
// server-claimed voucher authorization as an administrator's clean-record push.
export async function runAutomaticReceivedPush(db, scope) {
  if (!dispatchWritesEnabled()) return { disabled: true };
  scope = { ...scope, syncMode: 'BACKFILL', reportOnly: false };
  const key = `automatic:${scope.bridgeId}:${scope.companyKey}`;
  // Recover an interrupted worker after its HTTP and voucher-lock deadlines.
  // Existing write intents still go through verification, never a blind resend.
  await runCollection(db).updateOne({ _id: key, status: 'BUSY', updatedAt: { $lt: new Date(Date.now() - 10 * 60_000) } },
    { $set: { status: 'RUNNING', updatedAt: new Date() } });
  const run = await startReceivedPush(db, { type: 'automatic-backfill', userId: scope.bridgeId }, { key, scope, automatic: true });
  if (!run || run.status !== 'RUNNING') return { run };
  try { return { run: await stepReceivedPush(db, run.runId, key) }; }
  catch (error) { if (error.status === 409) return { busy: true, run }; throw error; }
}

// Hosted worker for an existing bridge, including explicitly authorized stored
// report-only imports. The same strict voucher queue performs every write.
export async function runHostedReceivedPush(db, { maxSteps = 100, budgetMs = 180_000, lane = 'ALL' } = {}) {
  if (!['ALL', 'CURRENT', 'HISTORY'].includes(lane)) throw failure('Invalid hosted processing lane.', 400);
  if (!dispatchWritesEnabled()) return { disabled: true };
  const policy = await receivedAutomationPolicy(db);
  if (!policy?.enabled || !policy.companyKey) return { disabled: true };
  const actor = { type: 'automatic-received', userId: policy.enabledBy,
    companyKey: policy.companyKey, generation: policy.generation };
  if (!(await receivedAutomationAllowed(db, { actor }))) return { disabled: true };
  const key = `automatic-received:${policy.companyKey}${lane === 'ALL' ? '' : `:${lane}`}`;
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const scope = { companyKey: policy.companyKey,
    ...(lane === 'ALL' ? {} : { $and: [{ voucherDate: lane === 'CURRENT' ? { $gte: today } : { $lt: today } }] }) };
  // Narrow automated work without hiding older source records or preventing
  // an explicitly approved older invoice from being reconciled separately.
  if (/^\d{4}-\d{2}-\d{2}$/.test(policy.automaticFrom || '')) scope.$and = [...(scope.$and || []), { voucherDate: { $gte: policy.automaticFrom } }];
  const collection = runCollection(db);
  await collection.updateOne({ _id: key, status: 'BUSY', updatedAt: { $lt: new Date(Date.now() - 10 * 60_000) } },
    { $set: { status: 'RUNNING', updatedAt: new Date() } });
  const previous = await collection.findOne({ _id: key });
  if (previous && ['RUNNING', 'BUSY'].includes(previous.status) && await receivedAutomationAllowed(db, previous)) {
    const ready = await db.collection('dispatch_lines').find({ ...scope, sourcePresent: true,
      processingState: 'READY_TO_POST', $or: [{ attemptId: { $exists: false } }, { attemptId: null }],
    }, { projection: { voucherGuid: 1 }, maxTimeMS: 8000 }).limit(500).toArray();
    const queue = prioritizeReceivedVouchers(previous, new Set(ready.map(row => row.voucherGuid)));
    if (queue && JSON.stringify(queue) !== JSON.stringify(previous.queue)) {
      const change = queueAdmissionUpdate(previous, queue);
      await collection.updateOne(change.filter, change.update);
    }
  }
  if (previous && ['RUNNING', 'BUSY'].includes(previous.status) && !(await receivedAutomationAllowed(db, previous))) {
    if (previous.status === 'BUSY') return { busy: true };
    await collection.updateOne({ _id: key, runId: previous.runId, status: 'RUNNING' }, { $set: { status: 'STOPPED', updatedAt: new Date() } });
  }
  if (previous?.status === 'BUSY') return { busy: true, run: receivedPushSnapshot(previous) };
  const startedAt = Date.now();
  let run;
  try {
    await releaseAuthorizedDispatchSources(db, policy.automaticSourceReviewApproved ? { ...policy,
      manualReviewApprovedPeriod: { from: policy.automaticFrom || dispatchProgressFrom, to: today } } : policy, scope);
    await runDispatchMaintenance(db, { scope, limit: 6, evaluate: false, allowPost: false });
    run = await startReceivedPush(db, actor, { key, scope, automatic: true });
    for (let step = 0; step < maxSteps && run?.status === 'RUNNING' && Date.now() - startedAt < budgetMs; step++) {
      run = await stepReceivedPush(db, run.runId, key);
    }
    return { run };
  } catch (error) {
    if (error.status === 409) return { busy: true, run };
    throw error;
  }
}

export async function runHostedDispatchWorkers(db) {
  const amendments = await reconcileAutomaticDispatchAmendments(db, await receivedAutomationPolicy(db))
    .catch(error => ({ deferred: true, errorType: error.name, code: error.code || null }));
  const approved = await runApprovedPeriodPush(db).catch(error => ({ deferred: true, errorType: error.name, code: error.code || null }));
  const lanes = ['CURRENT', 'HISTORY'];
  const outcomes = await Promise.allSettled(lanes.map(lane => runHostedReceivedPush(db, { lane })));
  // Normal reconciliation gets the first chance to resolve stale holds without a paid AI call.
  const aiReview = await runDispatchAiFallback(db)
    .catch(error => ({ deferred: true, errorType: error.name, code: error.code || null }));
  return { AI_REVIEW: aiReview, AMENDMENTS: amendments, APPROVED: approved, ...Object.fromEntries(outcomes.map((outcome, index) => {
    if (outcome.status === 'fulfilled') return [lanes[index], outcome.value];
    const error = { deferred: true, errorType: outcome.reason.name, code: outcome.reason.code || null };
    console.error(JSON.stringify({ event: 'dispatch_received_lane_deferred', lane: lanes[index], ...error }));
    return [lanes[index], error];
  })) };
}

// Durable, explicitly authorized period work continues without a chat session.
// Uses the same claims/readback and never generates or changes source facts.
export async function runApprovedPeriodPush(db, { maxSteps = 20, budgetMs = 120_000 } = {}) {
  if (!dispatchWritesEnabled()) return { disabled: true };
  const request = await db.collection('dispatch_settings').findOne({ _id: 'approved-period-posting', enabled: true });
  if (!request) return { disabled: true };
  const policy = await receivedAutomationPolicy(db);
  if (!policy?.enabled || policy.companyKey !== request.companyKey || !request.actor?.authorization
    || !/^\d{4}-\d{2}-\d{2}$/.test(request.from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(request.to || '') || request.from > request.to) return { disabled: true };
  const scope = { companyKey: request.companyKey, $and: [{ voucherDate: { $gte: request.from, $lte: request.to } }] };
  const released = await releaseAuthorizedDispatchSources(db, { ...policy, sourceReviewAuthorized: true,
    manualReviewApprovedPeriod: { from: request.from, to: request.to } }, scope, { limit: 500 });
  const key = request.queueKey;
  if (!key || !key.startsWith('user-approved-')) return { disabled: true };
  const collection = runCollection(db);
  await collection.updateOne({ _id: key, status: 'BUSY', updatedAt: { $lt: new Date(Date.now() - 10 * 60_000) } }, { $set: { status: 'RUNNING', updatedAt: new Date() } });
  const previous = await collection.findOne({ _id: key });
  if (previous?.status === 'BUSY') return { busy: true, released, run: receivedPushSnapshot(previous) };
  const startedAt = Date.now();
  let run = await startReceivedPush(db, request.actor, { key, scope, automatic: true });
  for (let step = 0; step < maxSteps && run?.status === 'RUNNING' && Date.now() - startedAt < budgetMs; step++) {
    try { run = await stepReceivedPush(db, run.runId, key); }
    catch (error) { if (error.status === 409) return { busy: true, released, run }; throw error; }
  }
  await db.collection('dispatch_settings').updateOne({ _id: request._id, enabled: true }, { $set: { lastCheckedAt: new Date(), lastResult: { released, run } } });
  return { released, run };
}
