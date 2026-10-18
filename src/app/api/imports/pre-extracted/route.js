import { z } from "zod";
import { randomUUID } from 'node:crypto';
import { acquireExtractionLock, releaseExtractionLock } from '@/lib/auto-extraction.mjs';
import { prepareSuppliedImport, commitSuppliedImport, suppliedImportReport } from "@/lib/supplied-import.mjs";
import bundledData from "@/data/pre-extracted-production.json";
import { database } from "@/lib/mongodb";
import { errorResponse } from "@/lib/http";
import { extractionResultSchema } from "@/lib/extraction-schema";
import { pdfContentHash, sourceFingerprint, sourceSignature } from "@/lib/duplicate-detection";
import { downloadDrivePdf } from "@/lib/drive";
import { repairExtractedJobName, repairExtractedProcess, repairKnownRegisterTerms } from "@/lib/production-auto-match";
import { hasErpSession } from "@/lib/erp";
import { propagateProductionDates } from "@/lib/production-date.mjs";
import { propagatePageOperations } from "@/lib/source-operation.mjs";
import { rowIdentity } from "@/lib/row-identity.mjs";
import { suggestLearnedRules } from "@/lib/learned-rules.mjs";

export const runtime = "nodejs";
export const maxDuration = 300;

const IMPORT_VERSION = "supplied-json-2026-10-02-v2";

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
  const propagated = propagatePageOperations(document);
  const parsed = extractionResultSchema.parse({
    complete: document.complete,
    warnings: document.warnings || [],
    entries: propagated.map(normalizeEntry),
  });
  return { ...parsed, entries: propagateProductionDates(parsed.entries).map((entry, index) => ({ ...entry, sourceOperationMissing: !propagated[index].processType, processSource: propagated[index].processSource })) };
}

export async function POST(request) {
  let db, locked = false;
  const owner = randomUUID();
  try {
    if (!(await hasErpSession())) return Response.json({ error: "Paras ERP login required." }, { status: 401 });
    const input = z.object({
      fileIds: z.record(z.string(), z.string()),
      sourceChecks: z.record(z.string(), z.object({ pageCount: z.number().int().positive(), rowCount: z.number().int().positive(), confirmed: z.boolean() })),
      preserveProtectedIds: z.record(z.string(), z.array(z.string())).optional(),
      preflight: z.boolean().optional(),
      sourceDocuments: z.array(z.enum(["printing__1_.pdf", "post_press__1_.pdf", "binding__2_.pdf"])).min(1).optional(),
    }).parse(await request.json());
    db = await database();
    const documents = bundledData.documents.filter(document => !input.sourceDocuments || input.sourceDocuments.includes(document.fileName)).map(document => ({ ...document, ...parsedDocument(document) }));
    const plans = await prepareSuppliedImport(db, documents, input);
    if (input.preflight) return Response.json({ results: plans.map(plan => suppliedImportReport(plan)), message: "Preflight complete. No rows changed." });
    locked = await acquireExtractionLock(db, owner);
    if (!locked) return Response.json({ error: 'A PDF is processing. Wait for its current page to finish before importing JSON.' }, { status: 409 });
    // Supplied JSON is another entry point: retain the same binary identity as
    // OCR imports, and never use this route to reopen a duplicate source PDF.
    const hashes = new Set();
    for (const plan of plans.filter(plan => plan.status === 'READY')) {
      plan.contentHash = plan.file.contentHash || pdfContentHash(await downloadDrivePdf(plan.file.driveFileId, { reuseVerified: true }));
      const duplicate = await db.collection('files').findOne({ _id: { $ne: plan.file._id }, contentHash: plan.contentHash,
        $or: [{ status: { $ne: 'DUPLICATE' } }, { duplicateOfFileId: { $exists: false } }] });
      if (duplicate || hashes.has(plan.contentHash)) throw new Error(`This document was already uploaded${duplicate?.name ? ` as ${duplicate.name}` : ''}. Use the original document; no repeated entries will be imported.`);
      hashes.add(plan.contentHash);
    }
    const ruleGroups = { 'printing__1_.pdf': 'printing', 'post_press__1_.pdf': 'post-press', 'binding__2_.pdf': 'binding' };
    const storedRules = await db.collection('learned_rules').find({ active: true, group: { $in: Object.values(ruleGroups) } }).limit(2000).toArray();
    const results = [];
    for (const plan of plans) {
      results.push(await commitSuppliedImport(db, plan, (entry, rowIndex, now) => ({
        ...entry, fileId: plan.file._id, driveFileId: plan.file.driveFileId, fileName: plan.file.name,
        sourceGroup: ruleGroups[plan.document.fileName], sourceParty: entry.clientName,
        learnedRuleSuggestions: suggestLearnedRules({ ...entry, sourceGroup: ruleGroups[plan.document.fileName], sourceParty: entry.clientName }, storedRules).suggestions,
        appliedRules: suggestLearnedRules({ ...entry, sourceGroup: ruleGroups[plan.document.fileName], sourceParty: entry.clientName }, storedRules).applied,
        rowId: rowIdentity({ ...entry, fileId: plan.file._id, rowIndex }), rowIndex,
        extractorVersion: IMPORT_VERSION, sourceDocument: plan.document.fileName,
        documentComplete: plan.document.complete, documentWarnings: plan.document.warnings,
        originalSource: entry, extractedQuantity: entry.quantity, sourceFingerprint: sourceFingerprint({ ...entry, rowIndex }),
        status: "PENDING_REVIEW", reviewed: false, createdAt: now, updatedAt: now,
      }), IMPORT_VERSION, loaded => sourceSignature(loaded.map(sourceFingerprint))));
    }
    const importedRows = results.reduce((sum, result) => sum + (result.rows || 0), 0);
    return Response.json({ importedRows, results, message: `${importedRows} JSON rows imported; protected rows preserved. No AI extraction used.` });
  } catch (error) {
    return errorResponse(error, 400);
  } finally { if (locked) await releaseExtractionLock(db, owner); }
}
