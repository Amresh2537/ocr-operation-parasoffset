import { ObjectId } from "mongodb";
import { database } from "@/lib/mongodb";
import { downloadDrivePdf } from "@/lib/drive";
import { errorResponse } from "@/lib/http";
import { requireErpSession } from "@/lib/erp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

export async function GET(_request, { params }) {
  try {
    await requireErpSession();
    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new Error("Invalid PDF queue item.");
    const file = await (await database({ ensureIndexes: false, interactive: true })).collection("files").findOne({ _id: new ObjectId(id) });
    if (!file) throw new Error("PDF queue item not found.");
    const buffer = await downloadDrivePdf(file.driveFileId, { reuseVerified: true, timeoutMs: 120_000 });
    const name = String(file.name || "source.pdf").replace(/["\r\n]/g, "");
    // Headers must be Latin-1; preserve Hindi and other Unicode names via RFC 5987.
    const safeName = name.replace(/[^\x20-\x7e]|\\/g, "_");
    const encodedName = encodeURIComponent(name).replace(/['()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
    return new Response(buffer, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(buffer.length),
        "Content-Disposition": `inline; filename="${safeName}"; filename*=UTF-8''${encodedName}`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT') return errorResponse(Object.assign(new Error('PDF download timed out. Retry loading the PDF.'), { status: 504, reasonCode: 'pdf_download_timeout' }));
    return errorResponse(error, 404);
  }
}
