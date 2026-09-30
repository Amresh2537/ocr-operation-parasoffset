import { ObjectId } from "mongodb";
import { database } from "@/lib/mongodb";
import { downloadDrivePdf } from "@/lib/drive";
import { errorResponse } from "@/lib/http";
import { requireErpSession } from "@/lib/erp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request, { params }) {
  try {
    await requireErpSession();
    const { id } = await params;
    if (!ObjectId.isValid(id)) throw new Error("Invalid PDF queue item.");
    const file = await (await database()).collection("files").findOne({ _id: new ObjectId(id) });
    if (!file) throw new Error("PDF queue item not found.");
    const buffer = await downloadDrivePdf(file.driveFileId);
    const safeName = String(file.name || "source.pdf").replace(/["\r\n]/g, "");
    return new Response(buffer, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${safeName}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return errorResponse(error, 404);
  }
}
