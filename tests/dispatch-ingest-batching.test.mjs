import { recoverMissingDispatchChallans } from '../src/lib/dispatch-challan-recovery.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { voucherBatches } from "../bridge/batches.mjs";

const source = (await readFile(new URL("../src/app/api/dispatch/bridge/ingest/route.js", import.meta.url), "utf8"))
  .replace(/\r\n/g, "\n").replace(/^import .*;\n/gm, "").replace(/^export /gm, "");

function harness(existing = null) {
  const updates = [];
  let evaluations = 0;
  const db = { collection(name) { return {
    async findOne() { return name === "dispatch_settings" ? { watermark: 400 } : null; },
    async findOneAndUpdate() { return name === "dispatch_documents" ? existing : null; },
    async updateOne(filter, update) { updates.push({ name, filter, update }); return { upsertedCount: 1, upsertedId: "line-1" }; },
    async updateMany() { return {}; },
  }; } };
  const deps = {
    recoverMissingDispatchChallans,
    database: async () => db, authenticateBridgeRequest: () => true,
    companyKey: (value) => String(value || "").toLowerCase(),
    tallyBatchSchema: { parse: (value) => value },
    errorResponse: (error) => Response.json({ error: error.message }, { status: 400 }),
    processDispatchLines: async () => { evaluations += 1; return []; },
    postDispatchVoucher: async () => { throw new Error("Unexpected ERP write"); },
    dispatchWritesEnabled: () => false, appendDispatchAudit: async () => {}, randomUUID,
  };
  const POST = new Function(...Object.keys(deps), `${source}\nreturn POST;`)(...Object.values(deps));
  return { POST, updates, evaluations: () => evaluations };
}

function request({ reportOnly = true, syncMode = "LIVE", maxAlterId = 500 } = {}) {
  return { json: async () => ({ syncId: randomUUID(), bridgeId: "bridge", company: process.env.TALLY_COMPANY_NAME || "Test company", reportOnly, syncMode, previousAlterId: 0, maxAlterId,
    documents: [{ voucherGuid: "v1", alterId: 100, voucherTypeName: "GST SALE", voucherNumber: "1", date: "2026-04-01", lines: [{ lineIdentity: "l1", itemName: "Book", quantity: 10 }] }],
  }) };
}

test("report-only ingestion persists source before ERP evaluation", async () => {
  const app = harness();
  const response = await app.POST(request());
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.documentsRecorded, 1);
  assert.equal(body.linesRecorded, 1);
  assert.equal(body.evaluationPending, true);
  assert.equal(app.evaluations(), 0);
  assert.ok(app.updates.some((row) => row.name === "dispatch_lines" && row.update.$set.processingState === "UNPROCESSED"));
  assert.ok(app.updates.some((row) => row.name === "dispatch_sync_runs" && row.update.$set?.status === "RECORDED"));
  assert.ok(!app.updates.some((row) => row.update.$set?.status === "EVALUATED"));
});

test("reconciliation accepts history without regressing the live watermark", async () => {
  const app = harness();
  const response = await app.POST(request({ syncMode: "RECONCILIATION", maxAlterId: 100 }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).watermark, 400);
  assert.ok(!Object.hasOwn(app.updates.find((row) => row.name === "dispatch_settings").update.$set, "watermark"));
  assert.equal(app.evaluations(), 0);
});

test("ordinary ingestion retains regression protection", async () => {
  const app = harness();
  const response = await app.POST(request({ maxAlterId: 100 }));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "WATERMARK_REGRESSION");
  assert.equal(app.updates.length, 0);
});

test("non-report-only ingestion retains inline evaluation", async () => {
  const app = harness();
  const response = await app.POST(request({ reportOnly: false }));
  assert.equal(response.status, 200);
  assert.equal(app.evaluations(), 1);
});

test("bounded upload batches preserve all vouchers, order, and large voucher integrity", () => {
  const documents = Array.from({ length: 55 }, (_, i) => ({ alterId: i + 1, lines: Array.from({ length: i === 22 ? 150 : 6 }, () => ({})) }));
  const batches = voucherBatches(documents);
  assert.deepEqual(batches.flat(), documents);
  for (const batch of batches) {
    assert.ok(batch.length <= 20);
    assert.ok(batch.length === 1 || batch.reduce((count, doc) => count + doc.lines.length, 0) <= 100);
  }
  assert.deepEqual(voucherBatches([]), [[]]);
});


test('reconciliation repairs same-version missing challan without replacing history or posting', async () => {
  const existing = { alterId: 100, challanNo: '', lines: [{ lineIdentity: 'l1', itemName: 'Book', challanNo: '' }] };
  const app = harness(existing);
  const input = await request({ syncMode: 'RECONCILIATION', maxAlterId: 100 }).json();
  input.documents[0].challanNo = '110';
  input.documents[0].lines[0].challanNo = '110';
  const response = await app.POST({ json: async () => input });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.alreadyKnownDocuments, 1);
  assert.equal(body.documentsRecorded, 0);
  assert.equal(body.watermark, 400);
  assert.equal(app.evaluations(), 0);
  const repair = app.updates.find(update => update.name === 'dispatch_documents' && update.update.$set?.challanNo === '110');
  assert.ok(repair);
  assert.equal(repair.update.$set.reportOnly, undefined, 'document history is not reclassified');
  assert.ok(!app.updates.some(update => update.update.$set?.sourcePresent === false));
});
