import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ObjectId } from "mongodb";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { expandDispatchSources, compressDispatchSources } from '../src/lib/dispatch-source-compression.mjs';
import { relatedReviewInvoices } from '../src/lib/dispatch-review-context.mjs';
import { effectiveDispatchSource } from '../src/lib/dispatch-effective-source.mjs';

const source = (await readFile(new URL("../src/app/api/dispatch/lines/[id]/source/route.js", import.meta.url), "utf8"))
  .replace(/\r\n/g, "\n").replace(/^import .*;\n/gm, "").replace(/^export /gm, "");
const lineId = new ObjectId();
const documentId = new ObjectId();
function harness({ allowed = true, currentAlterId = 7, pdfAlterId = 7, hasPdf = false, recovered = false, invoiceSource = {}, invoiceContext = null, lineFields = {}, documentFields = {} } = {}) {
  const uploads = [], lookups = [];
  const line = { _id: lineId, companyKey: "paras", voucherGuid: "voucher-a", sourceAlterId: 7, lineIdentity: "item-2", ...(recovered ? { processingState: "ALREADY_RECORDED", existingDispatch: { challanNo: "110" } } : {}) };
  const document = { _id: documentId, alterId: currentAlterId, voucherNumber: "INV/7", voucherTypeName: "Sales", reference: "PO/7", challanNo: recovered ? "" : "77", linkedDnNos: "DN/7", partyName: "Buyer", voucherDate: "2026-10-26", lines: [{ lineIdentity: "item-1" }, { lineIdentity: "item-2" }] };
  document.source = invoiceSource;
  document.invoiceContext = invoiceContext;
  Object.assign(line, lineFields); Object.assign(document, documentFields);
  const db = { collection(name) { return { async findOne(filter) {
    lookups.push({ name, filter });
    if (name === "dispatch_lines") return line;
    if (name === "dispatch_documents") return document;
    if (name === "dispatch_pdfs.files" && hasPdf && filter["metadata.alterId"] === pdfAlterId) return { _id: new ObjectId(), filename: "bill.pdf", uploadDate: new Date() };
    return null;
  } }; } };
  class GridFSBucket {
    openUploadStream(filename, options) {
      const result = { filename, ...options, chunks: [] }; uploads.push(result);
      const stream = new Writable({ write(chunk, encoding, callback) { result.chunks.push(chunk); callback(); } });
      stream.id = new ObjectId(); return stream;
    }
    openDownloadStream() { return Readable.from([Buffer.from("%PDF-test")]); }
  }
  const deps = { effectiveDispatchSource, expandDispatchSources, relatedReviewInvoices, GridFSBucket, ObjectId, Readable, pipeline, database: async () => db, canAccessDispatch: async () => allowed, erpSession: async () => ({ user: { userId: "reviewer" } }), errorResponse: error => Response.json({ error: error.message }, { status: error.status || 500 }) };
  return { ...new Function(...Object.keys(deps), `${source}\nreturn { GET, POST };`)(...Object.values(deps)), uploads, lookups };
}
const params = { params: Promise.resolve({ id: String(lineId) }) };

test('source header uses selected original line references, never reviewer edits or another version', async () => {
  const options = { documentFields: { challanNo: '', linkedDnNos: '' }, lineFields: { challanNo: '1137', linkedDnNos: 'POPL/1015/26-27',
    overrides: { values: { challanNo: 'edited', linkedDnNos: 'edited DN' } } } };
  const current = await (await harness(options).GET(new Request('http://localhost/source'), params)).json();
  assert.equal(current.challanNo, '1137'); assert.equal(current.linkedDnNos, 'POPL/1015/26-27');
  const stale = await (await harness({ ...options, currentAlterId: 8 }).GET(new Request('http://localhost/source'), params)).json();
  assert.equal(stale.challanNo, ''); assert.equal(stale.linkedDnNos, '');
});

test('Tally download expands stored compressed XML back to the exact original evidence', async () => {
  const xml = `<VOUCHER>${'<TEXT>Original हिन्दी</TEXT>'.repeat(200)}</VOUCHER>`;
  const app = harness({ invoiceSource: compressDispatchSources({ tallyXml: xml }) });
  const response = await app.GET(new Request('http://localhost/source?format=tally'), params);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).source.tallyXml, xml);
});
function uploadRequest({ alterId = "7", confirmed = "true", content = "%PDF-1.7\nexample" } = {}) {
  const body = new FormData();
  body.set("file", new Blob([content], { type: "application/pdf" }), "bill.pdf");
  body.set("alterId", alterId); body.set("confirmed", confirmed);
  return new Request("http://localhost/source", { method: "POST", body });
}

