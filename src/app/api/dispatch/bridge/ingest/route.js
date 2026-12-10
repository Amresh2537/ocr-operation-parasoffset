import { dispatchProgressFrom } from '@/lib/dispatch-progress.mjs';
import { amendmentSourceSnapshot } from '@/lib/dispatch-amendment.mjs';
import { dispatchSourceState } from '@/lib/dispatch-effective-source.mjs';
import { dispatchLineSourceChanged, dispatchSourceFingerprint, normalizeTallySource } from '@/lib/dispatch-source-refresh.mjs';
import { database } from "@/lib/mongodb";
import { authenticateBridgeRequest, companyKey, tallyBatchSchema } from "@/lib/dispatch-bridge";
import { errorResponse } from "@/lib/http";
import { postDispatchVoucher, processDispatchLines } from "@/lib/dispatch-processing";
import { dispatchWritesEnabled } from "@/lib/dispatch-erp-client";
import { appendDispatchAudit } from "@/lib/dispatch-audit";
import { scheduleReceivedProcessing } from '@/lib/dispatch-hosted-worker';
import { createHash, randomUUID } from "node:crypto";
import { storeDispatchSources } from '@/lib/dispatch-source-compression.mjs';

export const runtime = "nodejs";
export const maxDuration = 300;

function batchReceipt(prior, batch, key, hash, watermark) {
  if (prior.bridgeId !== batch.bridgeId || prior.companyKey !== key || prior.maxAlterId !== batch.maxAlterId
    || prior.syncMode !== batch.syncMode || prior.reportOnly !== batch.reportOnly
    || (prior.sourceBatchHash && prior.sourceBatchHash !== hash)) {
    return Response.json({ error: 'This sync ID belongs to a different source batch. Retry with a new sync ID.', code: 'SYNC_ID_CONFLICT' }, { status: 409 });
  }
  const counts = [prior.documentsRecorded, prior.staleDocuments ?? 0, prior.alreadyKnownDocuments ?? 0];
  if (!['RECORDED', 'EVALUATED'].includes(prior.status) || !counts.every(count => Number.isSafeInteger(count) && count >= 0)
    || counts.reduce((sum, count) => sum + count, 0) !== batch.documents.length || !Number.isSafeInteger(prior.linesRecorded) || prior.linesRecorded < 0) {
    return Response.json({ error: 'This sync batch is incomplete or its result is unconfirmed. Retry source sync with a new sync ID; no watermark was advanced by this request.', code: 'SYNC_INCOMPLETE', status: prior.status }, { status: 409 });
  }
  return Response.json({ message: 'This source batch was already stored; no records were replayed.', duplicate: true,
    syncId: batch.syncId, status: prior.status, documentsRecorded: counts[0], staleDocuments: counts[1], alreadyKnownDocuments: counts[2],
    linesRecorded: prior.linesRecorded, evaluationPending: prior.status !== 'EVALUATED', watermark });
}

