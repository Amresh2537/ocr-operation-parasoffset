export const EXTRACTION_STALE_AFTER_MS = 15 * 60 * 1000;
export const MAX_EXTRACTION_ATTEMPTS = 3;

export function canRetryExtraction(file) {
  return ["FAILED", "PARTIAL"].includes(file?.status) && (file.extractionMode !== "page-checkpoint-v1" || Number(file.pageAttempts || 0) < MAX_EXTRACTION_ATTEMPTS);
}

export async function recoverStaleExtractions(db, now = new Date()) {
  const staleBefore = new Date(now.getTime() - EXTRACTION_STALE_AFTER_MS);
  const result = await db.collection("files").updateMany(
    { status: "EXTRACTING", updatedAt: { $lt: staleBefore } },
    {
      $set: {
        status: "FAILED",
        error: "Extraction was interrupted or timed out. The unfinished page will resume within retry limits.",
        extractionRetryable: true,
        automaticRetryAt: now,
        recoveredAt: now,
        updatedAt: now,
      },
    },
  );
  await db.collection("files").updateMany(
    { status: "FAILED", recoveredAt: now, entryCount: { $gt: 0 } },
    { $set: { status: "PARTIAL", error: "Extraction was interrupted. Saved rows are preserved; resume the unfinished page." } },
  );
  return result.modifiedCount;
}
