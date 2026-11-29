import { GridFSBucket, ObjectId } from "mongodb";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { database } from "@/lib/mongodb";
import { canAccessDispatch } from "@/lib/mode";
import { erpSession } from "@/lib/erp";
import { errorResponse } from "@/lib/http";
import { expandDispatchSources } from '@/lib/dispatch-source-compression.mjs';
import { relatedReviewInvoices } from '@/lib/dispatch-review-context.mjs';
import { effectiveDispatchSource } from '@/lib/dispatch-effective-source.mjs';

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const fail = (message, status) => Object.assign(new Error(message), { status });

async function context(params) {
  const { id } = await params;
  if (!/^[a-f\d]{24}$/i.test(id)) throw fail("Invalid dispatch line.", 400);
  const db = await database({ ensureIndexes: false, interactive: true });
  const line = await db.collection("dispatch_lines").findOne({ _id: new ObjectId(id) });
  if (!line) throw fail("Dispatch line not found.", 404);
  const document = await db.collection("dispatch_documents").findOne({ companyKey: line.companyKey, voucherGuid: line.voucherGuid });
  if (!document) throw fail("Source voucher not found.", 404);
  return { db, line: expandDispatchSources(line), document: expandDispatchSources(document), bucket: new GridFSBucket(db, { bucketName: "dispatch_pdfs" }) };
}

export async function GET(request, { params }) {
  if (!(await canAccessDispatch())) return Response.json({ error: "Dispatch access required." }, { status: 403 });
  try {
    const { db, line, document, bucket } = await context(params);
    const pdf = await db.collection("dispatch_pdfs.files").findOne({ "metadata.documentId": document._id, "metadata.alterId": line.sourceAlterId }, { sort: { uploadDate: -1 } });
    if (new URL(request.url).searchParams.get("format") === "pdf") {
      if (!pdf) throw fail("No PDF attached for this voucher version.", 404);
      return new Response(Readable.toWeb(bucket.openDownloadStream(pdf._id)), { headers: { "Content-Type": "application/pdf", "Content-Disposition": "inline; filename=\"bill.pdf\"", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
    }
    if (new URL(request.url).searchParams.get('format') === 'tally') {
      if (document.alterId !== line.sourceAlterId) throw fail('This entry refers to an older Tally version. Reconcile before downloading its source.', 409);
      return Response.json({ voucherNumber: document.voucherNumber, voucherTypeName: document.voucherTypeName,
        voucherDate: document.voucherDate, partyName: document.partyName, reference: document.reference,
        challanNo: document.challanNo, linkedDnNos: document.linkedDnNos, alterId: document.alterId,
        source: document.source || {}, lines: document.lines || [], invoiceContext: document.invoiceContext || null,
      }, { headers: { 'Content-Disposition': 'attachment; filename="tally-invoice.json"', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
    }
    const current = document.alterId === line.sourceAlterId;
    const originalLine = effectiveDispatchSource({ ...line, overrides: undefined });
    if (!current && new URL(request.url).searchParams.get('format') === 'review') throw fail('This entry refers to an older Tally version. Reconcile before downloading review details.', 409);
    let relatedInvoices = { applicable: false, invoices: [], hasMore: false };
    if (current) {
      try { relatedInvoices = await relatedReviewInvoices(db, document, { signal: request.signal }); }
      catch { relatedInvoices = { applicable: true, invoices: [], hasMore: false, error: 'Linked invoice details could not be loaded. Retry loading the source.' }; }
    }
    return Response.json({
      voucherNumber: document.voucherNumber, voucherTypeName: document.voucherTypeName,
      partyName: document.partyName, voucherDate: document.voucherDate,
      reference: document.reference, challanNo: document.challanNo || (current ? originalLine.challanNo : '') || '',
      erpChallanNo: document.alterId === line.sourceAlterId && line.processingState === 'ALREADY_RECORDED' ? line.existingDispatch?.challanNo || '' : '',
      linkedDnNos: document.linkedDnNos || (current ? originalLine.linkedDnNos : '') || '',
      invoiceDetails: document.alterId === line.sourceAlterId ? document.source?.invoice || null : null,
      invoiceContext: current ? document.invoiceContext || null : null,
      accountingLines: current ? document.source?.detailedJson?.accountingLines || [] : [],
      unassignedLines: current ? document.source?.detailedJson?.unassignedLines || [] : [],
      invoiceCharges: current ? document.source?.detailedJson?.chargesAndTotals || [] : [],
      relatedInvoices,
      alterId: line.sourceAlterId, currentAlterId: document.alterId,
      lines: document.alterId === line.sourceAlterId ? document.lines : [],
      selectedLineIdentity: line.lineIdentity, selectedLineIndex: Number.isInteger(line.sourceLineIndex) ? line.sourceLineIndex : null,
      pdf: pdf ? { id: String(pdf._id), name: pdf.filename, uploadedAt: pdf.uploadDate } : null,
    }, { headers: { "Cache-Control": "no-store", ...(new URL(request.url).searchParams.get('format') === 'review'
      ? { 'Content-Disposition': 'attachment; filename="dispatch-review-details.json"', 'X-Content-Type-Options': 'nosniff' } : {}) } });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request, { params }) {
  if (!(await canAccessDispatch())) return Response.json({ error: "Dispatch access required." }, { status: 403 });
  try {
    if (Number(request.headers.get("content-length")) > 4 * 1024 * 1024 + 16384) throw fail("PDF must be 4 MB or smaller.", 413);
    const { line, document, bucket } = await context(params);
    const form = await request.formData();
    if (String(form.get("alterId")) !== String(line.sourceAlterId) || document.alterId !== line.sourceAlterId) throw fail("The Tally voucher changed. Refresh before attaching its PDF.", 409);
    const file = form.get("file");
    if (!file || typeof file.arrayBuffer !== "function" || !file.size || file.size > 4 * 1024 * 1024) throw fail("Select a PDF of 4 MB or smaller.", 400);
    if (form.get("confirmed") !== "true") throw fail("Confirm that the PDF belongs to this voucher.", 400);
    const buffer = Buffer.from(await file.arrayBuffer());
    if (!buffer.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw fail("The selected file is not a PDF.", 400);
    const session = await erpSession();
    const filename = String(file.name || "bill.pdf").replace(/[\x00-\x1f/\\]/g, "_").slice(0, 200);
    const upload = bucket.openUploadStream(filename, { metadata: { documentId: document._id, companyKey: line.companyKey, voucherGuid: line.voucherGuid, alterId: line.sourceAlterId, userId: session?.user?.userId, confirmedByUser: true } });
    await pipeline(Readable.from([buffer]), upload);
    return Response.json({ id: String(upload.id), name: filename }, { status: 201 });
  } catch (error) { return errorResponse(error, 400); }
}
