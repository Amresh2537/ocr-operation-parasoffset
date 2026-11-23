import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { evaluateDispatchRules } from '../src/lib/dispatch-rules.mjs';
import { dispatchReviewFields } from '../src/lib/dispatch-review.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const source = { voucherTypeName: 'Sales', voucherNumber: '50/2026-27', voucherDate: '2026-10-29',
  partyName: 'Acme Packaging', itemName: 'PRINTED BOX', description: 'Royal Gift Carton', challanNo: '110', quantity: 100 };
const order = { id: 10, jobCardNo: 900, itemName: 'Royal Gift Carton', partyName: 'Acme Packaging', pendingQty: '500', orderQty: '1000' };
const evaluate = (changes = {}, orders = [order], extra = {}) => evaluateDispatchRules({ source: { ...source, ...changes }, orders, missingJobInvoiceMode: 'automatic', ...extra });

test('unique client and exact specific product resolve a missing invoice job automatically', () => {
  const result = evaluate();
  assert.equal(result.outcome, 'READY_TO_POST');
  assert.equal(result.automaticMatch.jobCardNo, 900);
  assert.equal(result.payloads[0].jobCardNo, 900);
  assert.equal(result.flags.find(flag => flag.code === 'missing_job_reference_on_invoice').severity, 'visibility');
  assert.equal(source.jobReference, undefined, 'ERP resolution must not fabricate Tally evidence');
});

test('automatic resolution also supports exact PO/product evidence and whole item codes', () => {
  assert.equal(evaluate({ description: 'New Royal Gift Carton packaging', poNumber: 'PO-1' }, [{ ...order, poNo: 'PO-1' }]).outcome, 'READY_TO_POST');
  assert.equal(evaluate({ description: 'VPKO 5912' }, [{ ...order, itemCode: '5912' }]).outcome, 'READY_TO_POST');
  assert.equal(evaluate({ description: 'VPKO 15912' }, [{ ...order, itemCode: '5912' }]).automaticMatch, null);
});

test('a complete title line survives packing text and preserves numeric grade identity without a printed JOB', () => {
  const orders = [6, 7].map(grade => ({ ...order, id: grade, itemName: `AA Series History ${grade}` }));
  const result = evaluate({ description: 'AA Series History 6\nISBN: 9789356186248\n10 CRTN X 10' }, orders);
  assert.equal(result.outcome, 'READY_TO_POST');
  assert.equal(result.payloads[0].dispatchOrderId, 6);
  assert.equal(result.automaticMatch.orderId, 6);
  assert.equal(evaluate({ description: 'AA Series History 6\n10 CRTN X 10' }, [orders[0], { ...orders[0], id: 99 }]).outcome, 'REVIEW_REQUIRED');
  assert.equal(evaluate({ description: 'AA Series History\n10 CRTN X 10' }, orders).outcome, 'REVIEW_REQUIRED');
  assert.equal(evaluate({ description: 'AA Series History 8\n10 CRTN X 10' }, orders).outcome, 'REVIEW_REQUIRED');
});

test('publisher book/books spelling supports an exact title but preserves brand and other holds', () => {
  const popup = { ...order, itemName: 'POPUP GANESHA', partyName: 'OM BOOKS INTERNATIONAL' };
  const changes = { partyName: 'Om Book International', description: 'POPUP GANESHA\nISBN: 9789363958289\n1 CRTN X 16', quantity: 16 };
  assert.equal(evaluate(changes, [popup]).outcome, 'READY_TO_POST');
  assert.equal(evaluate({ ...changes, partyName: 'Other Book International' }, [popup]).outcome, 'REVIEW_REQUIRED');
  assert.equal(evaluate({ ...changes, challanNo: '' }, [popup]).outcome, 'READY_TO_POST');
  assert.equal(evaluate(changes, [{ ...popup, pendingQty: '0' }]).outcome, 'REVIEW_REQUIRED');
});

test('generic, partial, conflicting-party and ambiguous matches still require review', () => {
  for (const [changes, orders] of [
    [{ description: '' }, [order]],
    [{ description: 'Royal Gift Carton TOP BOTTOM' }, [order]],
    [{ partyName: 'Other Buyer' }, [order]],
    [{}, [order, { ...order, id: 11, jobCardNo: 901 }]],
    [{}, [{ ...order, pendingQty: null }]],
  ]) {
    const result = evaluate(changes, orders);
    assert.equal(result.outcome, 'REVIEW_REQUIRED');
    assert.equal(result.automaticMatch, null);
  }
  assert.equal(evaluate({}, [order], { missingJobInvoiceMode: 'review' }).outcome, 'REVIEW_REQUIRED', 'explicit review policy remains supported');
});

