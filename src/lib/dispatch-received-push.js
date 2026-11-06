import "server-only";
import { randomUUID } from 'node:crypto';
import { dispatchProgressFrom } from './dispatch-progress.mjs';
import { dispatchSourceReferences } from '../../bridge/dispatch-references.mjs';
import { evaluateDispatchLine, postDispatchVoucher } from './dispatch-processing';
import { dispatchWritesEnabled, listDispatchTransactions } from './dispatch-erp-client';
import { transactionMatchesPayload } from './dispatch-rules.mjs';
import { appendDispatchAudit } from './dispatch-audit';

const OPEN = ['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR'];
const DONE = ['POSTED', 'ALREADY_RECORDED'];
const delivery = value => /delivery|^dn$/i.test(value || '');
const failure = (message, status = 409) => Object.assign(new Error(message), { status });
const runCollection = db => db.collection('dispatch_push_runs');

export function receivedPushSnapshot(run) {
  if (!run) return null;
  const { runId, status, cursor, totals, startedAt, updatedAt, actor, lastResult } = run;
  return { runId, status, processedVouchers: cursor, totalVouchers: run.queue.length, totals, startedAt, updatedAt,
    startedBy: actor?.userId, nextType: run.queue[cursor]?.voucherTypeName || null, lastResult,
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

export async function receivedPushPreview(db) {
  const to = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const rows = await db.collection('dispatch_lines').find({ sourcePresent: true,
    voucherDate: { $gte: dispatchProgressFrom, $lte: to }, processingState: { $in: OPEN },
    $or: [{ attemptId: { $exists: false } }, { attemptId: null }],
  }, { projection: { companyKey: 1, voucherGuid: 1, voucherTypeName: 1, voucherNumber: 1, voucherDate: 1, sourceAlterId: 1, sourceFingerprint: 1 }, maxTimeMS: 10000 }).limit(50001).toArray();
  if (rows.length > 50000) throw failure('The received-data queue is too large for one run. Narrow the source scope before pushing.', 400);
  const groups = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.companyKey, row.voucherGuid]);
    if (!groups.has(key)) groups.set(key, { companyKey: row.companyKey, voucherGuid: row.voucherGuid, voucherTypeName: row.voucherTypeName, voucherNumber: row.voucherNumber, voucherDate: row.voucherDate, lines: [] });
    groups.get(key).lines.push({ id: String(row._id), sourceAlterId: row.sourceAlterId, sourceFingerprint: row.sourceFingerprint || null });
  }
  const queue = [...groups.values()].sort((a, b) => Number(!delivery(a.voucherTypeName)) - Number(!delivery(b.voucherTypeName))
    || a.voucherDate.localeCompare(b.voucherDate) || a.voucherNumber.localeCompare(b.voucherNumber, 'en', { numeric: true }) || a.companyKey.localeCompare(b.companyKey));
  return { from: dispatchProgressFrom, to, candidates: rows.length, vouchers: queue.length,
    deliveryNotes: queue.filter(row => delivery(row.voucherTypeName)).length, invoices: queue.filter(row => !delivery(row.voucherTypeName)).length,
    writesEnabled: dispatchWritesEnabled(), queue };
}

