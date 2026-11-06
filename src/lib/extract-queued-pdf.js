import "server-only";
import { temporaryFailure, processingOutcome, logProcessing } from '@/lib/processing-outcome.mjs';
import { automaticExtractionEligible } from '@/lib/auto-extraction.mjs';
import { randomUUID } from "node:crypto";
import { acquireExtractionLock, releaseExtractionLock } from "@/lib/auto-extraction.mjs";
import { persistExtraction } from "@/lib/extraction-store.mjs";
import { jsonOnlySource } from "@/lib/production-view.mjs";
import { requireAiConnection } from "@/lib/ai-settings";
import { ObjectId } from "mongodb";
import { database } from "@/lib/mongodb";
import { downloadDrivePdf } from "@/lib/drive";
import { extractNextProductionPage } from "@/lib/extractor";
import { errorResponse } from "@/lib/http";
import { EXTRACTION_VERSION } from "@/lib/prompt";
import { jobNumberFromText, processFromFilename, repairExtractedJobName, repairExtractedProcess, repairKnownRegisterTerms } from "@/lib/production-auto-match";
import { pdfContentHash, pdfContentMd5, sourceFingerprint, sourceSignature } from "@/lib/duplicate-detection";
import { MAX_EXTRACTION_ATTEMPTS, recoverStaleExtractions } from "@/lib/extraction-policy";
import { getWorkspaceSkills } from "@/lib/workspace-skills";
import { propagateProductionDates } from "@/lib/production-date.mjs";
import { createStepTimer } from "@/lib/step-timing.mjs";
import { applyPrintingPageHeaders } from "@/lib/printing-page.mjs";
import { productionOnlyExtraction } from "@/lib/production-row-filter.mjs";



