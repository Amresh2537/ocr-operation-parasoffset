import { randomUUID } from "node:crypto";
import { acquireExtractionLock, releaseExtractionLock } from "@/lib/auto-extraction.mjs";
import { persistExtraction } from "@/lib/extraction-store.mjs";
import { jsonOnlySource } from "@/lib/production-view.mjs";
import { requireAiConnection } from "@/lib/ai-settings";
import { ObjectId } from "mongodb";
import { database } from "@/lib/mongodb";
import { downloadDrivePdf } from "@/lib/drive";
import { extractProductionPdf, extractPrintingHeaders } from "@/lib/extractor";
import { errorResponse } from "@/lib/http";
import { EXTRACTION_VERSION } from "@/lib/prompt";
import { jobNumberFromText, processFromFilename, repairExtractedJobName, repairExtractedProcess, repairKnownRegisterTerms } from "@/lib/production-auto-match";
import { pdfContentHash, sourceFingerprint, sourceSignature } from "@/lib/duplicate-detection";
import { hasErpSession } from "@/lib/erp";
import { MAX_EXTRACTION_ATTEMPTS, recoverStaleExtractions } from "@/lib/extraction-policy";
import { getWorkspaceSkills } from "@/lib/workspace-skills";
import { propagateProductionDates } from "@/lib/production-date.mjs";
import { createStepTimer } from "@/lib/step-timing.mjs";
import { applyPrintingPageHeaders, looksLikePrintingProductionRow } from "@/lib/printing-page.mjs";

export const runtime = "nodejs";
export const maxDuration = 300;