export async function startReceivedPush(db, actor) {
  if (!dispatchWritesEnabled()) throw failure('ERP posting is disabled on this server. Enable DISPATCH_WRITE_ENABLED before starting a push.', 503);
  const previous = await runCollection(db).findOne({ _id: 'received-push' });
  if (previous && ['RUNNING', 'BUSY'].includes(previous.status)) return receivedPushSnapshot(previous);
  const preview = await receivedPushPreview(db);
  const now = new Date();
  const run = { _id: 'received-push', runId: randomUUID(), status: preview.queue.length ? 'RUNNING' : 'COMPLETED',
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

// Require exact DN identity and verified quantity evidence before an invoice
// can use a previously received note. Invoice and DN dates can differ.
async function verifyLinkedNotes(db, lines) {
  const verified = new Map();
  for (const line of lines) {
    const source = dispatchSourceReferences(line);
    const refs = [...new Set(String(source.linkedDnNos || '').split(/[\s,]+/).filter(Boolean))];
    if (!refs.length) continue;
    const available = [];
    for (const reference of refs) {
      const document = await db.collection('dispatch_documents').findOne({ companyKey: line.companyKey, voucherNumber: reference });
      if (!document || !delivery(document.voucherTypeName) || document.documentState !== 'RECEIVED') throw failure(`Delivery note ${reference} is missing, cancelled or not identifiable.`);
      const dnLines = await db.collection('dispatch_lines').find({ companyKey: line.companyKey, voucherGuid: document.voucherGuid, sourcePresent: true }).toArray();
      if (!dnLines.length || dnLines.some(row => !DONE.includes(row.processingState) || !row.proposedPayloads?.length)) throw failure(`Delivery note ${reference} needs ERP verification before this invoice.`);
      for (const payload of dnLines.flatMap(row => row.proposedPayloads)) {
        const transactions = await listDispatchTransactions({ challanNo: payload.challanNo });
        const matches = transactions.filter(tx => transactionMatchesPayload(tx, payload, { strictDocument: true }));
        if (matches.length !== 1) throw failure(`Delivery note ${reference} has missing or ambiguous ERP identity.`);
        available.push(payload);
        verified.set(JSON.stringify(payload), payload);
      }
    }
    for (const payload of line.proposedPayloads || []) {
      const quantity = available.filter(dn => String(dn.jobCardNo) === String(payload.jobCardNo) && String(dn.itemName).trim().toLowerCase() === String(payload.itemName).trim().toLowerCase()).reduce((sum, dn) => sum + Number(dn.dispatchQty), 0);
      const referenceKey = [...refs].sort().join(',');
      const matchingLines = lines.filter(other => {
        const otherRefs = [...new Set(String(dispatchSourceReferences(other).linkedDnNos || '').split(/[\s,]+/).filter(Boolean))];
        const sameGroup = otherRefs.sort().join(',') === referenceKey;
        if (!sameGroup && otherRefs.some(ref => refs.includes(ref))) throw failure('Overlapping DN reference groups require allocation review before pushing.');
        return sameGroup;
      });
      const invoiced = matchingLines.flatMap(other => other.proposedPayloads || []).filter(other => String(other.jobCardNo) === String(payload.jobCardNo) && String(other.itemName).trim().toLowerCase() === String(payload.itemName).trim().toLowerCase()).reduce((sum, other) => sum + Number(other.dispatchQty), 0);
      if (quantity !== invoiced) throw failure('The linked DN item quantity does not match the invoice allocation. Review the allocation before pushing.');
    }
  }
  return [...verified.values()];
}

async function processVoucher(db, run, item) {
  const rows = await db.collection('dispatch_lines').find({ companyKey: item.companyKey, voucherGuid: item.voucherGuid, sourcePresent: true }).sort({ sourceLineIndex: 1 }).toArray();
  const candidates = rows.filter(row => !DONE.includes(row.processingState));
  if (!candidates.length) return { posted: 0, alreadyRecorded: rows.length, held: 0, errors: 0, message: 'Already completed; no resend.' };
  const snapshot = new Map(item.lines.map(line => [line.id, line]));
  if (candidates.some(row => {
    const original = snapshot.get(String(row._id));
    return !original || !OPEN.includes(row.processingState) || row.attemptId || row.sourceAlterId !== original.sourceAlterId || (row.sourceFingerprint || null) !== original.sourceFingerprint;
  })) return { posted: 0, alreadyRecorded: 0, held: candidates.length, errors: 0, message: 'Source changed, a previous attempt exists, or a sibling is locked. Review before pushing.' };
  const evaluated = [];
  let verifiedLinkedDnPayloads = [];
  for (const row of candidates) evaluated.push(await evaluateDispatchLine(db, row._id, { actor: { ...run.actor, type: 'received-push', runId: run.runId }, autoPost: false, strictDocument: true }));
  if (!delivery(item.voucherTypeName)) {
    const linked = evaluated.filter(row => !DONE.includes(row.processingState) && dispatchSourceReferences(row).linkedDnNos);
    if (linked.length) {
      verifiedLinkedDnPayloads = await verifyLinkedNotes(db, linked);
      for (const [index, row] of evaluated.entries()) {
        if (linked.includes(row)) evaluated[index] = await evaluateDispatchLine(db, row._id, { actor: { ...run.actor, type: 'received-push', runId: run.runId }, autoPost: false, linkedDnQuantityVerified: true, strictDocument: true, verifiedLinkedDnPayloads });
      }
    }
  }
  const alreadyRecorded = evaluated.filter(row => row.processingState === 'ALREADY_RECORDED').length;
  if (evaluated.some(row => !['READY_TO_POST', 'ALREADY_RECORDED'].includes(row.processingState) || row.flags?.some(flag => ['block', 'technical'].includes(flag.severity)))) {
    return { posted: 0, alreadyRecorded, held: evaluated.length - alreadyRecorded, errors: evaluated.filter(row => row.processingState === 'ERROR').length, message: 'Voucher held: resolve its review flags. No new ERP write was sent.' };
  }
  const ready = evaluated.filter(row => row.processingState === 'READY_TO_POST');
  if (!ready.length) return { posted: 0, alreadyRecorded, held: 0, errors: 0, message: 'Existing ERP records found; no duplicate write.' };
  const results = await postDispatchVoucher(db, item.companyKey, item.voucherGuid, { actor: { ...run.actor, type: 'received-push', runId: run.runId }, receivedPushRunId: run.runId, verifiedLinkedDnPayloads });
  return { posted: results.filter(row => row.processingState === 'POSTED').length,
    alreadyRecorded: alreadyRecorded + results.filter(row => row.processingState === 'ALREADY_RECORDED').length,
    held: results.filter(row => !DONE.includes(row.processingState)).length,
    errors: results.filter(row => ['ERROR', 'VERIFICATION_REQUIRED'].includes(row.processingState)).length,
    message: 'Voucher processed; only verified ERP results are counted as recorded.' };
}

export async function stepReceivedPush(db, runId) {
  if (!dispatchWritesEnabled()) throw failure('ERP posting has been disabled. The push is paused.', 503);
  const run = await runCollection(db).findOneAndUpdate({ _id: 'received-push', runId, status: 'RUNNING' }, { $set: { status: 'BUSY', updatedAt: new Date() } }, { returnDocument: 'after' });
  if (!run) throw failure('This run is processing, stopped or completed. Refresh its status before continuing.');
  const item = run.queue[run.cursor];
  if (!item) throw failure('No pending voucher exists in this run.');
  let result;
  try { result = await processVoucher(db, run, item); }
  catch (error) {
    const message = String(error.message || 'Voucher processing failed').slice(0, 1000);
    const rows = await db.collection('dispatch_lines').find({ companyKey: item.companyKey, voucherGuid: item.voucherGuid, sourcePresent: true, processingState: { $in: OPEN } }).toArray();
    for (const row of rows.filter(row => !row.attemptId)) {
      const flags = [...(row.flags || []).filter(flag => flag.code !== 'received_push_review'), { code: 'received_push_review', severity: 'block', reason: message }];
      const set = { processingState: 'REVIEW_REQUIRED', flags, version: Number(row.version || 0) + 1, updatedAt: new Date() };
      const changed = await db.collection('dispatch_lines').updateOne({ _id: row._id, version: row.version === undefined ? { $exists: false } : row.version }, { $set: set });
      if (changed.modifiedCount) await appendDispatchAudit(db, { ...row, ...set }, { actor: { ...run.actor, type: 'received-push', runId }, outcome: 'REVIEW_REQUIRED', flags, message, resolved: false });
    }
    result = { posted: 0, alreadyRecorded: 0, held: item.lines.length, errors: 1, message };
  }
  const cursor = run.cursor + 1;
  const lastResult = { voucherNumber: item.voucherNumber, voucherTypeName: item.voucherTypeName, ...result };
  const totals = Object.fromEntries(Object.keys(run.totals).map(key => [key, run.totals[key] + result[key]]));
  const next = { cursor, status: cursor === run.queue.length ? 'COMPLETED' : 'RUNNING', totals, lastResult, updatedAt: new Date() };
  const saved = await runCollection(db).updateOne({ _id: run._id, runId, status: 'BUSY', cursor: run.cursor }, { $set: next });
  if (!saved.modifiedCount) throw failure('This run was ended or replaced. Check recorded line results before starting another run.');
  return receivedPushSnapshot({ ...run, ...next });
}
