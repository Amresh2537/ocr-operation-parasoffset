import { z } from "zod";
import { verifyErpOtp } from "@/lib/erp";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(request) {
  try {
    const { otp } = z.object({ otp: z.string().regex(/^\d{4,8}$/) }).parse(await request.json());
    await verifyErpOtp(otp);
    return Response.json({ message: "Paras Offset WhatsApp login successful." });
  } catch (error) { return errorResponse(error, 400); }
}
