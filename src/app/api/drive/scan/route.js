import { z } from "zod";
import { listDrivePdfs } from "@/lib/drive";
import { database } from "@/lib/mongodb";
import { errorResponse } from "@/lib/http";
import { MAX_PDF_BYTES } from "@/lib/config";
import { EXTRACTION_VERSION } from "@/lib/prompt";
import { hasErpSession } from "@/lib/erp";

export const runtime = "nodejs";

const requestSchema = z.object({ driveLink: z.string().url().max(1000) });

export async function POST(request) {
  try {
    if (!(await hasErpSession())) return Response.json({ error: "Paras ERP login required." }, { status: 401 });
    const { driveLink } = requestSchema.parse(await request.json());
    const [db, driveFiles] = await Promise.all([database(), listDrivePdfs(driveLink)]);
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
    return Response.json({ added, known: driveFiles.length - added, skippedLarge, checkedAt: now.toISOString(), message: `${added} new PDF${added === 1 ? "" : "s"} queued. ${driveFiles.length - added} already known.${skippedLarge ? ` ${skippedLarge} oversized.` : ""}` });
  } catch (error) { return errorResponse(error, 400); }
}
