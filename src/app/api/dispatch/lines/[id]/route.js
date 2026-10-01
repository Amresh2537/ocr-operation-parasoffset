import { z } from "zod";
import { database } from "@/lib/mongodb";
import { canAccessDispatch } from "@/lib/mode";
import { erpSession } from "@/lib/erp";
import { errorResponse } from "@/lib/http";
import { evaluateDispatchLine, postDispatchLine, rejectDispatchLine, saveDispatchOverride, verifyDispatchLine } from "@/lib/dispatch-processing";

export const runtime = "nodejs";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("override"), version: z.number().int().nonnegative(), values: z.object({ challanNo: z.string().trim().max(300).optional(), jobCardNo: z.string().trim().max(100).optional(), orderId: z.number().int().positive().optional(), serialReference: z.string().trim().max(100).optional(), linkedDnNos: z.string().trim().max(500).optional() }).strict(), quantitySplits: z.array(z.object({ orderId: z.number().int().positive(), quantity: z.number().positive() })).max(50).default([]), confirmQuantityException: z.boolean().default(false), note: z.string().max(1000).default(""), processWithUpload: z.boolean().default(false) }),
  z.object({ action: z.literal("post"), version: z.number().int().nonnegative() }),
  z.object({ action: z.literal("verify") }),
  z.object({ action: z.literal("evaluate") }),
  z.object({ action: z.literal("reject"), version: z.number().int().nonnegative(), reason: z.string().trim().min(1).max(1000) }),
]);

export async function POST(request, { params }) {
  if (!(await canAccessDispatch())) return Response.json({ error: "Dispatch administrator access required." }, { status: 403 });
  try {
    const { id } = await params;
    const input = schema.parse(await request.json());
    const session = await erpSession();
    const actor = { type: "user", userId: session?.user?.userId, phone: session?.user?.phone };
    const db = await database();
    let line;
    if (input.action === "override") line = await saveDispatchOverride(db, id, input, actor);
    if (input.action === "post") line = await postDispatchLine(db, id, { actor, expectedVersion: input.version });
    if (input.action === "verify") line = await verifyDispatchLine(db, id, { actor });
    if (input.action === "evaluate") line = await evaluateDispatchLine(db, id, { actor, autoPost: false });
    if (input.action === "reject") line = await rejectDispatchLine(db, id, input, actor);
    return Response.json({ id: String(line._id), state: line.processingState, version: line.version, flags: line.flags || [] });
  } catch (error) { return errorResponse(error, 400); }
}
