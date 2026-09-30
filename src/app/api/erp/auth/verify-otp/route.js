import { z } from "zod";
import { verifyErpOtp } from "@/lib/erp";
import { errorResponse } from "@/lib/http";
import { clearSelectedMode } from "@/lib/mode";

export const runtime = "nodejs";

export async function POST(request) {
  try {
    const { otp } = z.object({ otp: z.string().regex(/^\d{4,8}$/) }).parse(await request.json());
    await verifyErpOtp(otp);
    // A fresh ERP login must choose its workspace again. This also handles a
    // session that expired while the previous mode cookie was still present.
    await clearSelectedMode();
    return Response.json({ message: "Paras Offset WhatsApp login successful." });
  } catch (error) { return errorResponse(error, 400); }
}
