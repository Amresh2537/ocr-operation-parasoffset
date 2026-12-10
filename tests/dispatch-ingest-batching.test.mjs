import { dispatchSourceState } from '../src/lib/dispatch-effective-source.mjs';
import { dispatchProgressFrom } from '../src/lib/dispatch-progress.mjs';
import { amendmentSourceSnapshot } from '../src/lib/dispatch-amendment.mjs';
import { storeDispatchSources, expandDispatchSources } from '../src/lib/dispatch-source-compression.mjs';
import { dispatchLineSourceChanged, dispatchSourceFingerprint, normalizeTallySource } from '../src/lib/dispatch-source-refresh.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { voucherBatches } from "../bridge/batches.mjs";
import { invoiceHeaderDetails, invoiceItemDetails } from '../bridge/invoice-details.mjs';

const source = (await readFile(new URL("../src/app/api/dispatch/bridge/ingest/route.js", import.meta.url), "utf8"))
  .replace(/\r\n/g, "\n").replace(/^import .*;\n/gm, "").replace(/^export /gm, "");

function harness(existing = null, prior = null, receipt = null, { receiptReadFails = false, failEvaluation = false, imported = null } = {}) {
  const updates = [];
  let evaluations = 0;
  const db = { collection(name) { return {
    async findOne() { if (name === 'dispatch_sync_runs' && receiptReadFails) throw Error('Receipt read unavailable'); return name === "dispatch_settings" ? { watermark: 400 } : name === 'dispatch_lines' ? prior : name === 'dispatch_sync_runs' ? receipt : name === 'dispatch_documents' ? imported : null; },
    async findOneAndUpdate() { return name === "dispatch_documents" ? existing : null; },
    async updateOne(filter, update) { updates.push({ name, filter, update }); return { upsertedCount: 1, upsertedId: "line-1" }; },
    async updateMany(filter, update) { updates.push({ name, filter, update }); return {}; },
  }; } };
  const deps = {
    amendmentSourceSnapshot, dispatchSourceState,
    storeDispatchSources,
    dispatchLineSourceChanged, dispatchSourceFingerprint, normalizeTallySource, dispatchProgressFrom,
    database: async () => db, authenticateBridgeRequest: () => true,
    companyKey: (value) => String(value || "").toLowerCase(),
    tallyBatchSchema: { parse: (value) => value },
    errorResponse: (error) => Response.json({ error: error.message }, { status: 400 }),
    processDispatchLines: async () => { evaluations += 1; if (failEvaluation) throw Error('ERP lookup unavailable'); return []; },
    postDispatchVoucher: async () => { throw new Error("Unexpected ERP write"); },
    dispatchWritesEnabled: () => false, appendDispatchAudit: async () => {}, createHash, randomUUID,
    scheduleReceivedProcessing: () => {},
  };
  const POST = new Function(...Object.keys(deps), `${source}\nreturn POST;`)(...Object.values(deps));
  return { POST, updates, evaluations: () => evaluations };
}

function request({ reportOnly = true, syncMode = "LIVE", maxAlterId = 500 } = {}) {
  return { json: async () => ({ syncId: randomUUID(), bridgeId: "bridge", company: process.env.TALLY_COMPANY_NAME || "Test company", reportOnly, syncMode, previousAlterId: 0, maxAlterId,
    documents: [{ voucherGuid: "v1", alterId: 100, voucherTypeName: "GST SALE", voucherNumber: "1", date: "2026-04-01", lines: [{ lineIdentity: "l1", itemName: "Book", quantity: 10 }] }],
  }) };
}

test('Tally resync preserves comment closure when source changes or the closed line disappears', async () => {
  const input = await request({ syncMode: 'RECONCILIATION' }).json();
  const app = harness(null, { _id: 'line-1', sourceAlterId: 99, sourcePresent: true,
    processingState: 'FORCE_CLOSED', version: 3, forceClosure: { comment: 'Submitted against another challan.' } });
  assert.equal((await app.POST({ json: async () => input })).status, 200);
  const line = app.updates.find(row => row.name === 'dispatch_lines' && row.update.$set?.sourceOriginal);
  assert.equal(line.update.$set.processingState, 'FORCE_CLOSED');
  assert.equal(line.update.$set.forceClosure, undefined, 'Existing closure remarks are retained');
  const removed = app.updates.find(row => row.name === 'dispatch_lines' && row.update.$set?.processingState === 'SOURCE_REMOVED');
  assert.deepEqual(removed.filter.processingState, { $ne: 'FORCE_CLOSED' });
  const closedRemoval = app.updates.find(row => row.name === 'dispatch_lines' && row.filter.processingState === 'FORCE_CLOSED');
  assert.equal(closedRemoval.update.$set.sourcePresent, false);
  assert.equal(closedRemoval.update.$set.processingState, undefined);
});

