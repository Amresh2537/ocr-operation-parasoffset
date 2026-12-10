import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { dispatchListQuery } from '../src/lib/dispatch-entry-list.mjs';
import { buildDispatchAmendment, amendmentSourceSnapshot } from '../src/lib/dispatch-amendment.mjs';

let transaction, target, applications, verifications, audits, uncertain;
const services = {
  getDispatchTransactionById: async () => structuredClone(transaction),
  findFmsEntries: async () => [], listDispatchOrders: async () => [],
  lookupDispatchOrderForSerial: async () => structuredClone(target),
  previewErpCorrection: async input => ({ ...input, token: 'a'.repeat(64), baseline: structuredClone(transaction) }),
  applyErpCorrection: async (db, input) => {
    applications++;
    const operationId = db.state.dispatch_lines[0].entryEdit.operationId;
    await db.collection('dispatch_erp_corrections').insertOne({ _id: operationId, status: 'VERIFICATION_REQUIRED' });
    if (uncertain) return { status: 'VERIFICATION_REQUIRED' };
    transaction = { ...transaction, ...input.patch, dispatchOrderId: 99 };
    return { status: 'VERIFIED', verified: structuredClone(transaction) };
  },
  verifyErpCorrection: async () => { verifications++; return uncertain ? { status: 'VERIFICATION_REQUIRED' } : { status: 'VERIFIED', verified: structuredClone(transaction) }; },
  appendDispatchAudit: async (_db, _line, audit) => { audits.push(audit); },
};
const app = await applicationModule('src/lib/dispatch-entry-edit.js', services, new Set([
  'src/lib/dispatch-erp-client.js', 'src/lib/dispatch-erp-correction.js', 'src/lib/dispatch-order-lookup.mjs', 'src/lib/dispatch-audit.js',
]));
const actor = { type: 'user', userId: 'reviewer' };
function setup(state = 'POSTED') {
  applications = 0; verifications = 0; audits = []; uncertain = false;
  transaction = { id: 44, jobCardNo: 90, jobCardId: 8, dispatchOrderId: 9, partyName: 'Client', itemName: 'Book', dispatchQty: '100', effectiveQty: '100' };
  target = { confirmed: true, fmsItem: { partyName: 'Client', itemName: 'Book' }, orders: [{ jobCardNo: 91, jobCardId: 88, id: 99 }] };
  const line = { _id: new ObjectId(), version: 3, sourceFingerprint: 'source-1', companyKey: 'paras', voucherGuid: 'guid', sourcePresent: true,
    processingState: state, syncMode: 'LIVE', erpTransactionId: 44, quantity: 100, voucherDate: '2026-11-01', jobReference: '', serialReference: '', proposedPayloads: [{ jobCardNo: 90, dispatchQty: '100' }] };
  return memorySaveDb({ dispatch_lines: [line], dispatch_documents: [{ companyKey: 'paras', voucherGuid: 'guid' }] });
}
async function inputFor(db, jobCardNo = '90') {
  const line = db.state.dispatch_lines[0];
  const input = { action: 'save', version: line.version, values: { jobCardNo, serialReference: '2582' }, approved: true, note: 'Add references omitted at approval.' };
  input.token = (await app.previewDispatchEntryEdit(db, String(line._id), input)).token;
  return input;
}
test('successful entries filter includes force closures before pagination and validates input', () => {
  assert.equal(dispatchListQuery(new URLSearchParams()).filter.$and.some(part => part.processingState?.$nin), false);
  assert.deepEqual(dispatchListQuery(new URLSearchParams('showSuccessful=0')).filter.$and.find(part => part.processingState?.$nin), { processingState: { $nin: ['POSTED', 'ALREADY_RECORDED', 'FORCE_CLOSED'] } });
  assert.deepEqual(dispatchListQuery(new URLSearchParams('showSuccessful=1')).filter.$and.find(part => part.processingState?.$in), { processingState: { $in: ['POSTED', 'ALREADY_RECORDED', 'FORCE_CLOSED'] } });
  assert.throws(() => dispatchListQuery(new URLSearchParams('showSuccessful=bad')), /Invalid successful/);
});
for (const state of ['POSTED', 'ALREADY_RECORDED']) test(`missing references on ${state} are saved with history while retaining source, quantity and posting status`, async () => {
  const db = setup(state), line = db.state.dispatch_lines[0], id = String(line._id);
  const input = await inputFor(db);
  const result = await app.saveDispatchEntryEdit(db, id, input, actor);
  assert.equal(result.status, 'VERIFIED');
  const saved = db.state.dispatch_lines[0];
  assert.equal(saved.processingState, state);
  assert.equal(saved.jobReference, '');
  assert.equal(saved.serialReference, '');
  assert.deepEqual(saved.overrides.values, input.values);
  assert.equal(saved.quantity, 100);
  assert.equal(saved.overrideHistory.length, 1);
  assert.equal(saved.overrides.by.userId, actor.userId);
  assert.equal(applications, 0);
  assert.equal(audits.length, 1);
});
test('stale preview, wrong buyer/product, missing ERP ID, and a concurrent voucher write prevent edits', async () => {
  let db = setup(), id = String(db.state.dispatch_lines[0]._id);
  const input = await inputFor(db);
  transaction.dispatchQty = '99';
  await assert.rejects(app.saveDispatchEntryEdit(db, id, input, actor), /changed/);
  assert.equal(db.state.dispatch_lines[0].overrides, undefined);
  target.fmsItem.partyName = 'Someone else';
  await assert.rejects(inputFor(db), /same ERP buyer and item/);
  db = setup(); id = String(db.state.dispatch_lines[0]._id);
  const current = await inputFor(db);
  db.state.dispatch_documents[0].writeLock = { expiresAt: new Date(Date.now() + 60_000) };
  await assert.rejects(app.saveDispatchEntryEdit(db, id, current, actor), /being updated/);
  db = setup(); delete db.state.dispatch_lines[0].erpTransactionId;
  await assert.rejects(inputFor(db), /single existing/);
  assert.equal(applications, 0);
});
test('changing a posted JOB uses existing ERP correction and refreshes recorded allocation', async () => {
  const db = setup(), id = String(db.state.dispatch_lines[0]._id);
  const result = await app.saveDispatchEntryEdit(db, id, await inputFor(db, '91'), actor);
  assert.equal(result.status, 'VERIFIED');
  const saved = db.state.dispatch_lines[0];
  assert.equal(applications, 1);
  assert.equal(saved.erpTransactionId, 44);
  assert.equal(saved.existingDispatch.jobCardNo, 91);
  assert.equal(saved.proposedPayloads[0].jobCardNo, 91);
  assert.equal(saved.overrides.values.orderId, 99);
  assert.equal(saved.processingState, 'POSTED');
});
test('uncertain JOB correction is persisted, blocks another edit and verifies without applying again', async () => {
  const db = setup(), id = String(db.state.dispatch_lines[0]._id);
  const input = await inputFor(db, '91'); uncertain = true;
  assert.equal((await app.saveDispatchEntryEdit(db, id, input, actor)).status, 'VERIFICATION_REQUIRED');
  assert.equal(db.state.dispatch_lines[0].overrides, undefined);
  await assert.rejects(inputFor(db), /Verify the previous edit/);
  let line = db.state.dispatch_lines[0];
  await app.saveDispatchEntryEdit(db, id, { action: 'verify', version: line.version }, actor);
  assert.equal(verifications, 1); assert.equal(applications, 1);
  uncertain = false; transaction.jobCardNo = 91;
  line = db.state.dispatch_lines[0];
  assert.equal((await app.saveDispatchEntryEdit(db, id, { action: 'verify', version: line.version }, actor)).status, 'VERIFIED');
  assert.equal(applications, 1);
  assert.equal(db.state.dispatch_lines[0].overrides.values.jobCardNo, '91');
});
test('authentication, approval and report-only restrictions cannot be bypassed', async () => {
  const db = setup(), id = String(db.state.dispatch_lines[0]._id), input = await inputFor(db, '91');
  await assert.rejects(app.saveDispatchEntryEdit(db, id, input, {}), /Sign in/);
  await assert.rejects(app.saveDispatchEntryEdit(db, id, { ...input, approved: false }, actor), /Approve/);
  db.state.dispatch_lines[0].reportOnly = true;
  await assert.rejects(app.saveDispatchEntryEdit(db, id, input, actor), /report-only/);
  assert.equal(applications, 0);
});
test('an interrupted edit without persisted ERP intent can be cleared by verification', async () => {
  const db = setup(), line = db.state.dispatch_lines[0];
  line.entryEdit = { status: 'VERIFICATION_REQUIRED', operationId: 'a'.repeat(64) };
  await assert.rejects(app.saveDispatchEntryEdit(db, String(line._id), { action: 'verify', version: line.version }, actor), /before an ERP update was sent/);
  assert.equal(db.state.dispatch_lines[0].entryEdit.status, 'FAILED');
  assert.equal(applications, 0);
});
test('verification after a source revision does not overwrite its references or restore posted status', async () => {
  const db = setup(), id = String(db.state.dispatch_lines[0]._id);
  const input = await inputFor(db, '91'); uncertain = true;
  await app.saveDispatchEntryEdit(db, id, input, actor);
  const line = db.state.dispatch_lines[0];
  line.sourceFingerprint = 'source-2'; line.processingState = 'SOURCE_CHANGED_AFTER_POST';
  uncertain = false; transaction.jobCardNo = 91;
  await app.saveDispatchEntryEdit(db, id, { action: 'verify', version: line.version }, actor);
  assert.equal(db.state.dispatch_lines[0].processingState, 'SOURCE_CHANGED_AFTER_POST');
  assert.equal(db.state.dispatch_lines[0].overrides, undefined);
  assert.equal(db.state.dispatch_lines[0].entryEdit.status, 'VERIFIED');
  assert.equal(applications, 1);
});
test('a pending entry edit blocks source amendments from sending a competing update', () => {
  const db = setup(), line = db.state.dispatch_lines[0];
  line.sourceBeforeChange = amendmentSourceSnapshot(line);
  line.quantity = 110; line.processingState = 'SOURCE_CHANGED_AFTER_POST';
  line.entryEdit = { status: 'VERIFICATION_REQUIRED' };
  const preview = buildDispatchAmendment(line, [transaction]);
  assert.equal(preview.canApprove, false);
  assert.ok(preview.reasons.some(reason => reason.includes('previous entry edit')));
});
test('the voucher lock remains held until the reference save and audit finish', async () => {
  const db = setup(), id = String(db.state.dispatch_lines[0]._id), input = await inputFor(db);
  const collection = db.collection.bind(db);
  let resume, started;
  const saving = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  db.collection = name => {
    const result = collection(name);
    if (name === 'dispatch_lines') {
      const update = result.findOneAndUpdate.bind(result);
      result.findOneAndUpdate = async (query, change, options) => {
        if (change.$set?.overrides) { started(); await gate; }
        return update(query, change, options);
      };
    }
    return result;
  };
  const work = app.saveDispatchEntryEdit(db, id, input, actor);
  await saving;
  await new Promise(resolve => setImmediate(resolve));
  const held = Boolean(db.state.dispatch_documents[0].writeLock);
  resume(); await work;
  assert.equal(held, true, 'another writer must not acquire the voucher while the edit is saving');
  assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
});
test('a cancelled voucher cannot accept an edit even if its line still looks posted', async () => {
  const db = setup(), id = String(db.state.dispatch_lines[0]._id), input = await inputFor(db);
  db.state.dispatch_documents[0].documentState = 'CANCELLED';
  await assert.rejects(app.saveDispatchEntryEdit(db, id, input, actor), /no longer active/);
  assert.equal(db.state.dispatch_lines[0].overrides, undefined);
  assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
  assert.equal(applications, 0);
});
