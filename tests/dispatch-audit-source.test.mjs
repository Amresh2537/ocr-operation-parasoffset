import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { auditSourceSummary, auditXmlRemoval, auditXmlRestore } from '../src/lib/dispatch-audit-source.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

test('audit omits raw XML while preserving business evidence and input', () => {
  const source = { itemName: 'Box', quantity: 12, source: { tallyXml: '<XML/>', details: { job: '123' } }, notes: [{ tallyXml: 'raw', text: 'retain' }] };
  assert.deepEqual(auditSourceSummary(source), { itemName: 'Box', quantity: 12, source: { details: { job: '123' } }, notes: [{ text: 'retain' }] });
  assert.equal(source.source.tallyXml, '<XML/>');
});
test('cleanup and restore touch only approved XML paths and guard concurrent changes', () => {
  const row = { _id: new ObjectId(), outcome: 'POSTED', transactionId: 123, extractedFields: { itemName: 'Box', source: { tallyXml: '<XML/>' } } };
  const plan = auditXmlRemoval(row);
  assert.deepEqual(plan.update, { $unset: { 'extractedFields.source.tallyXml': '' } });
  assert.equal(plan.filter['extractedFields.source.tallyXml'], '<XML/>');
  const restore = auditXmlRestore(plan);
  assert.deepEqual(restore.filter['extractedFields.source.tallyXml'], { $exists: false });
  assert.deepEqual(restore.update, { $set: plan.original });
  assert.equal(auditXmlRemoval({ _id: row._id, extractedFields: { quantity: 2 } }), null);
  assert.throws(() => auditXmlRestore({ _id: row._id, original: { outcome: 'POSTED' } }), /Invalid/);
});

test('audit writer retains overrides, ERP evidence and history without duplicating XML', async () => {
  const { appendDispatchAudit } = await applicationModule('src/lib/dispatch-audit.js', {}, new Set());
  const inserted = [], updated = [];
  const db = { collection: name => ({
    insertOne: async row => { inserted.push({ name, row }); },
    updateOne: async (filter, update) => { updated.push({ name, filter, update }); },
  }) };
  const line = { _id: new ObjectId(), voucherGuid: 'voucher', voucherDate: '2026-04-02', sourceOriginal: {
    itemName: 'Box', quantity: 10, source: { tallyXml: 'repeat'.repeat(1000), orderNo: 'JOB123' },
  }, overrides: { values: { quantity: 8 }, by: { userId: 'reviewer' } }, erpTransactionId: 42 };
  const audit = await appendDispatchAudit(db, line, { outcome: 'POSTED', apiCall: { quantity: 8 }, apiResponse: { id: 42 }, message: 'posted' });
  assert.equal(inserted[0].name, 'dispatch_audit');
  assert.equal(audit.extractedFields.source.tallyXml, undefined);
  assert.equal(audit.extractedFields.source.orderNo, 'JOB123');
  assert.equal(audit.extractedFields.quantity, 10);
  assert.equal(audit.transactionId, 42);
  assert.deepEqual(audit.apiCall, { quantity: 8 });
  assert.deepEqual(audit.apiResponse, { id: 42 });
  assert.equal(audit.overrideValue.values.quantity, 8);
  assert.equal(audit.outcome, 'POSTED');
  assert.equal(updated[0].name, 'dispatch_lines');
  assert.deepEqual(Object.keys(updated[0].update), ['$push']);
});

test('cleanup leaves a changed source alone and rollback restores XML without altering history', async () => {
  const row = { _id: new ObjectId(), outcome: 'POSTED', transactionId: 42, flags: [{ code: 'verified' }],
    extractedFields: { quantity: 10, source: { tallyXml: '<OLD/>' } } };
  const original = structuredClone({ ...row, _id: undefined });
  const db = memorySaveDb({ dispatch_audit: [row] });
  const plan = auditXmlRemoval(row);
  row.extractedFields.source.tallyXml = '<NEW/>';
  assert.equal((await db.collection('dispatch_audit').updateOne(plan.filter, plan.update)).matchedCount, 0);
  row.extractedFields.source.tallyXml = '<OLD/>';
  assert.equal((await db.collection('dispatch_audit').updateOne(plan.filter, plan.update)).modifiedCount, 1);
  assert.equal(row.extractedFields.source.tallyXml, undefined);
  assert.equal(row.outcome, 'POSTED');
  assert.equal(row.transactionId, 42);
  const restore = auditXmlRestore(plan);
  await db.collection('dispatch_audit').updateOne(restore.filter, restore.update);
  assert.deepEqual({ ...row, _id: undefined }, original);
});
