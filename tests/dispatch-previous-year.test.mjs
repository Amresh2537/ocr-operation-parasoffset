import test from 'node:test';
import assert from 'node:assert/strict';
import { previousYearJobProof, fmsEntriesForDispatchSource } from '../src/lib/dispatch-fiscal-year.mjs';
import { lookupDispatchOrderForSerial } from '../src/lib/dispatch-order-lookup.mjs';
import { resolveManualDispatchTarget, manualDispatchPayloads } from '../src/lib/dispatch-manual-submit.mjs';
import { evaluateDispatchRules } from '../src/lib/dispatch-rules.mjs';
import { postingAllocationKey, fmsPostingCapacity } from '../src/lib/dispatch-posting-rules.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { ObjectId } from 'mongodb';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const actor = { type: 'user', userId: 'reviewer' };
const source = { _id: 'line-1521', sourceFingerprint: 'source-v1', voucherTypeName: 'Delivery Challan',
  voucherNumber: 'POPL/1521/26-27', challanNo: '2308', voucherDate: '2026-12-07', partyName: 'Om Book International',
  jobReference: '1769', serialReference: '3436', itemName: 'PRINTED BOOKS', quantity: 1113,
  description: 'DOT TO DOT COLOURING BOOK LEVEL 1\nISBN:- 9789385273209\nJOB:- 1769' };
const old = { id: 3709, jobNo: 1769, serialNumber: 3436, date: '28/01/2026', jobCardId: null,
  partyName: 'OM BOOKS INTERNATIONAL', itemName: 'DO TO DOT COLOURING BOOK LEVEL 1 (OM-25-POR-4121)', itemCode: '9789385273209', qty: '3,000' };
const current = { id: 19109, jobNo: 1769, serialNumber: 3361, date: '10/12/2026', jobCardId: 1870,
  partyName: 'PACXGEN INTERNATIONAL', itemName: 'MONOCARTON LIME LIFE POUR HOME AIR FRESHENER 10G', qty: '10000' };
const reviewed = (entry = old) => ({ ...source, overrides: { previousYearJob: previousYearJobProof(source, [entry], entry.id, actor) } });

test('POPL/1521 discovers the exact previous-year book without authorizing it implicitly', async () => {
  const api = { findFmsEntries: async input => { assert.equal(input.includePreviousYears, true); return [current, old]; }, listDispatchOrders: async () => [] };
  const input = { jobNo: '1769', serialNumber: '3436', date: source.voucherDate, partyName: source.partyName,
    itemName: source.itemName, description: source.description };
  const preview = await lookupDispatchOrderForSerial(input, api);
  assert.equal(preview.confirmed, false);
  assert.equal(preview.previousYearCandidate.id, 3709);
  assert.equal(preview.previousYearCandidate.fiscalYear, '2025-26');
  const chosen = await lookupDispatchOrderForSerial({ ...input, previousYearEntryId: 3709 }, api);
  assert.equal(chosen.confirmed, true);
  assert.equal(chosen.fmsItem.serialNumber, 3436);
  assert.throws(() => resolveManualDispatchTarget(source, [current, old]), /identify/);
});

test('confirmation selects the old immutable item and preserves dispatch date, capacity and duplicate checks', () => {
  const row = reviewed();
  assert.deepEqual(fmsEntriesForDispatchSource([current, old], row), [old]);
  const target = resolveManualDispatchTarget(row, [current, old]);
  assert.equal(target.id, 3709);
  const result = evaluateDispatchRules({ source: row, jobEntries: [old], overrides: row.overrides });
  assert.equal(result.outcome, 'READY_TO_POST');
  const payload = result.payloads[0];
  assert.equal(payload.dispatchDate, '2026-12-07');
  assert.equal(payload.jobCardId, undefined);
  assert.equal(payload.serialNumber, '3436');
  assert.equal(postingAllocationKey(payload), 'fms:3709');
  assert.equal(fmsPostingCapacity(row, payload._fmsAllocation, 1113, [], []).projectedQty, 1113);
  assert.throws(() => fmsPostingCapacity(row, payload._fmsAllocation, 3001, [], []), /allowed/);
  const tx = { ...payload, id: 5001, jobCardId: null };
  assert.equal(evaluateDispatchRules({ source: row, jobEntries: [old], transactions: [tx], overrides: row.overrides }).outcome, 'ALREADY_RECORDED');
  const [manual] = manualDispatchPayloads(row, row, { createdBy: 'Reviewer', actorId: 'reviewer', attemptId: 'test', at: new Date() }, target);
  assert.equal(manual.jobCardId, undefined);
  assert.equal(manual.itemCode, old.itemCode);
  assert.equal(manual.dispatchQty, '1113');
});