test('expanded exporter evidence reaches both document and item database updates', async () => {
  const xml = await readFile(new URL('../fixtures/tally-export-parity.xml', import.meta.url), 'utf8');
  const itemXml = xml.match(/<ALLINVENTORYENTRIES\.LIST>[\s\S]*?<\/ALLINVENTORYENTRIES\.LIST>/)[0];
  const header = xml.replace(/<ALLINVENTORYENTRIES\.LIST>[\s\S]*?<\/ALLINVENTORYENTRIES\.LIST>/g, '');
  const input = await request({ syncMode: 'RECONCILIATION' }).json();
  input.documents[0].source = { invoice: invoiceHeaderDetails(header), tallyXml: header,
    originalVoucher: { tallyXml: xml, sha256: createHash('sha256').update(xml).digest('hex') } };
  input.documents[0].lines[0].source = { tallyXml: itemXml, details: invoiceItemDetails(itemXml, '') };
  const app = harness();
  assert.equal((await app.POST({ json: async () => input })).status, 200);
  const doc = expandDispatchSources(app.updates.find(row => row.name === 'dispatch_documents' && row.update.$set?.source).update.$set);
  const line = expandDispatchSources(app.updates.find(row => row.name === 'dispatch_lines' && row.update.$set?.sourceOriginal).update.$set);
  assert.equal(doc.source.originalVoucher.tallyXml, xml);
  assert.deepEqual(doc.source.invoice.partyAmounts, ['-100']);
  assert.equal(doc.source.invoice.lrNumber, '00042');
  assert.equal(line.source.details.discount, '10');
  assert.equal(line.source.details.batches[0].trackingNumber, 'DN/01');
  assert.equal(line.sourceOriginal.source.details.orders[0].dueDate, '20261030');
  assert.equal(app.evaluations(), 0);
});

test('bridge cutover rejects legacy voucher and item identity collisions before any writes', async () => {
  for (const imported of [
    { voucherGuid: 'excel:synthetic', lines: [{ lineIdentity: 'l1' }] },
    { voucherGuid: 'v1', lines: [{ lineIdentity: 'tally-item-1' }] },
  ]) {
    const app = harness(null, null, null, { imported });
    const response = await app.POST(request({ syncMode: 'RECONCILIATION' }));
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'IMPORT_IDENTITY_RECONCILIATION_REQUIRED');
    assert.equal(app.updates.length, 0); assert.equal(app.evaluations(), 0);
  }
  const compatible = harness(null, null, null, { imported: { voucherGuid: 'v1', lines: [{ lineIdentity: 'l1' }] } });
  assert.equal((await compatible.POST(request({ syncMode: 'RECONCILIATION' }))).status, 200);
});

test('enabled storage compression keeps the durable receipt and original XML evidence intact', async t => {
  const previous = process.env.DISPATCH_SOURCE_COMPRESSION;
  process.env.DISPATCH_SOURCE_COMPRESSION = 'gzip-v1';
  t.after(() => { if (previous === undefined) delete process.env.DISPATCH_SOURCE_COMPRESSION; else process.env.DISPATCH_SOURCE_COMPRESSION = previous; });
  const input = await request().json();
  const xml = `<VOUCHER>${'<EVIDENCE>Original हिन्दी source</EVIDENCE>'.repeat(200)}</VOUCHER>`;
  input.documents[0].source = { tallyXml: xml };
  const app = harness();
  assert.equal((await app.POST({ json: async () => input })).status, 200);
  const stored = app.updates.find(row => row.name === 'dispatch_documents' && row.update.$set?.source);
  assert.ok(stored.update.$set.source.tallyXml.startsWith('~dispatch-gzip-v1:'));
  assert.equal(expandDispatchSources(stored.update.$set).source.tallyXml, xml);
  assert.ok(app.updates.some(row => row.name === 'dispatch_sync_runs' && row.update.$set?.status === 'RECORDED'));
});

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
    if (['POSTED', 'ALREADY_RECORDED'].includes(processingState)) {
      assert.equal(update.update.$set.sourceBeforeChange.quantity, 10);
    } else assert.equal(update.update.$set.sourceBeforeChange, undefined, 'never treat an unapproved or uncertain source as the accepted baseline');
    assert.ok(!Object.hasOwn(update.update.$unset,'attemptId'));
    assert.ok(!Object.hasOwn(update.update.$set,'erpTransactionId'));
    assert.equal(app.evaluations(),0);
  }
});

