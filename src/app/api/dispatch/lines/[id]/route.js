import { dispatchPostingStatus } from '@/lib/dispatch-posting-status.mjs';
import { effectiveDispatchSource } from '@/lib/dispatch-effective-source.mjs';
import { z } from "zod";
import { ObjectId } from "mongodb";
import { database } from "@/lib/mongodb";
import { canAccessDispatch } from "@/lib/mode";
import { erpSession } from "@/lib/erp";
import { errorResponse } from "@/lib/http";
import { forceCloseDispatchLine, submitManualDispatchLine, previewManualDispatchLine, approveAndSubmitDispatchLine, evaluateDispatchLine, postDispatchLine, rejectDispatchLine, saveDispatchOverride, verifyDispatchLine } from "@/lib/dispatch-processing";
import { prepareReviewedInvoiceBilling } from '@/lib/dispatch-invoice-billing';

export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET(request, { params }) {
  if (!(await canAccessDispatch())) return Response.json({ error: "Dispatch access required." }, { status: 403 });
  try {
    const { id } = await params;
    if (!/^[a-f\d]{24}$/i.test(id)) return Response.json({ error: "Invalid dispatch line." }, { status: 400 });
    const db = await database({ ensureIndexes: false, interactive: true });
    const row = await db.collection("dispatch_lines").findOne({ _id: new ObjectId(id) }, { projection: { deliveryReconciliation: 1, nonJobPolicy: 1, manualSaveSummary: 1, clientAliasEvidence: 1, attemptId: 1, forceClosure: 1, manualSubmission: 1, sourceFingerprint: 1, serialAllocation: 1, dispatchDocumentNumber: 1, tallyJsonEvidence: 1, tallyJsonImportId: 1, invoiceBilling: 1, tallyRecoEvidence: 1, tallyRecoImportId: 1, erpOrderEvidence: 1, postingStatus: 1, postingApproval: 1, existingDocumentCandidates: 1, invoiceContext: 1, detailedJsonMapping: 1, quantityRole: 1, physicalQuantity: 1, physicalQuantityCandidate: 1, reviewHold: 1, detailedSalesImportId: 1, sourceKind: 1, bridgeId: 1, companyKey: 1, voucherGuid: 1, voucherTypeName: 1, voucherNumber: 1, voucherDate: 1, partyName: 1, lineIdentity: 1, sourceLineIndex: 1, itemName: 1, description: 1, quantity: 1, quantityText: 1, unit: 1, rate: 1, amount: 1, poNumber: 1, jobReference: 1, lotReference: 1, serialReference: 1, challanNo: 1, linkedDnNos: 1, processingState: 1, sourcePresent: 1, sourceAlterId: 1, updatedAt: 1, version: 1, flags: 1, ruleResult: 1, candidateOrders: 1, suggestedMatch: 1, automaticMatch: 1, evaluatedAt: 1, overrides: 1, reportOnly: 1, syncMode: 1, lastTechnicalError: 1, proposedPayloads: 1, existingDispatch: 1, erpTransactions: 1, verifiedAt: 1, erpTransactionId: 1, 'amendment.status': 1, 'entryEdit.status': 1, linkedInvoiceMatch: 1 } });
    if (!row) return Response.json({ error: "Dispatch line not found." }, { status: 404 });
    const { _id, ...item } = effectiveDispatchSource(row);
    return Response.json({ id: String(_id), ...item, originalQuantity: row.quantity, postingStatus: dispatchPostingStatus(item) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}

const overrideSchema = z.object({ action: z.literal("override"), version: z.number().int().nonnegative(), values: z.object({ quantity: z.number().positive().finite().optional(), challanNo: z.string().trim().max(300).optional(), jobCardNo: z.string().trim().max(100).optional(), orderId: z.number().int().positive().nullable().optional(), serialReference: z.string().trim().max(100).optional(), linkedDnNos: z.string().trim().max(500).optional() }).strict(), quantitySplits: z.array(z.object({ orderId: z.number().int().positive(), quantity: z.number().positive() })).max(50).default([]), sameCustomer: z.object({ orderId: z.number().int().positive(), partyName: z.string().trim().min(1).max(300) }).strict().optional(), confirmQuantityException: z.boolean().default(false), confirmSourceReview: z.boolean().default(false), note: z.string().max(1000).default(""), processWithUpload: z.boolean().default(false) });

// Manual drafts are checked against fresh ERP history before confirmation.
// Ordinary correction/recheck actions retain their validated schema below.
const previousYearSelection = z.number().int().positive().nullable().optional();
const reviewedOverrideSchema = overrideSchema.extend({ previousYearEntryId: previousYearSelection });
const manualValue = z.union([z.string(), z.number().finite(), z.null()]);
const manualSubmitSchema = z.object({
  action: z.enum(['save_to_erp', 'preview_manual']), manualApproval: z.literal(true), summaryToken: z.string().regex(/^[a-f0-9]{64}$/).optional(), version: z.number().int().nonnegative(),
  corrections: z.object({
    values: z.object({ quantity: manualValue.optional(), challanNo: z.string().optional(), jobCardNo: z.string().optional(),
      orderId: manualValue.optional(), serialReference: z.string().optional(), linkedDnNos: z.string().optional() }).strict().default({}),
    quantitySplits: z.array(z.object({ orderId: manualValue, quantity: manualValue })).max(50).default([]),
    previousYearEntryId: previousYearSelection,
  }).default({ values: {}, quantitySplits: [] }),
});

const schema = z.union([manualSubmitSchema, z.discriminatedUnion("action", [
  reviewedOverrideSchema,
  z.object({ action: z.literal("post"), version: z.number().int().nonnegative() }),
  z.object({ action: z.literal("save_to_erp"), version: z.number().int().nonnegative(), manualApproval: z.literal(false).default(false), summaryToken: z.string().regex(/^[a-f0-9]{64}$/).optional(), corrections: reviewedOverrideSchema.omit({ action: true, version: true, processWithUpload: true }).strict().optional() }),
  z.object({ action: z.literal("verify") }),
  z.object({ action: z.literal("evaluate") }),
  z.object({ action: z.literal("force_close"), version: z.number().int().nonnegative(), comment: z.string().trim().min(1).max(1000) }),
  z.object({ action: z.literal("reject"), version: z.number().int().nonnegative(), reason: z.string().trim().min(1).max(1000) }),
])]);

export async function POST(request, { params }) {
  const started = performance.now(), timings = [];
  const timed = async (name, work) => {
    const start = performance.now();
    try { return await work(); }
    finally { timings.push(`${name};dur=${(performance.now() - start).toFixed(1)}`); }
  };
  const responseHeaders = () => ({ 'Cache-Control': 'no-store',
    'Server-Timing': [...timings, `total;dur=${(performance.now() - started).toFixed(1)}`].join(', ') });
  if (!(await canAccessDispatch())) return Response.json({ error: "Dispatch administrator access required." }, { status: 403 });
  try {
    const { id } = await params;
    if (!/^[a-f\d]{24}$/i.test(id)) return Response.json({ error: "Invalid dispatch line." }, { status: 400 });
    const input = schema.parse(await request.json());
    const session = await timed('session', () => erpSession());
    if (!session?.user?.userId) return Response.json({ error: "ERP login required." }, { status: 401 });
    const actor = { type: "user", userId: session?.user?.userId, phone: session?.user?.phone, ...(session?.user?.displayName ? { displayName: session.user.displayName } : {}) };
    const db = await timed('db_setup', () => database());
    let reviewed;
    if (['evaluate', 'override', 'post', 'save_to_erp', 'preview_manual'].includes(input.action)) {
      reviewed = await timed('billing', () => prepareReviewedInvoiceBilling(db, new ObjectId(id), actor, input.version));
      if (input.version !== undefined) input.version = Number(reviewed.version || 0);
      if (input.action !== 'evaluate' && reviewed.quantityRole === 'charge_only')
        throw Object.assign(new Error('This is a charge line. Review and submit the physical item that includes its value.'), { status: 409 });
    }
    let line;
    if (input.action === "override") line = await saveDispatchOverride(db, id, input, actor);
    if (input.action === "post") line = await postDispatchLine(db, id, { actor, expectedVersion: input.version });
    if (input.action === 'preview_manual') {
      const summary = await timed('preflight', () => previewManualDispatchLine(db, id, input, actor));
      return Response.json({ summary }, { headers: responseHeaders() });
    }
    if (input.action === "save_to_erp" && ['POSTED', 'ALREADY_RECORDED'].includes(reviewed?.processingState)) line = reviewed;
    else if (input.action === "save_to_erp") {
      if (!input.summaryToken) throw Object.assign(Error('Review the manual-entry quantity summary before confirming this save.'), { status: 409 });
      const summary = await timed('preflight', () => previewManualDispatchLine(db, id, input, actor));
      if (summary.token !== input.summaryToken) throw Object.assign(Error('The entry, ERP balance or rules changed. Review a fresh quantity summary.'), { status: 409 });
      if (!summary.canSubmit) throw Object.assign(Error(summary.issues.map(issue => issue.reason).join(' ')), { status: 409 });
      input.manualQuantitySummary = summary;
      if (!summary.deliveryReconciliation && summary.mode === 'INVOICE_ONLY' && (!input.manualApproval || reviewed?.invoiceBilling)) {
        const linkedDnNos = summary.linkedDocuments.map(document => document.dnNo).filter(Boolean).join(', ');
        input.corrections = { ...(input.corrections || {}), values: { ...input.corrections?.values, linkedDnNos } };
      }

      line = await timed('submit', async () => {
        if (summary.nonJob || summary.deliveryReconciliation || ['LINK_DELIVERY', 'ALREADY_RECORDED', 'NON_JOB_INVOICE'].includes(summary.mode)) {
          return submitManualDispatchLine(db, id, input, actor);
        }
        if (input.manualApproval) {
          if (reviewed?.invoiceBilling) {
            const values = { ...input.corrections.values };
            if (values.quantity != null) values.quantity = Number(values.quantity);
            if (values.orderId != null) values.orderId = Number(values.orderId);
            const corrections = reviewedOverrideSchema.omit({ action: true, version: true, processWithUpload: true }).parse({
              values, quantitySplits: input.corrections.quantitySplits.map(split => ({ orderId: Number(split.orderId), quantity: Number(split.quantity) })),
              previousYearEntryId: input.corrections.previousYearEntryId,
            });
            return approveAndSubmitDispatchLine(db, id, { ...input, corrections }, actor);
          }
          return submitManualDispatchLine(db, id, input, actor);
        }
        const corrected = input.corrections && await saveDispatchOverride(db, id, { ...input.corrections, version: input.version, processWithUpload: false }, actor);
        return postDispatchLine(db, id, { actor, expectedVersion: corrected ? corrected.version : input.version, manualPost: true, manualQuantitySummary: summary });
      });
    }
    if (input.action === "verify") line = await verifyDispatchLine(db, id, { actor });
    if (input.action === "evaluate") line = await evaluateDispatchLine(db, id, { actor, autoPost: false });
    if (input.action === "force_close") line = await forceCloseDispatchLine(db, id, input, actor);
    if (input.action === "reject") line = await rejectDispatchLine(db, id, input, actor);
    return Response.json({ id: String(line._id), state: line.processingState, version: line.version, flags: line.flags || [], erpTransactionId: line.erpTransactionId || null,
      ...(line.manualSaveSummary ? { quantitySummary: line.manualSaveSummary } : {}),
      ...(line.forceClosure ? { forceClosure: line.forceClosure, postingStatus: line.postingStatus } : {}),
      ...(line.manualSubmission ? { manualSubmission: { status: line.manualSubmission.status, error: line.manualSubmission.error || '' } } : {}) }, { headers: responseHeaders() });
  } catch (error) {
    const response = errorResponse(error, 400);
    for (const [key, value] of Object.entries(responseHeaders())) response.headers.set(key, value);
    return response;
  }
}
