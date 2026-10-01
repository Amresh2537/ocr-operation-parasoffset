import bundledData from "@/data/pre-extracted-production.json";
import { database } from "@/lib/mongodb";
import { errorResponse } from "@/lib/http";
import { extractionResultSchema } from "@/lib/extraction-schema";
import { sourceFingerprint, sourceSignature } from "@/lib/duplicate-detection";
import { repairExtractedJobName, repairExtractedProcess, repairKnownRegisterTerms } from "@/lib/production-auto-match";
import { hasErpSession } from "@/lib/erp";
import { propagateProductionDates } from "@/lib/production-date.mjs";
import { rowIdentity } from "@/lib/row-identity.mjs";

export const runtime = "nodejs";
export const maxDuration = 300;

const IMPORT_VERSION = "supplied-json-2026-09-20-v1";
const FILE_ALIASES = new Map([
  ["printing(1).pdf", "printing-v2.pdf"],
  ["binding.pdf", "binding-v2.pdf"],
  ["binding (1).pdf", "binding-2-v2.pdf"],
  ["post press.pdf", "post-press-v2.pdf"],
]);
const PROTECTED_STATUSES = ["MATCHED", "SENDING", "VERIFICATION_REQUIRED", "SAVED", "TRIAL_SAVED"];

function normalizeEntry(entry) {
  const combinedJobs = Array.isArray(entry.jobNumber) ? entry.jobNumber.filter(Number.isSafeInteger) : [];
  const combinedWarning = combinedJobs.length > 1
    ? `Source section contains combined Job Numbers ${combinedJobs.join("+")}; ${combinedJobs[0]} is used as the primary Job No. for ERP review.`
    : null;
  return repairKnownRegisterTerms(repairExtractedProcess(repairExtractedJobName({
    ...entry,
    jobNameSearch: entry.jobNameSearch || null,
    jobNumber: combinedJobs.length ? combinedJobs[0] : entry.jobNumber,
    reference: combinedJobs.length > 1
      ? [entry.reference, `Combined Job Nos ${combinedJobs.join("+")}`].filter(Boolean).join("; ")
      : entry.reference,
    uncertainties: [...new Set([...(entry.uncertainties || []), combinedWarning].filter(Boolean))],
  })));
}

function parsedDocument(document) {
  const parsed = extractionResultSchema.parse({
    complete: document.complete,
    warnings: document.warnings || [],
    entries: (document.entries || []).map(normalizeEntry),
  });
  return { ...parsed, entries: propagateProductionDates(parsed.entries) };
}

export async function POST() {
  try {
    if (!(await hasErpSession())) return Response.json({ error: "Paras ERP login required." }, { status: 401 });
    const db = await database();
    const results = [];
    let importedRows = 0;

    for (const document of bundledData.documents || []) {
      const targetName = FILE_ALIASES.get(document.fileName) || document.fileName;
      const file = await db.collection("files").findOne({ name: targetName }, { sort: { updatedAt: -1 } });
      if (!file) {
        results.push({ fileName: targetName, status: "MISSING", rows: 0 });
        continue;
      }

      const protectedCount = await db.collection("entries").countDocuments({
        fileId: file._id,
        status: { $in: PROTECTED_STATUSES },
      });
      if (protectedCount) {
        results.push({ fileName: targetName, status: "SKIPPED_PROTECTED", rows: 0 });
        continue;
      }

      const parsed = parsedDocument(document);
      const fingerprints = parsed.entries.map((entry, rowIndex) => sourceFingerprint({ ...entry, rowIndex }));
      const signature = sourceSignature(fingerprints);
      const now = new Date();

      await db.collection("entries").deleteMany({ fileId: file._id });
      if (parsed.entries.length) {
        await db.collection("entries").insertMany(parsed.entries.map((entry, rowIndex) => ({
          ...entry,
          fileId: file._id,
          rowId: rowIdentity({ ...entry, fileId: file._id, rowIndex }),
          driveFileId: file.driveFileId,
          fileName: targetName,
          rowIndex,
          extractorVersion: IMPORT_VERSION,
          documentComplete: parsed.complete,
          documentWarnings: parsed.warnings,
          originalSource: entry,
          sourceFingerprint: fingerprints[rowIndex],
          status: "PENDING_REVIEW",
          reviewed: false,
          createdAt: now,
          updatedAt: now,
        })));
      }

      await db.collection("files").updateOne({ _id: file._id }, { $set: {
        status: "EXTRACTED",
        error: null,
        entryCount: parsed.entries.length,
        duplicateCount: 0,
        warnings: parsed.warnings,
        documentComplete: parsed.complete,
        sourceSignature: signature,
        extractorVersion: IMPORT_VERSION,
        preExtractedImportedAt: now,
        updatedAt: now,
      } });

      // A renamed Drive file keeps its Drive ID. Remove only non-ERP rows from
      // an older failed/duplicate copy so the dashboard does not show it twice.
      const superseded = await db.collection("files").find({
        _id: { $ne: file._id },
        driveFileId: file.driveFileId,
        status: { $in: ["QUEUED", "FAILED", "DUPLICATE", "EXTRACTED"] },
      }).toArray();
      for (const prior of superseded) {
        const priorProtected = await db.collection("entries").countDocuments({
          fileId: prior._id,
          status: { $in: PROTECTED_STATUSES },
        });
        if (!priorProtected) {
          await db.collection("entries").deleteMany({ fileId: prior._id });
          await db.collection("files").updateOne({ _id: prior._id }, { $set: {
            status: "DUPLICATE",
            entryCount: 0,
            error: `Superseded by ${targetName} supplied JSON import.`,
            duplicateOfFileId: file._id,
            updatedAt: now,
          } });
        }
      }

      importedRows += parsed.entries.length;
      results.push({ fileName: targetName, status: "IMPORTED", rows: parsed.entries.length });
    }

    const missing = results.filter((result) => result.status === "MISSING").map((result) => result.fileName);
    const protectedFiles = results.filter((result) => result.status === "SKIPPED_PROTECTED").map((result) => result.fileName);
    const details = [
      missing.length ? `Scan Drive first for: ${missing.join(", ")}.` : "",
      protectedFiles.length ? `Existing ERP-progress rows were protected for: ${protectedFiles.join(", ")}.` : "",
    ].filter(Boolean).join(" ");

    return Response.json({
      importedRows,
      results,
      message: `${importedRows} supplied rows imported without an OpenAI call.${details ? ` ${details}` : ""}`,
    });
  } catch (error) {
    return errorResponse(error, 400);
  }
}
