export const EXTRACTION_STALE_AFTER_MS = 15 * 60 * 1000;
export const MAX_EXTRACTION_ATTEMPTS = 3;

export function canRetryExtraction(file) {
  return file?.status === "FAILED" && Number(file.attempts || 0) < MAX_EXTRACTION_ATTEMPTS;
}

export async function recoverStaleExtractions(db, now = new Date()) {
  const staleBefore = new Date(now.getTime() - EXTRACTION_STALE_AFTER_MS);
  const result = await db.collection("files").updateMany(
    { status: "EXTRACTING", updatedAt: { $lt: staleBefore } },
    {
      $set: {
        status: "FAILED",
        error: "Extraction was interrupted or timed out. Review the document and retry it manually.",
        recoveredAt: now,
        updatedAt: now,
      },
    },
  );
  return result.modifiedCount;
}