export async function extractQueuedPdf(request, { params }) {
  let db;
  let objectId;
  let previousStatus = null;
  let reextract = false;
  let timer;
  let extractionClaimed = false;
  let queueLocked = false;
  let automatic = false;
  let resetRetries = false;
  let queueRetry = false;
  const claimId = randomUUID();
  try {
    const { id } = await params;
    timer = createStepTimer("extract", id);
    if (!ObjectId.isValid(id)) return Response.json({ error: "Invalid queue item." }, { status: 400 });
    if (request.headers.get("content-type")?.includes("application/json")) {
      const body = await request.json();
      reextract = body?.reextract === true;
      automatic = body?.automatic === true;
      resetRetries = body?.resetRetries === true && !automatic;
      queueRetry = body?.queueRetry === true && !automatic && !reextract;
    }
    objectId = new ObjectId(id);
    db = await database();
    await recoverStaleExtractions(db);
    const existingFile = await db.collection("files").findOne({ _id: objectId });
    if (!existingFile) return Response.json({ error: "PDF queue item not found." }, { status: 404 });
    if (existingFile.storageCompactedAt) return Response.json({ error: 'This PDF is completed and verified in ERP. Its OCR data was cleaned; re-extraction is blocked to prevent duplicate work.' }, { status: 409 });
    if (jsonOnlySource(existingFile)) return Response.json({ error: "This source PDF uses supplied JSON only. AI extraction, retry and re-extraction are disabled." }, { status: 409 });
    previousStatus = existingFile.status;
    const allowedStatuses = automatic ? (automaticExtractionEligible({ ...existingFile, name: existingFile.name }) ? [existingFile.status] : []) : reextract ? ["EXTRACTED"] : ["QUEUED", "FAILED", "PARTIAL"];
    if (!allowedStatuses.includes(previousStatus)) {
      return Response.json({ error: reextract ? "Only an extracted PDF can be re-extracted." : "This PDF is already running or extracted." }, { status: 409 });
    }
    if (queueRetry && ["FAILED", "PARTIAL"].includes(previousStatus)) {
      await requireAiConnection();
      const queued = await db.collection("files").updateOne({ _id: objectId, status: previousStatus }, {
        $set: { status: "QUEUED", pageAttempts: 0, error: null, extractionRetryable: false, automaticRetryAt: null, updatedAt: new Date() },
      });
      if (!queued.modifiedCount) return Response.json({ error: "PDF status changed. Refresh and try again." }, { status: 409 });
      return Response.json({ message: `${existingFile.name} queued to resume unfinished pages. Saved pages and rows are preserved; it will run when the current extraction finishes.` });
    }
    if (!reextract && !resetRetries && ["FAILED", "PARTIAL"].includes(previousStatus) && existingFile.extractionMode === "page-checkpoint-v1" && Number(existingFile.pageAttempts || 0) >= MAX_EXTRACTION_ATTEMPTS) {
      return Response.json({ error: `Retry limit reached after ${MAX_EXTRACTION_ATTEMPTS} extraction attempts. Review the source PDF before trying again.` }, { status: 409 });
    }
    queueLocked = await acquireExtractionLock(db, claimId);
    if (!queueLocked || await db.collection("files").findOne({ status: "EXTRACTING" }, { projection: { _id: 1 } })) {
      return Response.json({ error: "Another PDF is extracting. This PDF will wait in the queue.", code: "EXTRACTION_BUSY" }, { status: 409 });
    }
    const claimed = await db.collection("files").updateOne(
      { _id: objectId, status: previousStatus },
      { $set: { status: "EXTRACTING", extractionClaimId: claimId, error: null, extractionRetryable: false, extractionMode: "page-checkpoint-v1", extractionRunId: reextract || !existingFile.extractionRunId ? claimId : existingFile.extractionRunId, updatedAt: new Date(), ...(resetRetries ? { pageAttempts: 0 } : {}), ...(reextract ? { completedPages: [], pageAttempts: 0 } : {}) }, $inc: { attempts: 1 } },
    );
    if (!claimed.modifiedCount) return Response.json({ error: "PDF status changed. Refresh and try again." }, { status: 409 });
    extractionClaimed = true;
    logProcessing(processingOutcome({ fileName: existingFile.name }, { id: String(objectId), status: 'RUNNING' }, 'ocr', Number(existingFile.attempts || 0) + 1));
    const file = await db.collection("files").findOne({ _id: objectId });
    timer.mark("claim-and-load");
    const [buffer,skills] = await Promise.all([
      timer.measure('drive-download',()=>downloadDrivePdf(file.driveFileId, { reuseVerified: true })),
      timer.measure('db-extraction-skills',()=>getWorkspaceSkills()),
    ]);
    timer.mark("source-and-skills");
    const contentHash = pdfContentHash(buffer);
    const contentMd5 = pdfContentMd5(buffer);
    if (!reextract && file.contentHash && file.contentHash !== contentHash
      && (file.completedPages?.length || Number(file.entryCount) > 0)) {
      throw new Error('The Drive PDF changed after checkpointing. Review the source before continuing.');
    }
    const duplicateFile = await db.collection("files").findOne({
      _id: { $ne: objectId },
      contentHash,
      status: { $in: ["EXTRACTED", "DUPLICATE", "IGNORED", "REJECTED", "CANCELLED", "PARTIAL", "QUEUED", "FAILED"] },
      // Upload aliases must never block the original's unfinished pages.
      $or: [{ status: { $ne: 'DUPLICATE' } }, { duplicateOfFileId: { $exists: false } }],
    });
    if (duplicateFile) {
      const duplicateReason = `Already uploaded as ${duplicateFile.name || duplicateFile.driveFileId} (${duplicateFile.status.toLowerCase()}). Continue using the original document; no new processing is required.`;
      // A retry can still have durable reviewed/write-progress rows. Keep them.
      await db.collection("files").updateOne({ _id: objectId, status: "EXTRACTING", extractionClaimId: claimId }, {
        $set: { contentHash, status: "DUPLICATE", error: duplicateReason,
          duplicateOfFileId: duplicateFile._id, previousAction: duplicateFile.status, updatedAt: new Date() },
        $unset: { extractionClaimId: "" },
      });
      timer.finish();
      return Response.json({ message: duplicateReason });
    }
    // Retain identity even when OCR fails or only part of the PDF completes.
    await db.collection("files").updateOne({ _id: objectId, extractionClaimId: claimId }, { $set: { contentHash, contentMd5 } });
    // Known uploads are handled even when no AI provider is connected.
    const aiConnection = await requireAiConnection();
    let checkpointPage = 1;
    while (!reextract && (file.completedPages || []).includes(checkpointPage)) checkpointPage++;
    const checkpoint = !reextract ? await db.collection("pdf_extraction_pages").findOne({ fileId: objectId, runId: file.extractionRunId, contentHash, page: checkpointPage, "result.complete": true }) : null;
    const backup = !checkpoint && !reextract ? await db.collection("ai_usage").findOne({ fileId: String(objectId), runId: file.extractionRunId, contentHash, page: checkpointPage, stage: "production_page", "parsedResult.complete": true }) : null;
    const aiContext = { connection: aiConnection, fileId: String(objectId), fileName: file.name, runId: file.extractionRunId, contentHash, savedPageResult: checkpoint?.result || (backup ? { ...backup.parsedResult, page: checkpointPage } : null),
      onPagePlan: (plan, totalPages) => db.collection("files").updateOne({ _id: objectId, extractionClaimId: claimId }, { $set: { currentPage: plan.page, completedPages: plan.completedPages, totalPages } }),
    };
    await db.collection("files").updateOne({ _id: objectId, extractionClaimId: claimId }, { $set: { currentPage: checkpointPage }, $inc: { pageAttempts: 1 } });
    const result = await extractNextProductionPage(buffer, file, skills, aiContext, reextract);
    // Durable raw checkpoint before normalization or transactional row storage.
    await db.collection("pdf_extraction_pages").updateOne({ fileId: objectId, runId: file.extractionRunId, contentHash, page: result.page }, { $set: { result, updatedAt: new Date() } }, { upsert: true });
    const production = productionOnlyExtraction(result);
    const printingHeaders = []; // Header and rows are now read in the same page call.
    timer.mark("ai-extraction");
    const filenameProcess = processFromFilename(file.name);
    const extracted = applyPrintingPageHeaders(propagateProductionDates(production.entries.map((sourceEntry) => {
      const entry = repairKnownRegisterTerms(repairExtractedProcess(repairExtractedJobName(sourceEntry)));
      const inferredJobNumber = jobNumberFromText(`${entry.rawText || ""} ${entry.sourceRow || ""}`);
      return {
        ...entry,
        jobNumber: entry.jobNumber || inferredJobNumber,
        jobNumberSource: entry.jobNumber ? "ai" : inferredJobNumber ? "deterministic-raw-text" : null,
        // Keep the specific visible operation (Folding, Foiling, Perfect Binding,
        // etc.). The filename is only a fallback when the page has no process.
        processType: entry.processType,
        sourceOperationMissing: sourceEntry.operationExplicit === false || !entry.processType,
        processHint: entry.processType ? null : filenameProcess,
      };
    })), printingHeaders).map((entry, rowIndex) => ({ ...entry, rowIndex }));
    const completedPages = result.complete ? [...new Set([...result.completedPages, result.page])].sort((a, b) => a - b) : result.completedPages;
    const documentComplete = completedPages.length === result.totalPages;
    const fingerprints = extracted.map(sourceFingerprint);
    const signature = sourceSignature(fingerprints);
    const priorFiles = documentComplete && result.totalPages === 1 ? await db.collection("files").find({
      _id: { $ne: objectId },
      sourceSignature: signature,
      status: { $in: ["EXTRACTED", "DUPLICATE", "IGNORED", "REJECTED", "CANCELLED"] },
    }).limit(1).toArray() : [];
    const jobNumbers = [...new Set(extracted.map((entry) => entry.jobNumber).filter(Boolean))];
    const quantities = [...new Set(extracted.map((entry) => entry.quantity).filter((value) => Number.isFinite(value)))];
    const existingRows = fingerprints.length ? await db.collection("entries").find({
      fileId: { $ne: objectId },
      $or: [
        { sourceFingerprint: { $in: fingerprints } },
        ...(jobNumbers.length && quantities.length ? [{ jobNumber: { $in: jobNumbers }, quantity: { $in: quantities } }] : []),
      ],
    }).toArray() : [];
    const existingByFingerprint = new Map(existingRows.map((entry) => [entry.sourceFingerprint || sourceFingerprint(entry), entry]));
    const duplicateSourceFile = priorFiles[0];
    const preparedEntries = extracted.map((entry, rowIndex) => {
      const fingerprint = fingerprints[rowIndex];
      const duplicate = existingByFingerprint.get(fingerprint);
      const duplicateReason = duplicate
        ? `Already uploaded in ${duplicate.fileName || "an earlier PDF"}, row ${Number(duplicate.rowIndex ?? 0) + 1}.`
        : duplicateSourceFile ? `This machine register was already uploaded as ${duplicateSourceFile.name || duplicateSourceFile.driveFileId}.` : null;
      return { entry, rowIndex, fingerprint, duplicate, duplicateReason };
    });
    const duplicateCount = preparedEntries.filter(item => item.duplicateReason).length;
    const extractionWarnings = duplicateCount
      ? [...production.warnings, `${duplicateCount} row${duplicateCount === 1 ? "" : "s"} already uploaded.`]
      : production.warnings;
    const stored = await persistExtraction(db, {
      fileId: objectId, claimId, preparedEntries, duplicateFileId: duplicateSourceFile?._id,
      pageScope: result.page, partialPage: !result.complete,
      filePatch: {
        status: documentComplete ? "EXTRACTED" : result.complete ? "QUEUED" : "PARTIAL",
        error: result.complete ? null : `Page ${result.page} is incomplete. Valid rows saved. ${result.warnings.join("; ")}`.slice(0, 500), warnings: extractionWarnings,
        documentComplete, printingHeaders, completedPages, totalPages: result.totalPages,
        currentPage: result.page, pageAttempts: result.complete ? 0 : Number(file.pageAttempts || 0) + 1,
        extractionRetryable: false, automaticRetryAt: null,
        aiProvider: aiConnection.provider, aiModel: aiConnection.model,
        contentHash, ...(result.totalPages === 1 ? { sourceSignature: signature } : {}), extractorVersion: EXTRACTION_VERSION, updatedAt: new Date(),
      },
    });
    timer.mark("normalize-and-persist");
    timer.finish();
    const protectedMessage = stored.protectedCount ? ` ${stored.protectedCount} ERP-progress row${stored.protectedCount === 1 ? " was" : "s were"} preserved.` : "";
    if (!documentComplete) return Response.json({ message: `${stored.replacementCount} rows saved from page ${result.page}. ${completedPages.length}/${result.totalPages} pages complete. ${result.complete ? 'Next page will start automatically.' : 'Partial rows are available; resume this page after review.'}` });
    return Response.json({ message: stored.allDuplicate
      ? `${file.name} was already uploaded; all ${duplicateCount} rows were flagged as duplicates.`
      : `${stored.replacementCount} production rows ${reextract ? "re-extracted" : "extracted"} from ${file.name}.${protectedMessage}${duplicateCount ? ` ${duplicateCount} already-uploaded row${duplicateCount === 1 ? " was" : "s were"} flagged.` : ""}` });
  } catch (error) {
    timer?.finish();
    logProcessing(processingOutcome({}, { id: String(objectId || ''), status: 'BLOCKED', reason: error.message, reasonCode: error.reasonCode || 'extraction_failed', retryable: temporaryFailure(error) }, 'ocr'));
    const savedFile = db && objectId && extractionClaimed ? await db.collection("files").findOne({ _id: objectId }).catch(() => null) : null;
    if (db && objectId && extractionClaimed) await db.collection("files").updateOne({ _id: objectId, status: "EXTRACTING", extractionClaimId: claimId }, { $set: {
      status: savedFile?.entryCount ? "PARTIAL" : reextract && previousStatus ? previousStatus : "FAILED",
      error: `${reextract ? "Re-extraction failed: " : ""}${String(error.message || error)}`.slice(0, 500),
      extractionRetryable: temporaryFailure(error), automaticRetryAt: new Date(Date.now() + Math.min(30000, 2000 * 2 ** Number(savedFile?.pageAttempts || 0))),
      updatedAt: new Date(),
    }, $unset: { extractionClaimId: "" } }).catch(() => {});
    return errorResponse(error);
  } finally {
    if (queueLocked) await releaseExtractionLock(db, claimId).catch(() => {});
  }
}
