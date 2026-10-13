import "server-only";
import { listDrivePdfs } from "@/lib/drive";
import { MAX_PDF_BYTES } from "@/lib/config";
import { EXTRACTION_VERSION } from "@/lib/prompt";
import { driveFolderLink } from "@/lib/drive-folder-selection.mjs";

export async function scanDriveFolder(db, driveLink) {
  const folder = driveFolderLink(driveLink);
  // Save even an empty folder so future uploads can be found without a browser.
  if (folder) await db.collection('pdf_automation_sources').updateOne({ _id: folder }, { $setOnInsert: { createdAt: new Date(), lastCheckedAt: new Date(0) } }, { upsert: true });
  const driveFiles = await listDrivePdfs(driveLink);
  let skippedLarge = 0;
  const now = new Date();
  const updates = driveFiles.map(item => {
    const size = item.size == null ? null : Number(item.size);
    const tooLarge = size != null && size > MAX_PDF_BYTES;
    if (tooLarge) skippedLarge += 1;
    return { updateOne: {
      filter: { driveFileId: item.id, modifiedTime: item.modifiedTime || "unknown" },
      update: { $setOnInsert: {
        driveFileId: item.id, name: item.name || `${item.id}.pdf`, mimeType: item.mimeType,
        size, modifiedTime: item.modifiedTime || "unknown", sourceLink: driveLink,
        status: tooLarge ? "FAILED" : "QUEUED", error: tooLarge ? "PDF exceeds the 15 MB extraction limit." : null,
        extractorVersion: EXTRACTION_VERSION, createdAt: now, updatedAt: now,
      } },
      upsert: true,
    } };
  });
  const result = updates.length ? await db.collection("files").bulkWrite(updates, { ordered: false }) : { upsertedCount: 0 };
  const added = result.upsertedCount;
  if (folder) await db.collection('pdf_automation_sources').updateOne({ _id: folder }, { $set: { lastCheckedAt: now, lastAdded: added, error: null } });
  return { added, known: driveFiles.length - added, skippedLarge, checkedAt: now.toISOString() };
}