test('previous-year confirmation binds the ERP identity while source customer/product labels may differ', () => {
  const row = reviewed();
  for (const change of [{ _id: 'another-line' }, { sourceFingerprint: 'new-source' }, { voucherDate: '2026-12-08' },
    { jobReference: '1770' }, { serialReference: '3435' }]) {
    assert.deepEqual(fmsEntriesForDispatchSource([old], { ...row, ...change }), []);
    assert.notEqual(evaluateDispatchRules({ source: { ...row, ...change }, jobEntries: [old] }).outcome, 'READY_TO_POST');
  }
  for (const change of [{ itemCode: 'other-isbn' }, { itemName: 'Other book' }, { date: '29/01/2026' }])
    assert.deepEqual(fmsEntriesForDispatchSource([{ ...old, ...change }], row), []);
  assert.throws(() => previousYearJobProof(source, [{ ...old, date: '01/04/2027' }], old.id, actor), /Confirm/);
  assert.throws(() => previousYearJobProof(source, [old], old.id, { type: 'system' }), /Confirm/);
  assert.equal(resolveManualDispatchTarget({ ...row, partyName: 'Other buyer' }, [old]).partyName, old.partyName);
  assert.equal(resolveManualDispatchTarget({ ...row, description: 'Other book ISBN: 9999999999999' }, [old]).itemName, old.itemName);
  assert.deepEqual(fmsEntriesForDispatchSource([current, old], { ...row, overrides: {} }), [current]);
});

test('old-year items with internal job-card IDs also resolve and retain their ID', () => {
  const entry = { ...old, jobCardId: 123 };
  const row = reviewed(entry);
  const result = evaluateDispatchRules({ source: row, jobEntries: [entry], overrides: row.overrides });
  assert.equal(result.outcome, 'READY_TO_POST');
  assert.equal(result.payloads[0].jobCardId, 123);
});

test('legacy previous-year items without an order retain their native projection without assigning a reused card ID', async t => {
  const before = process.env.ERP_AUTH_SERVICE_KEY;
  process.env.ERP_AUTH_SERVICE_KEY = 'test';
  t.after(() => before === undefined ? delete process.env.ERP_AUTH_SERVICE_KEY : process.env.ERP_AUTH_SERVICE_KEY = before);
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).pathname === '/api/dispatch-service/orders') return Response.json({ data: [], total: 0 });
    assert.match(String(url), /\/api\/dispatch\/pending\?clientName=/);
    return Response.json([{ job_card_id: null, job_card_number: '1769', item_name: old.itemName, party_name: old.partyName,
      dispatched_qty: '0', pending_qty: '3000' }]);
  });
  const api = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  assert.deepEqual(await api.readDispatchItemBalance(old), { dispatchedQty: 0, pendingQty: '3000' });
});

test('Save & check persists an audited previous-year confirmation before preparing the old item', async () => {
  const row = { ...source, _id: new ObjectId(), version: 1, sourcePresent: true, companyKey: 'paras', voucherGuid: 'v1521',
    processingState: 'REVIEW_REQUIRED', reportOnly: true, flags: [] };
  const db = memorySaveDb({ dispatch_lines: [row], dispatch_documents: [{ companyKey: 'paras', voucherGuid: 'v1521' }] });
  const audits = [];
  const io = {
    findFmsEntries: async input => { assert.equal(input.includePreviousYears, true); return [current, old]; },
    lookupCandidatesForLine: async () => ({ orders: [], jobCards: [], jobEntries: [old] }),
    listDispatchTransactions: async () => [], getDispatchTransaction: async () => null,
    checkDispatchDuplicate: async () => null, dispatchWritesEnabled: () => true,
    appendDispatchAudit: async (_db, _row, event) => audits.push(event),
  };
  const app = await applicationModule('src/lib/dispatch-processing.js', io, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const result = await app.saveDispatchOverride(db, row._id, { version: 1, previousYearEntryId: 3709 }, actor);
  assert.equal(result.processingState, 'READY_TO_POST');
  assert.equal(result.overrides.previousYearJob.entryId, 3709);
  assert.equal(result.overrides.previousYearJob.by.userId, actor.userId);
  assert.equal(db.state.dispatch_lines[0].overrideHistory[0].previousYearJob.entryId, 3709);
  assert.match(audits[0].message, /previous-year job/);
  assert.equal(result.proposedPayloads[0]._fmsAllocation.id, 3709);
  assert.equal(row.voucherDate, source.voucherDate);
});

test('the authenticated save route carries the selected old item through guarded corrections and posting', async () => {
  const id = new ObjectId().toString(), calls = [];
  const { POST } = await applicationModule('src/app/api/dispatch/lines/[id]/route.js', {
    canAccessDispatch: async () => true, erpSession: async () => ({ user: { userId: 'reviewer' } }), database: async () => ({}),
    previewManualDispatchLine: async () => ({ token: 'a'.repeat(64), canSubmit: true, mode: 'NEW_INVOICE', issues: [] }),
    prepareReviewedInvoiceBilling: async () => ({ version: 1 }),
    saveDispatchOverride: async (_db, _id, input, reviewer) => {
      assert.equal(input.previousYearEntryId, 3709); assert.equal(reviewer.userId, 'reviewer');
      calls.push('confirm'); return { version: 2 };
    },
    postDispatchLine: async (_db, _id, options) => {
      assert.equal(options.expectedVersion, 2); calls.push('post'); return { processingState: 'POSTED', version: 3 };
    },
    errorResponse: error => Response.json({ error: error.message }, { status: 400 }),
  }, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js', 'src/lib/erp.js', 'src/lib/dispatch-processing.js', 'src/lib/dispatch-invoice-billing.js']));
  const response = await POST(new Request('http://test/line', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'save_to_erp', summaryToken: 'a'.repeat(64), version: 1, corrections: { values: {}, previousYearEntryId: 3709 } }) }), { params: Promise.resolve({ id }) });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, ['confirm', 'post']);
});