export async function POST(request, { params }) {
  let db;
  let objectId;
  let previousStatus = null;
  let reextract = false;
  let timer;
  let extractionClaimed = false;
  let queueLocked = false;
  let automatic = false;
  const claimId = randomUUID();
  try {
    if (!(await hasErpSession())) return Response.json({ error: "Paras ERP login required." }, { status: 401 });
    const { id } = await params;
    timer = createStepTimer("extract", id);
    if (!ObjectId.isValid(id)) return Response.json({ error: "Invalid queue item." }, { status: 400 });
    if (request.headers.get("content-type")?.includes("application/json")) {
      const body = await request.json();
      reextract = body?.reextract === true;
      automatic = body?.automatic === true;
    }
    objectId = new ObjectId(id);
    db = await database();
    await recoverStaleExtractions(db);
    const existingFile = await db.collection("files").findOne({ _id: objectId });
    if (!existingFile) return Response.json({ error: "PDF queue item not found." }, { status: 404 });
    if (jsonOnlySource(existingFile)) return Response.json({ error: "This source PDF uses supplied JSON only. AI extraction, retry and re-extraction are disabled." }, { status: 409 });
    previousStatus = existingFile.status;
    const allowedStatuses = automatic ? ["QUEUED"] : reextract ? ["EXTRACTED"] : ["QUEUED", "FAILED"];
    if (!allowedStatuses.includes(previousStatus)) {
      return Response.json({ error: reextract ? "Only an extracted PDF can be re-extracted." : "This PDF is already running or extracted." }, { status: 409 });
    }
    if (!reextract && previousStatus === "FAILED" && Number(existingFile.attempts || 0) >= MAX_EXTRACTION_ATTEMPTS) {
      return Response.json({ error: `Retry limit reached after ${MAX_EXTRACTION_ATTEMPTS} extraction attempts. Review the source PDF before trying again.` }, { status: 409 });
    }
    const aiConnection = await requireAiConnection();
    queueLocked = await acquireExtractionLock(db, claimId);
    if (!queueLocked || await db.collection("files").findOne({ status: "EXTRACTING" }, { projection: { _id: 1 } })) {
      return Response.json({ error: "Another PDF is extracting. This PDF will wait in the queue.", code: "EXTRACTION_BUSY" }, { status: 409 });
    }
    const claimed = await db.collection("files").updateOne(
      { _id: objectId, status: previousStatus },
      { $set: { status: "EXTRACTING", extractionClaimId: claimId, error: null, updatedAt: new Date() }, $inc: { attempts: 1 } },
    );
    if (!claimed.modifiedCount) return Response.json({ error: "PDF status changed. Refresh and try again." }, { status: 409 });
    extractionClaimed = true;
    const file = await db.collection("files").findOne({ _id: objectId });
    timer.mark("claim-and-load");
    const buffer = await downloadDrivePdf(file.driveFileId);
    timer.mark("drive-download");
    const contentHash = pdfContentHash(buffer);
    const duplicateFile = await db.collection("files").findOne({
      _id: { $ne: objectId },
      contentHash,
      status: { $in: ["EXTRACTED", "DUPLICATE"] },
    });
    if (duplicateFile && !reextract) {
      const duplicateReason = `Already uploaded as ${duplicateFile.name || duplicateFile.driveFileId}.`;
      // A retry can still have durable reviewed/write-progress rows. Keep them.
      await db.collection("files").updateOne({ _id: objectId, status: "EXTRACTING", extractionClaimId: claimId }, {
        $set: { contentHash, status: "DUPLICATE", error: duplicateReason,
          duplicateOfFileId: duplicateFile._id, updatedAt: new Date() },
        $unset: { extractionClaimId: "" },
      });
      timer.finish();
      return Response.json({ message: duplicateReason });
    }
    const skills = await getWorkspaceSkills();
    const aiContext = { connection: aiConnection, fileId: String(objectId), fileName: file.name };
    const printingHeaders = /print/i.test(file.name) ? await extractPrintingHeaders(buffer, file.name, aiContext) : [];
    const result = await extractProductionPdf(buffer, file.name, skills, aiContext);
    timer.mark("ai-extraction");
    const filenameProcess = processFromFilename(file.name);
    const extracted = applyPrintingPageHeaders(propagateProductionDates(result.entries.map((sourceEntry) => {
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
    })), printingHeaders).filter(looksLikePrintingProductionRow).map((entry, rowIndex) => ({ ...entry, rowIndex }));
    if (!result.complete || !extracted.length) {
      throw new Error(`Incomplete extraction: ${result.warnings.join("; ") || "no production rows found"}`);
    }
    const fingerprints = extracted.map(sourceFingerprint);
    const signature = sourceSignature(fingerprints);
    const priorFiles = await db.collection("files").find({
      _id: { $ne: objectId },
      sourceSignature: signature,
      status: { $in: ["EXTRACTED", "DUPLICATE"] },
    }).limit(1).toArray();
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
      ? [...result.warnings, `${duplicateCount} row${duplicateCount === 1 ? "" : "s"} already uploaded.`]
      : result.warnings;
    const stored = await persistExtraction(db, {
      fileId: objectId, claimId, preparedEntries, duplicateFileId: duplicateSourceFile?._id,
      filePatch: {
        status: "EXTRACTED", error: null, warnings: extractionWarnings,
        documentComplete: true, printingHeaders,
        aiProvider: aiConnection.provider, aiModel: aiConnection.model,
        contentHash, sourceSignature: signature, extractorVersion: EXTRACTION_VERSION, updatedAt: new Date(),
      },
    });
    timer.mark("normalize-and-persist");
    timer.finish();
    const protectedMessage = stored.protectedCount ? ` ${stored.protectedCount} ERP-progress row${stored.protectedCount === 1 ? " was" : "s were"} preserved.` : "";
    return Response.json({ message: stored.allDuplicate
      ? `${file.name} was already uploaded; all ${duplicateCount} rows were flagged as duplicates.`
      : `${stored.replacementCount} production rows ${reextract ? "re-extracted" : "extracted"} from ${file.name}.${protectedMessage}${duplicateCount ? ` ${duplicateCount} already-uploaded row${duplicateCount === 1 ? " was" : "s were"} flagged.` : ""}` });
  } catch (error) {
    timer?.finish();
    if (db && objectId && extractionClaimed) await db.collection("files").updateOne({ _id: objectId, status: "EXTRACTING", extractionClaimId: claimId }, { $set: {
      status: reextract && previousStatus ? previousStatus : "FAILED",
      error: `${reextract ? "Re-extraction failed: " : ""}${String(error.message || error)}`.slice(0, 500),
      updatedAt: new Date(),
    }, $unset: { extractionClaimId: "" } }).catch(() => {});
    return errorResponse(error);
  } finally {
    if (queueLocked) await releaseExtractionLock(db, claimId).catch(() => {});
  }
}
