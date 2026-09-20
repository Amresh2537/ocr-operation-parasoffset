import { ObjectId } from "mongodb";
import { database } from "@/lib/mongodb";
import { downloadDrivePdf } from "@/lib/drive";
import { extractProductionPdf } from "@/lib/extractor";
import { errorResponse } from "@/lib/http";
import { EXTRACTION_VERSION } from "@/lib/prompt";
import { processFromFilename } from "@/lib/production-auto-match";
import { pdfContentHash, sourceFingerprint, sourceSignature } from "@/lib/duplicate-detection";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(_request, { params }) {
  let db;
  let objectId;
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return Response.json({ error: "Invalid queue item." }, { status: 400 });
    objectId = new ObjectId(id);
    db = await database();
    const claimed = await db.collection("files").updateOne(
      { _id: objectId, status: { $in: ["QUEUED", "FAILED"] } },
      { $set: { status: "EXTRACTING", error: null, updatedAt: new Date() }, $inc: { attempts: 1 } },
    );
    if (!claimed.modifiedCount) return Response.json({ error: "This PDF is already running or extracted." }, { status: 409 });
    const file = await db.collection("files").findOne({ _id: objectId });
    const buffer = await downloadDrivePdf(file.driveFileId);
    const contentHash = pdfContentHash(buffer);
    const duplicateFile = await db.collection("files").findOne({
      _id: { $ne: objectId },
      contentHash,
      status: { $in: ["EXTRACTED", "DUPLICATE"] },
    });
    if (duplicateFile) {
      const duplicateReason = `Already uploaded as ${duplicateFile.name || duplicateFile.driveFileId}.`;
      await Promise.all([
        db.collection("entries").deleteMany({ fileId: objectId }),
        db.collection("files").updateOne({ _id: objectId }, { $set: {
          contentHash, status: "DUPLICATE", error: duplicateReason,
          duplicateOfFileId: duplicateFile._id, updatedAt: new Date(),
        } }),
      ]);
      return Response.json({ message: duplicateReason });
    }
    const result = await extractProductionPdf(buffer, file.name);
    const filenameProcess = processFromFilename(file.name);
    const extracted = result.entries.map((entry) => ({
      ...entry,
      processType: filenameProcess || entry.processType,
    }));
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
    const duplicateCount = preparedEntries.filter((item) => item.duplicateReason).length;
    await db.collection("entries").deleteMany({ fileId: objectId });
    if (result.entries.length) {
      const now = new Date();
      await db.collection("entries").insertMany(preparedEntries.map(({ entry, rowIndex, fingerprint, duplicate, duplicateReason }) => ({
        ...entry,
        fileId: objectId, driveFileId: file.driveFileId, fileName: file.name,
        rowIndex, extractorVersion: EXTRACTION_VERSION, documentComplete: result.complete,
        documentWarnings: result.warnings, originalSource: entry, sourceFingerprint: fingerprint,
        status: duplicateReason ? "DUPLICATE" : "PENDING_REVIEW",
        duplicateReason, duplicateOfEntryId: duplicate?._id || null, duplicateOfFileId: duplicate?.fileId || duplicateSourceFile?._id || null,
        reviewed: false, createdAt: now, updatedAt: now,
      })));
    }
    const allDuplicate = result.entries.length > 0 && duplicateCount === result.entries.length;
    const extractionWarnings = duplicateCount
      ? [...result.warnings, `${duplicateCount} row${duplicateCount === 1 ? "" : "s"} already uploaded.`]
      : result.warnings;
    await db.collection("files").updateOne({ _id: objectId }, { $set: {
      status: allDuplicate ? "DUPLICATE" : result.complete && result.entries.length ? "EXTRACTED" : "FAILED",
      error: allDuplicate ? "This machine register was already uploaded." : result.complete && result.entries.length ? null : `Incomplete extraction: ${result.warnings.join("; ") || "no rows found"}`,
      entryCount: result.entries.length, duplicateCount, warnings: extractionWarnings, documentComplete: result.complete,
      contentHash, sourceSignature: signature, extractorVersion: EXTRACTION_VERSION, updatedAt: new Date(),
    } });
    return Response.json({ message: allDuplicate
      ? `${file.name} was already uploaded; all ${duplicateCount} rows were flagged as duplicates.`
      : `${result.entries.length} production rows extracted from ${file.name}.${duplicateCount ? ` ${duplicateCount} already-uploaded row${duplicateCount === 1 ? " was" : "s were"} flagged.` : ""}` });
  } catch (error) {
    if (db && objectId) await db.collection("files").updateOne({ _id: objectId }, { $set: { status: "FAILED", error: String(error.message || error).slice(0, 500), updatedAt: new Date() } });
    return errorResponse(error);
  }
}