test('automatic job resolution preserves required document identity, quantity and DN checks', () => {
  assert.ok(evaluate({ challanNo: '', voucherNumber: '' }).flags.some(flag => flag.code === 'missing_document_number' && flag.severity === 'block'));
  const zero = evaluate({ jobReference: '900' }, [{ ...order, pendingQty: '0' }]);
  assert.equal(zero.outcome, 'REVIEW_REQUIRED');
  assert.ok(zero.flags.some(flag => flag.code === 'qty_exceeds_pending'));
  const dn = evaluate({}, [order], { localConflicts: [{ kind: 'DN_PENDING' }] });
  assert.equal(dn.outcome, 'REVIEW_REQUIRED');
  assert.ok(dn.flags.some(flag => flag.code === 'dn_referenced_never_written'));
  const wrongJob = evaluate({ jobReference: '999' });
  assert.equal(wrongJob.outcome, 'REVIEW_REQUIRED');
  assert.ok(wrongJob.flags.some(flag => flag.code === 'sno_discrepancy_doc_vs_erp'));
});

test('an exact printed product title resolves grade variants within the explicit job without dropping numeric identity', () => {
  const orders = [1, 6, 7].map(grade => ({ ...order, id: grade, jobCardNo: 2255, itemName: `AA Series History ${grade}` }));
  const result = evaluate({ itemName: 'PRINTED BOOKS', description: 'AA series history -6\n28 Crtn x 70 + 1 Crtn x 40', jobReference: '2255' }, orders);
  assert.equal(result.outcome, 'READY_TO_POST');
  assert.equal(result.matchedOrders[0].id, 6);
  const ambiguous = evaluate({ itemName: 'PRINTED BOOKS', description: 'AA series history -6', jobReference: '2255' }, [orders[1], { ...orders[1], id: 99 }]);
  assert.equal(ambiguous.outcome, 'REVIEW_REQUIRED');
  assert.ok(ambiguous.flags.some(flag => flag.code === 'missing_dispatch_order'));
});

test('third step asks for unresolved fields instead of every absent optional source field', () => {
  assert.deepEqual(dispatchReviewFields({ ...source, automaticMatch: { jobCardNo: 900 } }), { challan: false, job: false, serial: false, dn: false });
  const fields = dispatchReviewFields({ ...source, challanNo: '', flags: [{ code: 'missing_chalan', severity: 'block' }] });
  assert.equal(fields.challan, false);
  assert.equal(fields.serial, false);
  assert.equal(fields.dn, false);
});

