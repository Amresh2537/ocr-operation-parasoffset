import { dispatchLineSourceChanged, dispatchSourceFingerprint, normalizeTallySource } from '../src/lib/dispatch-source-refresh.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { voucherBatches } from "../bridge/batches.mjs";

const source = (await readFile(new URL("../src/app/api/dispatch/bridge/ingest/route.js", import.meta.url), "utf8"))
  .replace(/\r\n/g, "\n").replace(/^import .*;\n/gm, "").replace(/^export /gm, "");

function harness(existing = null, prior = null, receipt = null, { receiptReadFails = false, failEvaluation = false } = {}) {
  const updates = [];
  let evaluations = 0;
  const db = { collection(name) { return {
    async findOne() { if (name === 'dispatch_sync_runs' && receiptReadFails) throw Error('Receipt read unavailable'); return name === "dispatch_settings" ? { watermark: 400 } : name === 'dispatch_lines' ? prior : name === 'dispatch_sync_runs' ? receipt : null; },
    async findOneAndUpdate() { return name === "dispatch_documents" ? existing : null; },
    async updateOne(filter, update) { updates.push({ name, filter, update }); return { upsertedCount: 1, upsertedId: "line-1" }; },
    async updateMany(filter, update) { updates.push({ name, filter, update }); return {}; },
  }; } };
  const deps = {
    dispatchLineSourceChanged, dispatchSourceFingerprint, normalizeTallySource,
    database: async () => db, authenticateBridgeRequest: () => true,
    companyKey: (value) => String(value || "").toLowerCase(),
    tallyBatchSchema: { parse: (value) => value },
    errorResponse: (error) => Response.json({ error: error.message }, { status: 400 }),
    processDispatchLines: async () => { evaluations += 1; if (failEvaluation) throw Error('ERP lookup unavailable'); return []; },
    postDispatchVoucher: async () => { throw new Error("Unexpected ERP write"); },
    dispatchWritesEnabled: () => false, appendDispatchAudit: async () => {}, createHash, randomUUID,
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

test('reconciliation replaces stale source fields and invalidates old matches even at the same ALTERID', async () => {
  const input = await request({ syncMode: 'RECONCILIATION' }).json();
  const existing = structuredClone(input.documents[0]);
  input.documents[0].source = { invoice: { poNumber: 'PO-NEW', vehicleNumber: 'DL01LX4637' } };
  Object.assign(input.documents[0].lines[0], { description: 'Book\nJOB:- 773, S.NO:- 1712', jobReference: '773', serialReference: '1712', poNumber: 'PO-NEW', rate: '160.86', amount: '182736.96', source: { details: { isbn: '9789353762889', hsnSac: '48192020', gstRates: ['5'] } } });
  const app = harness(existing, { _id: 'line-1', sourceAlterId: 100, sourcePresent: true, processingState: 'READY_TO_POST', version: 4 });
  const response = await app.POST({json:async()=>input});
  assert.equal(response.status, 200);
  const update = app.updates.find(row => row.name === 'dispatch_lines' && row.update.$set?.sourceOriginal);
  assert.equal(update.update.$set.jobReference, '773');
  assert.equal(update.update.$set.sourceOriginal.poNumber, 'PO-NEW');
  assert.equal(update.update.$set.source.details.isbn, '9789353762889');
  assert.equal(update.update.$set.processingState, 'UNPROCESSED');
  assert.equal(update.update.$set.version, 5);
  assert.ok(Object.hasOwn(update.update.$unset, 'proposedPayloads'));
  assert.ok(Object.hasOwn(update.update.$unset, 'overrides'));
  assert.equal(app.evaluations(), 0);
});

test('newer Tally versions refresh in reconciliation; older snapshots cannot replace them', async () => {
  for (const alterId of [99, 101]) {
    const input = await request({ syncMode: 'RECONCILIATION' }).json();
    const app = harness({ ...structuredClone(input.documents[0]), alterId });
    const response = await app.POST({json:async()=>input});
    const body = await response.json();
    assert.equal(body.documentsRecorded, alterId === 99 ? 1 : 0);
    assert.equal(body.staleDocuments, alterId === 101 ? 1 : 0);
    assert.equal(body.watermark, 400);
    if (alterId === 101) assert.ok(!app.updates.some(row => row.update.$set?.sourceOriginal));
  }
});

test('refresh preserves posting history and blocks reposting of posted or attempted rows', async () => {
  for (const processingState of ['POSTED','ALREADY_RECORDED','POSTING','VERIFICATION_REQUIRED','SOURCE_CHANGED_AFTER_POST']) {
    const input = await request({ syncMode: 'RECONCILIATION' }).json();
    const existing = structuredClone(input.documents[0]);
    input.documents[0].lines[0].quantity = 20;
    const app = harness(existing, { _id:'line-1', sourceAlterId:100, sourcePresent:true, processingState, version:2, attemptId:'keep-attempt' });
    const response = await app.POST({json:async()=>input});
    assert.equal(response.status, 200);
    const update = app.updates.find(row => row.name==='dispatch_lines' && row.update.$set?.sourceOriginal);
    assert.equal(update.update.$set.quantity, 20);
    assert.equal(update.update.$set.processingState, 'SOURCE_CHANGED_AFTER_POST');
    assert.equal(update.update.$set.flags[0].severity, 'block');
    assert.ok(!Object.hasOwn(update.update.$unset,'attemptId'));
    assert.ok(!Object.hasOwn(update.update.$set,'erpTransactionId'));
    assert.equal(app.evaluations(),0);
  }
});

test('an unchanged repeated snapshot preserves reviewed state and version', async () => {
  const input = await request({ syncMode: 'RECONCILIATION' }).json();
  const app = harness(structuredClone(input.documents[0]), { _id:'line-1', sourceAlterId:100, sourcePresent:true, processingState:'REVIEW_REQUIRED', version:5 });
  await app.POST({json:async()=>input});
  const update = app.updates.find(row => row.name==='dispatch_lines' && row.update.$set?.sourceOriginal);
  assert.equal(update.update.$set.processingState,'REVIEW_REQUIRED');
  assert.equal(update.update.$set.version,undefined);
  assert.equal(update.update.$unset,undefined);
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


test('reconciliation refreshes existing same-version fields without advancing the live watermark or posting', async () => {
  const existing = { alterId: 100, challanNo: '', lines: [{ lineIdentity: 'l1', itemName: 'Book', challanNo: '' }] };
  const app = harness(existing);
  const input = await request({ syncMode: 'RECONCILIATION', maxAlterId: 100 }).json();
  input.documents[0].challanNo = '110';
  input.documents[0].lines[0].challanNo = '110';
  const response = await app.POST({ json: async () => input });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.alreadyKnownDocuments, 0);
  assert.equal(body.documentsRecorded, 1);
  assert.equal(body.watermark, 400);
  assert.equal(app.evaluations(), 0);
  const repair = app.updates.find(update => update.name === 'dispatch_documents' && update.update.$set?.challanNo === '110');
  assert.ok(repair);
  assert.equal(repair.update.$set.reportOnly, true);
  assert.equal(repair.update.$set.lines[0].challanNo, '110');
});


test('completed sync retry returns all bridge acknowledgement counts without replaying source or ERP work', async () => {
  const input = await request().json();
  const receipt = { ...input, companyKey: input.company.toLowerCase(), status: 'RECORDED', documentsRecorded: 1, linesRecorded: 1, staleDocuments: 0, alreadyKnownDocuments: 0 };
  const app = harness(null, null, receipt);
  const response = await app.POST({ json: async () => input });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.duplicate, true); assert.equal(body.documentsRecorded, 1); assert.equal(body.linesRecorded, 1);
  assert.equal(body.syncId, input.syncId); assert.equal(body.evaluationPending, true);
  assert.equal(app.updates.length, 0); assert.equal(app.evaluations(), 0);
});

test('completed receipt remains available after the live watermark moves past the batch', async () => {
  const input = await request({ maxAlterId: 100 }).json();
  const app = harness(null, null, { ...input, companyKey: input.company.toLowerCase(), status: 'EVALUATED', documentsRecorded: 1, linesRecorded: 1 });
  const response = await app.POST({ json: async () => input });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).watermark, 400);
  assert.equal(app.updates.length, 0);
});