export async function POST(request) {
  if (!authenticateBridgeRequest(request)) return Response.json({ error: "Invalid Tally bridge token." }, { status: 401 });
  let db;
  let syncId;
  let sourceClaimed = false;
  try {
    const batch = tallyBatchSchema.parse(await request.json());
    batch.documents = batch.documents.map(normalizeTallySource);
    const sourceBatchHash = createHash('sha256').update(JSON.stringify(batch)).digest('hex');
    syncId = batch.syncId;
    const key = companyKey(batch.company);
    const configuredCompany = companyKey(process.env.TALLY_COMPANY_NAME);
    if (configuredCompany && configuredCompany !== key) {
      return Response.json({ error: "The bridge company does not match TALLY_COMPANY_NAME.", code: "COMPANY_MISMATCH" }, { status: 409 });
    }

    db = await database();
    const settingId = `tally:${batch.bridgeId}:${key}`;
    const setting = await db.collection("dispatch_settings").findOne({ _id: settingId });
    if (setting?.companyIdentity && batch.companyIdentity && setting.companyIdentity !== batch.companyIdentity) {
      return Response.json({ error: "Tally company identity changed. Run a controlled full reconciliation before continuing.", code: "COMPANY_IDENTITY_CHANGED" }, { status: 409 });
    }
    // A lost HTTP acknowledgement can be retried after later batches advance
    // the watermark. Return the durable receipt before regression checks.
    const previous = await db.collection('dispatch_sync_runs').findOne({ syncId });
    if (previous) return batchReceipt(previous, batch, key, sourceBatchHash, Number(setting?.watermark || 0));
    if (batch.syncMode === "LIVE" && Number(setting?.watermark || 0) > batch.maxAlterId) {
      return Response.json({ error: "Tally ALTERID moved behind the server watermark. A restore or company rewrite may have occurred.", code: "WATERMARK_REGRESSION" }, { status: 409 });
    }

    // File imports can use synthetic voucher/item identities. A bridge cutover
    // must reconcile those identities before it can create duplicates or mark
    // accepted legacy lines as removed. Check the entire batch before writes.
    for (const document of batch.documents) {
      if (document.date < dispatchProgressFrom) continue;
      const imported = await db.collection('dispatch_documents').findOne({
        companyKey: key, voucherTypeName: document.voucherTypeName, voucherNumber: document.voucherNumber,
        $or: [{ voucherDate: document.date }, { date: document.date }],
        sourceKind: { $in: ['excel', 'detailed-json', 'tally-reco', 'tally-sheet'] },
      }, { projection: { voucherGuid: 1, lines: 1 } });
      if (imported && (imported.voucherGuid !== document.voucherGuid
        || (imported.lines || []).some(line => !document.lines.some(incoming => incoming.lineIdentity === line.lineIdentity)))) {
        return Response.json({ error: `Voucher ${document.voucherNumber} already exists under imported voucher or item identities. Reconcile the existing IDs and posting history before bridge cutover.`,
          code: 'IMPORT_IDENTITY_RECONCILIATION_REQUIRED' }, { status: 409 });
      }
    }

    const claimed = await db.collection("dispatch_sync_runs").updateOne(
      { syncId: batch.syncId },
      { $setOnInsert: { syncId: batch.syncId, sourceBatchHash, bridgeId: batch.bridgeId, company: batch.company, companyKey: key, previousAlterId: batch.previousAlterId, maxAlterId: batch.maxAlterId, reportOnly: batch.reportOnly, syncMode: batch.syncMode, status: "RECEIVING", startedAt: new Date() } },
      { upsert: true },
    );
    if (!claimed.upsertedCount) {
      const prior = await db.collection("dispatch_sync_runs").findOne({ syncId: batch.syncId });
      if (!prior) return Response.json({ error: 'Sync claim changed. Retry source sync.', code: 'SYNC_INCOMPLETE' }, { status: 409 });
      return batchReceipt(prior, batch, key, sourceBatchHash, Number(setting?.watermark || 0));
    }
    sourceClaimed = true;

    const now = new Date();
    let documentsRecorded = 0;
    let linesRecorded = 0;
    let staleDocuments = 0;
    let alreadyKnownDocuments = 0;
    const lineIdsToProcess = [];
    for (const document of batch.documents) {
      // Older installed bridges may still upload pre-April vouchers. Acknowledge
      // them without storing or evaluating them; receipt totals remain exact.
      if (document.date < dispatchProgressFrom) {
        alreadyKnownDocuments += 1;
        continue;
      }
      const lockId = randomUUID();
      let existing;
      try {
        existing = await db.collection("dispatch_documents").findOneAndUpdate(
          { companyKey: key, voucherGuid: document.voucherGuid, $or: [{ writeLock: { $exists: false } }, { "writeLock.expiresAt": { $lt: new Date() } }] },
          { $set: { writeLock: { attemptId: lockId, expiresAt: new Date(Date.now() + 5 * 60_000) } }, $setOnInsert: { companyKey: key, voucherGuid: document.voucherGuid, createdAt: now } },
          { upsert: true, returnDocument: "before" },
        );
      } catch (error) {
        if (error?.code === 11000) throw Object.assign(new Error(`Voucher ${document.voucherNumber} is being processed by another sync or ERP write. Retry the sync.`), { status: 409 });
        throw error;
      }
      try {
        if (Number(existing?.alterId || 0) > document.alterId) {
          staleDocuments += 1;
          continue;
        }
      const documentState = dispatchSourceState(document) === 'UNPROCESSED' ? 'RECEIVED' : dispatchSourceState(document);
      await db.collection("dispatch_documents").updateOne(
        { companyKey: key, voucherGuid: document.voucherGuid },
        { $set: storeDispatchSources({ ...document, company: batch.company, companyKey: key, voucherDate: document.date, documentState, bridgeId: batch.bridgeId, syncId: batch.syncId, reportOnly: batch.reportOnly, syncMode: batch.syncMode, sourceUpdatedAt: now, updatedAt: now }), $setOnInsert: { createdAt: now } },
        { upsert: true },
      );
      const identities = document.lines.map((line) => line.lineIdentity);
      for (const [lineIndex, line] of document.lines.entries()) {
        const processingState = dispatchSourceState(document);
        const prior = await db.collection("dispatch_lines").findOne(
          { companyKey: key, voucherGuid: document.voucherGuid, lineIdentity: line.lineIdentity },
          { projection: { _id: 1, sourceAlterId: 1, sourcePresent: 1, sourceOriginal: 1, sourceBeforeChange: 1, sourceFingerprint: 1, processingState: 1, version: 1, attemptId: 1, erpTransactionId: 1, reportOnly: 1, syncMode: 1, sourceLineIndex: 1 } },
        );
        const sourceChanged = dispatchLineSourceChanged(existing, document, line, prior);
        const previousItem = existing?.lines?.find(item => item.lineIdentity === line.lineIdentity);
        const previousSource = prior?.sourceOriginal || (previousItem ? { ...previousItem, voucherNumber: existing.voucherNumber, voucherTypeName: existing.voucherTypeName, voucherDate: existing.date || existing.voucherDate, partyName: existing.partyName, challanNo: previousItem.challanNo || existing.challanNo || '' } : null);
        const wasWritten = prior && (["POSTED", "ALREADY_RECORDED", "VERIFICATION_REQUIRED", "POSTING", "SOURCE_CHANGED_AFTER_POST"].includes(prior.processingState) || prior.attemptId || prior.erpTransactionId);
        const nextState = prior?.processingState === "FORCE_CLOSED" ? "FORCE_CLOSED" : sourceChanged && wasWritten ? "SOURCE_CHANGED_AFTER_POST" :
          !sourceChanged && prior ? prior.processingState : processingState;
        // A reconciliation of identical source must not rewrite and re-audit
        // every item. Keep durable processing results and pick up queued work
        // through maintenance, without manufacturing a new fetch timestamp.
        if (prior?.sourceFingerprint && !sourceChanged && nextState === prior.processingState
          && prior.reportOnly === batch.reportOnly && prior.syncMode === batch.syncMode && prior.sourceLineIndex === lineIndex) {
          linesRecorded += 1;
          if (!wasWritten && ["UNPROCESSED", "ERROR"].includes(nextState)) lineIdsToProcess.push(prior._id);
          continue;
        }
        const keepWritable = prior?.reportOnly === false && (
          (batch.syncMode !== 'LIVE' && prior.syncMode === 'LIVE')
          || (batch.syncMode === 'RECONCILIATION' && prior.syncMode === 'BACKFILL')
        );
        const update = {
          ...line, company: batch.company, companyKey: key, voucherGuid: document.voucherGuid,
          sourceOriginal: { ...line, voucherTypeName: document.voucherTypeName, voucherNumber: document.voucherNumber, voucherDate: document.date, partyName: document.partyName, voucherReference: document.reference, voucherChallanNo: document.challanNo, voucherLinkedDnNos: document.linkedDnNos },
          voucherTypeName: document.voucherTypeName, voucherNumber: document.voucherNumber,
          voucherDate: document.date, partyName: document.partyName,
          challanNo: line.challanNo || document.challanNo || "",
          linkedDnNos: line.linkedDnNos || document.linkedDnNos || "",
          sourceAlterId: document.alterId, sourceLineIndex: lineIndex, sourcePresent: true,
          sourceFingerprint: dispatchSourceFingerprint(document, line),
          ...(sourceChanged && ['POSTED', 'ALREADY_RECORDED'].includes(prior?.processingState) && !prior.sourceBeforeChange && previousSource ? { sourceBeforeChange: amendmentSourceSnapshot(previousSource) } : {}),
          processingState: nextState, bridgeId: batch.bridgeId, syncId: batch.syncId,
          reportOnly: keepWritable ? false : batch.reportOnly, syncMode: keepWritable ? prior.syncMode : batch.syncMode, updatedAt: now,
          ...(sourceChanged ? { version: Number(prior.version || 0) + 1 } : {}),
          ...(sourceChanged && wasWritten ? { flags: [{ code: document.isCancelled ? "source_cancelled" : "source_changed_after_post", severity: "block", reason: document.isCancelled ? "The posted Tally voucher was cancelled; reconcile its ERP transaction manually." : "The Tally voucher changed after an ERP write; reconcile the existing transaction before reposting." }] } : {}),
        };
        const result = await db.collection("dispatch_lines").updateOne(
          { companyKey: key, voucherGuid: document.voucherGuid, lineIdentity: line.lineIdentity },
          { $set: storeDispatchSources(update), ...(sourceChanged ? { $unset: { proposedPayloads: "", ruleResult: "", evaluatedAt: "", suggestedMatch: "", automaticMatch: "", erpCandidates: "", candidateOrders: "", ...(!wasWritten ? { overrides: "", flags: "", lastTechnicalError: "" } : {}) } } : {}), $setOnInsert: { ...(!sourceChanged ? { version: 0 } : {}), events: [{ at: now, state: processingState, message: "Tally source line recorded." }], createdAt: now } },
          { upsert: true },
        );
        await appendDispatchAudit(db, { ...update, _id: result.upsertedId || prior?._id }, { outcome: nextState, ruleResult: "tally_source_ingest", flags: update.flags || [], message: sourceChanged ? "Changed Tally source version recorded." : "Tally source line recorded for this sync attempt.", resolved: ["POSTED", "ALREADY_RECORDED"].includes(nextState) });
        if (dispatchSourceState(document) === 'UNPROCESSED' && !wasWritten && (sourceChanged || !prior || ["UNPROCESSED", "ERROR"].includes(nextState))) {
          lineIdsToProcess.push(result.upsertedId || prior?._id);
        }
        linesRecorded += 1;
      }
      await db.collection("dispatch_lines").updateMany(
        { companyKey: key, voucherGuid: document.voucherGuid, processingState: 'FORCE_CLOSED', ...(identities.length ? { lineIdentity: { $nin: identities } } : {}) },
        { $set: { sourcePresent: false, updatedAt: now } },
      );
      await db.collection("dispatch_lines").updateMany(
        { companyKey: key, voucherGuid: document.voucherGuid, processingState: { $ne: 'FORCE_CLOSED' }, ...(identities.length ? { lineIdentity: { $nin: identities } } : {}) },
        { $set: { sourcePresent: false, processingState: "SOURCE_REMOVED", updatedAt: now }, $push: { events: { at: now, state: "SOURCE_REMOVED", message: "Line no longer exists in the latest Tally voucher version." } } },
      );
      documentsRecorded += 1;
      } finally {
        await db.collection("dispatch_documents").updateOne({ companyKey: key, voucherGuid: document.voucherGuid, "writeLock.attemptId": lockId }, { $unset: { writeLock: "" } });
      }
    }

    await db.collection("dispatch_settings").updateOne(
      { _id: settingId },
      { $set: { bridgeId: batch.bridgeId, company: batch.company, companyKey: key, companyIdentity: batch.companyIdentity || setting?.companyIdentity || "", ...(batch.syncMode !== "LIVE" ? { lastReconciliationAt: now, lastReconciliationSyncId: batch.syncId } : { reportOnly: batch.reportOnly, lastSuccessfulSyncAt: now, lastSyncId: batch.syncId }), updatedAt: now }, $setOnInsert: { createdAt: now }, ...(batch.syncMode === "LIVE" ? { $max: { watermark: batch.maxAlterId } } : {}) },
      { upsert: true },
    );
    await db.collection("dispatch_sync_runs").updateOne({ syncId: batch.syncId }, { $set: { status: "RECORDED", documentsRecorded, linesRecorded, staleDocuments, alreadyKnownDocuments, completedAt: now } });
    // Report-only imports acknowledge durable source storage before ERP lookups.
    // Maintenance picks up UNPROCESSED lines in separate, smaller requests.
    const deferredEvaluation = batch.deferProcessing || batch.reportOnly || batch.syncMode === "RECONCILIATION";
    const results = deferredEvaluation ? [] : await processDispatchLines(db, lineIdsToProcess.filter(Boolean).slice(0, 25), { autoPost: false });
    const posted = [];
    if (!deferredEvaluation && batch.syncMode === "LIVE" && !batch.reportOnly && dispatchWritesEnabled()) {
      for (const voucherGuid of [...new Set(batch.documents.map((document) => document.voucherGuid))]) {
        try {
          const documentLines = await db.collection("dispatch_lines").find({ companyKey: key, voucherGuid, sourcePresent: true }).toArray();
          if (documentLines.some((line) => line.processingState === "READY_TO_POST")) {
            const outcomes = await postDispatchVoucher(db, key, voucherGuid, { actor: { type: "bridge" } });
            posted.push(...outcomes.map((line) => ({ id: String(line._id), state: line.processingState })));
          }
        } catch (error) {
          posted.push({ voucherGuid, state: "ERROR", error: String(error.message || error).slice(0, 500) });
        }
      }
    }
    if (!deferredEvaluation) await db.collection("dispatch_sync_runs").updateOne({ syncId: batch.syncId }, { $set: { status: "EVALUATED", evaluatedLines: results.length, postedLines: posted.filter((item) => item.state === "POSTED").length, processingErrors: results.filter((item) => item.state === "ERROR").length + posted.filter((item) => item.state === "ERROR").length, evaluationCompletedAt: new Date() } });
    scheduleReceivedProcessing(db);
    return Response.json({ message: deferredEvaluation ? "Tally batch recorded; ERP evaluation queued for maintenance." : "Tally batch recorded and evaluated.", evaluationPending: deferredEvaluation, syncId: batch.syncId, documentsRecorded, linesRecorded, staleDocuments, alreadyKnownDocuments, evaluatedLines: results.length, postedLines: posted.filter((item) => item.state === "POSTED").length, watermark: batch.syncMode !== "LIVE" ? Number(setting?.watermark || 0) : batch.maxAlterId });
  } catch (error) {
    if (db && syncId && sourceClaimed) await db.collection("dispatch_sync_runs").updateOne({ syncId, status: 'RECEIVING' }, { $set: { status: "FAILED", error: String(error.message || error).slice(0, 1000), completedAt: new Date() } });
    return errorResponse(error, 400);
  }
}