test('further source changes retain the last accepted snapshot until approval', async () => {
  const input = await request({ syncMode: 'RECONCILIATION' }).json();
  const original = { quantity: 5, voucherNumber: '1' };
  const app = harness(structuredClone(input.documents[0]), { _id: 'line-1', sourceAlterId: 99, sourcePresent: true, processingState: 'SOURCE_CHANGED_AFTER_POST', version: 3, sourceBeforeChange: original, attemptId: 'prior' });
  assert.equal((await app.POST({ json: async () => input })).status, 200);
  const update = app.updates.find(row => row.name === 'dispatch_lines' && row.update.$set?.sourceOriginal);
  assert.equal(update.update.$set.sourceBeforeChange, undefined, 'do not replace the retained baseline with an unapproved revision');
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


test('legacy bridge vouchers before April are acknowledged without storage or evaluation', async () => {
  const app = harness();
  const input = await request({ syncMode: 'RECONCILIATION' }).json();
  input.documents[0].date = '2026-03-31';
  const response = await app.POST({ json: async () => input });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.documentsRecorded, 0);
  assert.equal(body.alreadyKnownDocuments, 1);
  assert.equal(app.evaluations(), 0);
  assert.ok(!app.updates.some(row => ['dispatch_lines', 'dispatch_documents'].includes(row.name)));
});


test('identical reconciliation lines retain their processing result without redundant item writes', async () => {
  const input = await request({ syncMode: 'RECONCILIATION' }).json();
  const document = input.documents[0];
  const prior = { _id: 'line-1', sourceAlterId: document.alterId, sourcePresent: true,
    sourceFingerprint: dispatchSourceFingerprint(document, document.lines[0]), processingState: 'READY_TO_POST',
    reportOnly: true, syncMode: 'RECONCILIATION', sourceLineIndex: 0 };
  const app = harness(document, prior);
  const response = await app.POST({ json: async () => input });
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  assert.equal((await response.json()).linesRecorded, 1);
  assert.ok(!app.updates.some(row => row.name === 'dispatch_lines' && row.update.$set?.sourceFingerprint));
});


test('backfill receipts never advance or regress the independent live checkpoint', async () => {
  for (const maxAlterId of [100, 800]) {
    const app = harness();
    const response = await app.POST(request({ syncMode: 'BACKFILL', maxAlterId }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).watermark, 400);
    const settings = app.updates.find(row => row.name === 'dispatch_settings');
    assert.equal(settings.update.$max, undefined);
    assert.equal(settings.update.$set.watermark, undefined);
  }
});

test('new bridge live ingestion acknowledges storage without ERP lookups or writes', async () => {
  const input = await request({ reportOnly: false }).json();
  input.deferProcessing = true;
  const app = harness(null, null, null, { failEvaluation: true });
  const response = await app.POST({ json: async () => input });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).evaluationPending, true);
  assert.equal(app.evaluations(), 0);
  assert.equal(app.updates.find(row => row.name === 'dispatch_settings').update.$max.watermark, 500);
});

test('parallel backfill cannot downgrade live posting ownership of a received line', async () => {
  const input = await request({ syncMode: 'BACKFILL', reportOnly: true }).json();
  const app = harness(structuredClone(input.documents[0]), { _id: 'line-1', sourceAlterId: 100, sourcePresent: true,
    processingState: 'UNPROCESSED', version: 1, syncMode: 'LIVE', reportOnly: false });
  const response = await app.POST({ json: async () => input });
  assert.equal(response.status, 200);
  const line = app.updates.find(row => row.name === 'dispatch_lines' && row.update.$set?.sourceOriginal).update.$set;
  assert.equal(line.syncMode, 'LIVE');
  assert.equal(line.reportOnly, false);
});


test('nightly report-only reconciliation preserves an already authorized automatic backfill queue', async () => {
  const input = await request({ syncMode: 'RECONCILIATION', reportOnly: true }).json();
  const app = harness(structuredClone(input.documents[0]), { _id: 'line-1', sourceAlterId: 100, sourcePresent: true,
    processingState: 'UNPROCESSED', version: 1, syncMode: 'BACKFILL', reportOnly: false });
  const response = await app.POST({ json: async () => input });
  assert.equal(response.status, 200);
  assert.equal(app.evaluations(), 0, 'The report-only import itself cannot evaluate or write');
  const line = app.updates.find(row => row.name === 'dispatch_lines' && row.update.$set?.sourceOriginal).update.$set;
  assert.equal(line.syncMode, 'BACKFILL');
  assert.equal(line.reportOnly, false, 'The existing automatic worker retains ownership');
});
