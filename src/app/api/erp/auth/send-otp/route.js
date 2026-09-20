import { z } from "zod";
import { sendErpOtp } from "@/lib/erp";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";

export async function POST(request) {
  try {
    const { phone } = z.object({ phone: z.string().min(10).max(20) }).parse(await request.json());
    await sendErpOtp(phone);
    return Response.json({ message: "OTP WhatsApp par bhej diya gaya hai." });
  } catch (error) { return errorResponse(error, 400); }
}