test("source endpoints require dispatch access before reading data or files", async () => {
  const app = harness({ allowed: false });
  assert.equal((await app.GET(new Request("http://localhost/source"), params)).status, 403);
  assert.equal((await app.POST(uploadRequest(), params)).status, 403);
  assert.equal(app.lookups.length, 0); assert.equal(app.uploads.length, 0);
});
test("source lookup scopes document by company and voucher and PDF by version", async () => {
  const app = harness({ hasPdf: true });
  const response = await app.GET(new Request("http://localhost/source"), params);
  const body = await response.json();
  assert.equal(response.status, 200); assert.equal(body.pdf.name, "bill.pdf");
  assert.equal(body.lines.length, 2); assert.equal(body.selectedLineIdentity, "item-2");
  assert.equal(body.voucherTypeName, "Sales"); assert.equal(body.reference, "PO/7");
  assert.equal(body.challanNo, "77"); assert.equal(body.linkedDnNos, "DN/7");
  assert.deepEqual(app.lookups[1].filter, { companyKey: "paras", voucherGuid: "voucher-a" });
  assert.equal(app.lookups[2].filter["metadata.documentId"], documentId);
  assert.equal(app.lookups[2].filter["metadata.alterId"], 7);
});
test("a PDF from a different Tally version is never presented as current evidence", async () => {
  const app = harness({ hasPdf: true, pdfAlterId: 6 });
  const metadata = await app.GET(new Request("http://localhost/source"), params);
  assert.equal((await metadata.json()).pdf, null);
  assert.equal((await app.GET(new Request("http://localhost/source?format=pdf"), params)).status, 404);
});
test("source response does not mix current voucher items into an older line version", async () => {
  const app = harness({ currentAlterId: 8 });
  const response = await app.GET(new Request("http://localhost/source"), params);
  assert.deepEqual((await response.json()).lines, []);
  assert.equal((await app.POST(uploadRequest(), params)).status, 409);
  assert.equal(app.uploads.length, 0);
});
test("PDF attachment requires matching version, user confirmation and PDF bytes", async () => {
  for (const options of [{ alterId: "6" }, { confirmed: "false" }, { content: "not a pdf" }]) {
    const app = harness();
    assert.ok((await app.POST(uploadRequest(options), params)).status >= 400);
    assert.equal(app.uploads.length, 0);
  }
});
test("PDF attaches once to the voucher version, retaining reviewer identity", async () => {
  const app = harness();
  assert.equal((await app.POST(uploadRequest(), params)).status, 201);
  assert.equal(app.uploads.length, 1);
  assert.equal(app.uploads[0].metadata.documentId, documentId);
  assert.equal(app.uploads[0].metadata.alterId, 7);
  assert.equal(app.uploads[0].metadata.userId, "reviewer");
  assert.equal(Buffer.concat(app.uploads[0].chunks).toString(), "%PDF-1.7\nexample");
});
test("source PDF is served privately with PDF content type", async () => {
  const app = harness({ hasPdf: true });
  const response = await app.GET(new Request("http://localhost/source?format=pdf"), params);
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(await response.text(), "%PDF-test");
});


test('source distinguishes verified ERP challan from blank Tally data and never crosses versions', async () => {
  const app = harness({ recovered: true });
  const body = await (await app.GET(new Request('http://localhost/source'), params)).json();
  assert.equal(body.challanNo, ''); assert.equal(body.erpChallanNo, '110');
  const stale = harness({ recovered: true, currentAlterId: 8 });
  assert.equal((await (await stale.GET(new Request('http://localhost/source'), params)).json()).erpChallanNo, '');
});

test('complete Tally data download retains header fields and rejects access or mismatched versions', async () => {
  const invoiceSource = { invoice: { poNumber: 'OS036/26-27', buyerGstin: '09AADFB1223F1Z1' }, tallyXml: '<VOUCHER><CUSTOMFIELD>preserved</CUSTOMFIELD></VOUCHER>' };
  const app = harness({ invoiceSource });
  const body = await (await app.GET(new Request('http://localhost/source'), params)).json();
  assert.equal(body.invoiceDetails.poNumber, 'OS036/26-27');
  const response = await app.GET(new Request('http://localhost/source?format=tally'), params);
  assert.match(response.headers.get('content-disposition'), /attachment/);
  assert.match(response.headers.get('cache-control'), /private, no-store/);
  assert.deepEqual((await response.json()).source, invoiceSource);
  assert.equal((await harness({ allowed: false }).GET(new Request('http://localhost/source?format=tally'), params)).status, 403);
  const stale = harness({ invoiceSource, currentAlterId: 8 });
  assert.equal((await stale.GET(new Request('http://localhost/source?format=tally'), params)).status, 409);
  assert.equal((await (await stale.GET(new Request('http://localhost/source'), params)).json()).invoiceDetails, null);
});

test('review response and download expose stored invoice context and taxes without crossing voucher versions', async () => {
  const invoiceContext = { jobNumbers: ['1422'], physicalQuantity: 5050, invoiceSummedQuantity: 10110 };
  const invoiceSource = { detailedJson: { chargesAndTotals: [{ label: 'IGST', amount: 828.9 }] } };
  const app = harness({ invoiceContext, invoiceSource });
  const response = await app.GET(new Request('http://localhost/source?format=review'), params);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition'), /dispatch-review-details.json/);
  const body = await response.json();
  assert.deepEqual(body.invoiceContext, invoiceContext);
  assert.equal(body.invoiceCharges[0].amount, 828.9);
  assert.equal(body.relatedInvoices.applicable, false);
  const stale = harness({ invoiceContext, invoiceSource, currentAlterId: 8 });
  const old = await (await stale.GET(new Request('http://localhost/source'), params)).json();
  assert.equal(old.invoiceContext, null); assert.deepEqual(old.invoiceCharges, []);
  assert.equal((await stale.GET(new Request('http://localhost/source?format=review'), params)).status, 409);
});
