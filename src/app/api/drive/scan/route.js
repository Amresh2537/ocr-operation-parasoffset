import { z } from "zod";
import { scanDriveFolder } from "@/lib/scan-drive-folder";
import { database } from "@/lib/mongodb";
import { errorResponse } from "@/lib/http";
import { hasErpSession } from "@/lib/erp";

export const runtime = "nodejs";
export const maxDuration = 120;

const requestSchema = z.object({ driveLink: z.string().url().max(1000) });

export async function POST(request) {
  try {
    if (!(await hasErpSession())) return Response.json({ error: "Paras ERP login required." }, { status: 401 });
    const { driveLink } = requestSchema.parse(await request.json());
    const { added, known, skippedLarge, checkedAt } = await scanDriveFolder(await database(), driveLink);
    return Response.json({ added, known, skippedLarge, checkedAt, message: `${added} new PDF${added === 1 ? "" : "s"} queued. ${known} already known.${skippedLarge ? ` ${skippedLarge} oversized.` : ""}` });
  } catch (error) { return errorResponse(error, 400); }
}