test('unfinished and failed batches never produce a successful source acknowledgement', async () => {
  for (const status of ['RECEIVING', 'FAILED', 'UNKNOWN']) {
    const input = await request().json();
    const app = harness(null, null, { ...input, companyKey: input.company.toLowerCase(), status, documentsRecorded: 1, linesRecorded: 1 });
    const response = await app.POST({ json: async () => input });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'SYNC_INCOMPLETE');
    assert.equal(app.updates.length, 0);
  }
});

test('sync IDs cannot acknowledge a different bridge, source payload or incomplete voucher count', async () => {
  const input = await request().json();
  const receipt = { ...input, companyKey: input.company.toLowerCase(), status: 'RECORDED', documentsRecorded: 1, linesRecorded: 1 };
  for (const changes of [{ bridgeId: 'other' }, { sourceBatchHash: 'changed-source-hash' }, { documentsRecorded: 0 }]) {
    const app = harness(null, null, { ...receipt, ...changes });
    assert.equal((await app.POST({ json: async () => input })).status, 409);
    assert.equal(app.updates.length, 0);
  }
});


test('a receipt read failure cannot overwrite an earlier durable source receipt', async () => {
  const app = harness(null, null, null, { receiptReadFails: true });
  const response = await app.POST(request());
  assert.equal(response.status, 400);
  assert.equal(app.updates.length, 0);
});

test('ERP evaluation failure preserves recorded source instead of marking its receipt failed', async () => {
  const app = harness(null, null, null, { failEvaluation: true });
  const response = await app.POST(request({ reportOnly: false }));
  assert.equal(response.status, 400);
  const failed = app.updates.filter(row => row.name === 'dispatch_sync_runs' && row.update.$set?.status === 'FAILED');
  assert.equal(failed.length, 1);
  assert.equal(failed[0].filter.status, 'RECEIVING', 'failure persistence cannot match a RECORDED receipt');
  assert.ok(app.updates.some(row => row.name === 'dispatch_sync_runs' && row.update.$set?.status === 'RECORDED'));
});