let writes = 0, audits = 0;
const erpServices = {
  listDispatchTransactions: async () => [], getDispatchTransaction: async () => null,
  lookupCandidatesForLine: async () => ({ orders: [order], jobCards: [], jobEntries: [] }),
  findFmsEntries: async () => [], checkDispatchDuplicate: async () => null,
  appendDispatchAudit: async () => { audits++; }, dispatchWritesEnabled: () => true,
  recordDispatchPayloads: async () => { writes++; throw Error('Review must not write'); },
};
const { evaluateDispatchLine, saveDispatchOverride, postDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', erpServices, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
const heldRow = changes => ({ ...source, _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'source-review', processingState: 'UNPROCESSED', version: 1,
  sourcePresent: true, quantityRole: 'physical_item', reportOnly: true, syncMode: 'RECONCILIATION',
  reviewHold: { manualApprovalRequired: true, importId: 'sheet-import', reason: 'Google Sheet source awaits verified reconciliation before ERP posting.' }, ...changes });

test('source-held Save & recheck checks ERP and retains approval instead of returning UNPROCESSED', async () => {
  const row = heldRow({ reportOnly: false, syncMode: 'LIVE' });
  const db = memorySaveDb({ dispatch_lines: [row] });
  const result = await saveDispatchOverride(db, row._id, { version: 1, values: { challanNo: '1971' }, note: 'Corrected from original document', processWithUpload: true }, { type: 'user' });
  assert.equal(result.processingState, 'REVIEW_REQUIRED');
  assert.ok(result.evaluatedAt);
  assert.equal(result.automaticMatch.orderId, 10);
  assert.ok(result.reviewHold);
  assert.ok(result.flags.some(flag => flag.code === 'source_review_approval'));
  assert.equal(result.overrides.values.challanNo, '1971');
  assert.equal(row.challanNo, '110', 'Original source remains unchanged');
  assert.equal(writes, 0);
  await assert.rejects(postDispatchLine(db, row._id, { expectedVersion: result.version }), /awaiting review/);
});

test('explicit source confirmation is versioned, audited and rechecked without posting or changing import mode', async () => {
  const row = heldRow();
  const db = memorySaveDb({ dispatch_lines: [row] });
  const result = await saveDispatchOverride(db, row._id, { version: 1, confirmSourceReview: true, note: 'Compared source quantity and item with original invoice', processWithUpload: true }, { type: 'user', userId: 'reviewer' });
  assert.equal(result.processingState, 'READY_TO_POST');
  assert.equal(result.reviewHold, undefined);
  assert.equal(row.reviewHold, undefined);
  assert.equal(result.sourceReviewApproval.actor.userId, 'reviewer');
  assert.equal(result.sourceReviewApproval.importId, 'sheet-import');
  assert.equal(result.sourceReviewApproval.hold.manualApprovalRequired, true);
  assert.equal(result.reportOnly, true);
  assert.equal(result.syncMode, 'RECONCILIATION');
  assert.equal(writes, 0);
});

test('source approval rejects stale versions, missing fields, unresolved allocation/conflicts and noninteractive calls', async () => {
  for (const [changes, input, actor, pattern] of [
    [{}, { version: 0 }, { type: 'user' }, /changed in another session/],
    [{ quantity: 0 }, {}, { type: 'user' }, /Physical quantity/],
    [{ tallyJsonEvidence: { references: { allocationRequired: true } } }, {}, { type: 'user' }, /allocation is unresolved/],
    [{ tallyJsonEvidence: { conflicts: [{ field: 'quantity', existing: 100, incoming: 3005 }] } }, {}, { type: 'user' }, /differences still require reconciliation/],
    [{}, {}, { type: 'mcp' }, /interactive reviewer/],
    [{ attemptId: 'prior-attempt' }, {}, { type: 'user' }, /previous ERP write attempt/],
    [{}, { note: '' }, { type: 'user' }, /at least 10 characters/],
  ]) {
    const row = heldRow(changes);
    const db = memorySaveDb({ dispatch_lines: [row] });
    await assert.rejects(saveDispatchOverride(db, row._id, { version: 1, confirmSourceReview: true, note: 'Reviewed original invoice', ...input }, actor), pattern);
    assert.ok(row.reviewHold);
    assert.equal(row.version, 1);
  }
  assert.equal(writes, 0);
});
test('application evaluation persists automatic ERP resolution without modifying source or posting', async () => {
  const row = { ...source, _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'v1', processingState: 'UNPROCESSED', version: 1, sourcePresent: true, reportOnly: false, syncMode: 'LIVE' };
  const db = memorySaveDb({ dispatch_lines: [row] });
  const result = await evaluateDispatchLine(db, row._id, { autoPost: false });
  assert.equal(result.processingState, 'READY_TO_POST');
  assert.equal(result.automaticMatch.orderId, 10);
  assert.equal(row.reviewAutomationVersion, 1);
  assert.equal(row.jobReference, undefined);
  assert.equal(row.overrides, undefined);
  assert.equal(writes, 0);
});

test('rechecking stored invoice text recovers printed references for matching and review display', async () => {
  const row = { ...source, _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'v2', processingState: 'REVIEW_REQUIRED', version: 1,
    jobReference: '', serialReference: '-', description: 'Royal Gift Carton S.NO:- 101, JOB:- 900' };
  const db = memorySaveDb({ dispatch_lines: [row] });
  const result = await evaluateDispatchLine(db, row._id, { autoPost: false });
  assert.equal(result.processingState, 'READY_TO_POST');
  assert.equal(result.jobReference, '900');
  assert.equal(result.serialReference, '101');
  assert.equal(result.proposedPayloads[0].jobCardNo, 900);
  assert.equal(writes, 0);
});

test('stored older-bridge XML recovers omitted product text and references during evaluation without refetching Tally', async () => {
  const row = { ...source, _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'older-bridge', processingState: 'REVIEW_REQUIRED', version: 1,
    description: 'Royal Gift', jobReference: '', serialReference: '-', source: { tallyXml: '<ALLINVENTORYENTRIES.LIST><BASICUSERDESCRIPTION>Royal Gift</BASICUSERDESCRIPTION><BASICUSERDESCRIPTION>Carton JOB:900 S.NO:101</BASICUSERDESCRIPTION></ALLINVENTORYENTRIES.LIST>' } };
  const db = memorySaveDb({ dispatch_lines: [row] });
  const result = await evaluateDispatchLine(db, row._id, { autoPost: false });
  assert.equal(result.description, 'Royal Gift\nCarton JOB:900 S.NO:101');
  assert.equal(result.jobReference, '900');
  assert.equal(result.serialReference, '101');
  assert.equal(result.processingState, 'READY_TO_POST');
  assert.equal(writes, 0);
});

test('identical automatic rechecks refresh the row without growing duplicate audit events; explicit reviews stay logged', async () => {
  audits = 0;
  const row = { ...source, _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'repeat', processingState: 'UNPROCESSED', version: 1 };
  const db = memorySaveDb({ dispatch_lines: [row] });
  await evaluateDispatchLine(db, row._id, { autoPost: false });
  assert.equal(audits, 1);
  await evaluateDispatchLine(db, row._id, { autoPost: false });
  assert.equal(audits, 1);
  await evaluateDispatchLine(db, row._id, { autoPost: false, actor: { type: 'user', userId: 'admin' } });
  assert.equal(audits, 2);
  assert.equal(writes, 0);
});

let allowed = true, db, processingOptions, processedIds, dbReads = 0;
const routeServices = {
  canAccessDispatch: async () => allowed,
  erpSession: async () => ({ user: { userId: 'reviewer' } }),
  database: async () => { dbReads++; return db; },
  errorResponse: error => Response.json({ error: error.message }, { status: error.status || 500 }),
  processDispatchLines: async (_db, ids, options) => { processingOptions = options; processedIds = ids.map(String); return ids.map(id => ({ id: String(id), state: 'READY_TO_POST' })); },
};
const { POST } = await applicationModule('src/app/api/dispatch/review/route.js', routeServices, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/erp.js', 'src/lib/http.js', 'src/lib/dispatch-processing.js']));

test('background review requires dispatch access and validates the excluded row', async () => {
  allowed = false; dbReads = 0;
  assert.equal((await POST(new Request('http://local/api/dispatch/review', { method: 'POST' }))).status, 403);
  assert.equal(dbReads, 0);
  allowed = true;
  assert.equal((await POST(new Request('http://local/api/dispatch/review?exclude=bad', { method: 'POST' }))).status, 400);
  assert.equal(dbReads, 0);
});

test('background review is bounded, excludes selected/posted/uncertain rows and cannot auto-post', async () => {
  const rows = Array.from({ length: 8 }, () => ({ _id: new ObjectId(), voucherDate: '2026-04-01', sourcePresent: true, processingState: 'REVIEW_REQUIRED' }));
  const selected = rows[0];
  const excluded = ['POSTED', 'ALREADY_RECORDED', 'POSTING', 'VERIFICATION_REQUIRED', 'REJECTED'].map(processingState => ({ _id: new ObjectId(), sourcePresent: true, processingState }));
  db = memorySaveDb({ dispatch_lines: [selected, ...excluded, ...rows.slice(1), { _id: new ObjectId(), sourcePresent: true, processingState: 'REVIEW_REQUIRED', reviewAutomationVersion: 1 }] });
  const response = await POST(new Request(`http://local/api/dispatch/review?exclude=${selected._id}`, { method: 'POST' }));
  assert.equal(response.status, 200);
  assert.equal(processedIds.length, 5);
  assert.ok(!processedIds.includes(String(selected._id)));
  assert.ok(excluded.every(row => !processedIds.includes(String(row._id))));
  assert.equal(processingOptions.autoPost, false);
  assert.equal(processingOptions.concurrency, 2);
});

test('background review excludes pre-April rows and processes by document date rather than fetch time', async () => {
  const row = (voucherDate, updatedAt) => ({ _id: new ObjectId(), sourcePresent: true, processingState: 'UNPROCESSED', voucherDate, updatedAt: new Date(updatedAt) });
  const old = row('2026-02-01', '2026-01-01'), later = row('2026-04-02', '2026-01-01'), first = row('2026-04-01', '2026-11-11');
  db = memorySaveDb({ dispatch_lines: [old, later, first] });
  const response = await POST(new Request('http://local/api/dispatch/review', { method: 'POST' }));
  assert.equal(response.status, 200);
  assert.deepEqual(processedIds, [String(first._id), String(later._id)]);
});
