// Scoped repair approved by the user: existing invoice quantities count only once with their DNs.
import './lib/server-runtime.mjs';
import { MongoClient, BSON } from 'mongodb';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const { getDispatchTransactionById, getDispatchOrder, listDispatchTransactions, patchDispatchTransaction, readDispatchItemBalance, findFmsEntries } = await import('../src/lib/dispatch-erp-client.js');
const { withPostingOrderLocks } = await import('../src/lib/dispatch-posting-rules.mjs');
const { appendDispatchAudit } = await import('../src/lib/dispatch-audit.js');
const { dispatchPostingStatus } = await import('../src/lib/dispatch-posting-status.mjs');
const apply = process.argv.includes('--apply');
// Explicit credential selection after a definite bearer 401, never an automatic
// replay of a write with an uncertain outcome. This changes this process only.
const serviceAuth = process.argv.includes('--service-auth');
if (serviceAuth) {
  if (!process.env.ERP_AUTH_SERVICE_KEY?.trim()) throw Error('ERP service credential is unavailable');
  process.env.ERP_DISPATCH_API_KEY = '';
  process.env.DISPATCH_API_KEY = '';
}
const repairId = 'cbs-1668-3169-duplicate-physical-invoices';
const itemName = 'CLINICAL METHODS IN PEDIATRICS, 6/E, 4TH REPRINT';
const specs = [
  { id: 4534, invoice: '2873/2026-27', dnId: 4552, dn: 'POPL/1573/26-27', challan: '2430', qty: 1500, value: 126600, date: '2026-12-16' },
  { id: 4553, invoice: '2901/2026-27', dnId: 4551, dn: 'POPL/1581/26-27', challan: '2450', qty: 2400, value: 202560, date: '2026-12-18' },
];
const knownIds = new Set([4534, 4553, 4552, 4551, 4538]);
const actor = { type: 'system', userId: 'explicit-user-approved-cbs-1668-reconciliation', displayName: 'User-approved invoice/DN reconciliation' };
const backupDir = `backups/cbs-1668-duplicate-physical/${Date.now()}`;
const patchFor = spec => ({ invoiceNo: spec.invoice, dispatchType: 'Only for Invoice', effectiveQty: '0', dnNo: spec.dn, linkedDnNos: spec.dn, linkedDnIds: [spec.dnId] });
function identity(tx, spec, delivery) {
  assert.ok(tx, 'Transaction unavailable');
  assert.equal(Number(tx.id), delivery ? spec.dnId : spec.id);
  for (const [key, value] of Object.entries({ jobCardNo: 1668, jobCardId: 1769, dispatchOrderId: 2225, dispatchQty: spec.qty })) assert.equal(Number(tx[key]), value, `${tx.id}: ${key} changed`);
  assert.equal(tx.itemName, itemName); assert.equal(tx.challanNo, spec.challan);
  assert.equal(String(tx.dispatchDate).slice(0, 10), spec.date);
  assert.ok(/^CBS PUBLISHERS(?:$| & DISTRIBUTORS PVT\. LTD\., DELHI$)/.test(tx.partyName), 'Unexpected buyer');
  if (delivery) {
    assert.equal(tx.dispatchType, 'Delivery Note'); assert.equal(tx.dnNo, spec.dn);
    assert.ok(!tx.invoiceNo || tx.invoiceNo === spec.invoice, 'DN belongs to another invoice');
    assert.equal(Number(tx.effectiveQty), spec.qty); assert.equal(Number(tx.rate), 0); assert.equal(Number(tx.jobValue), 0);
  } else {
    assert.equal(tx.invoiceNo, spec.invoice); assert.equal(Number(tx.rate), 84.4); assert.equal(Number(tx.jobValue), spec.value);
    assert.ok(['Invoice', 'Only for Invoice'].includes(tx.dispatchType));
    assert.equal(Number(tx.effectiveQty), tx.dispatchType === 'Invoice' ? spec.qty : 0);
    if (tx.dispatchType === 'Invoice') { assert.ok(!tx.dnNo); assert.ok(!tx.linkedDnNos); }
    else { assert.equal(tx.dnNo, spec.dn); assert.equal(tx.linkedDnNos, spec.dn); }
  }
}
function preserved(before, after, mutable = []) {
  for (const key of ['id', 'challanNo', 'dispatchDate', 'jobCardNo', 'jobCardId', 'dispatchOrderId', 'partyName', 'itemName', 'itemCode', 'dispatchQty', 'rate', 'jobValue', 'isAdhoc', 'isBillable'])
    if (!mutable.includes(key)) assert.equal(String(after[key] ?? ''), String(before[key] ?? ''), `ERP altered protected ${key} for ${before.id}`);
}
async function snapshot(db) {
  const [ledger, order, rows] = await Promise.all([
    listDispatchTransactions({ jobCardNo: '1668' }), getDispatchOrder(2225),
    db.collection('dispatch_lines').find({ erpTransactionId: { $in: specs.map(spec => spec.id) } }).toArray(),
  ]);
  assert.equal(rows.length, 2, 'Expected one saved application row for each invoice');
  assert.equal(rows[0].companyKey, rows[1].companyKey);
  for (const spec of specs) {
    const row = rows.find(row => Number(row.erpTransactionId) === spec.id);
    assert.ok(row); assert.equal(row.voucherNumber, spec.invoice); assert.equal(row.jobReference, '1668');
    assert.ok(['POSTED', 'ALREADY_RECORDED'].includes(row.processingState));
  }
  const scoped = ledger.filter(tx => Number(tx.dispatchOrderId) === 2225);
  assert.equal(scoped.length, 5, 'Order ledger changed; do not apply the old repair plan');
  assert.ok(scoped.every(tx => knownIds.has(Number(tx.id))));
  const primary = await Promise.all([...knownIds].map(id => getDispatchTransactionById(id)));
  for (const spec of specs) { identity(primary.find(tx => Number(tx.id) === spec.id), spec, false); identity(primary.find(tx => Number(tx.id) === spec.dnId), spec, true); }
  const other = primary.find(tx => Number(tx.id) === 4538);
  assert.equal(other.dnNo, 'POPL/1577/26-27'); assert.equal(other.dispatchType, 'Delivery Note');
  assert.equal(Number(other.effectiveQty), 2400); assert.equal(Number(other.dispatchQty), 2400);
  assert.equal(Number(other.jobCardId), 1769); assert.equal(Number(other.dispatchOrderId), 2225);
  assert.equal(Number(other.rate), 0); assert.equal(Number(other.jobValue), 0);
  assert.equal(Number(order.orderQty), 7700); assert.equal(Number(order.jobCardId), 1769);
  const counted = primary.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0);
  assert.equal(Number(order.dispatchQty), counted, 'Order and transaction physical quantities disagree');
  const docs = await db.collection('dispatch_documents').find({ companyKey: rows[0].companyKey, voucherGuid: { $in: rows.map(row => row.voucherGuid) } }).toArray();
  assert.ok(docs.every(doc => !(new Date(doc.writeLock?.expiresAt || 0) > new Date())), 'Invoice currently being written');
  return { ledger, primary, order, rows, docs, companyKey: rows[0].companyKey };
}
if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected database');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect(); const db = client.db('parasoffset');
  const initial = await snapshot(db);
  const plan = specs.map(spec => ({ transactionId: spec.id, patch: patchFor(spec), preserveJobValue: spec.value }));
  console.log(JSON.stringify({ apply, plan, beforeDispatched: initial.order.dispatchQty, expectedDispatched: 6300, expectedPending: 1400 }));
  if (apply) await withPostingOrderLocks(db, initial.companyKey, [{ dispatchOrderId: 2225, dispatchType: 'Invoice', jobCardNo: 1668, itemName }], async () => {
    const before = await snapshot(db);
    await mkdir(backupDir, { recursive: true, mode: 0o700 });
    await writeFile(`${backupDir}/before.ejson`, BSON.EJSON.stringify(before, null, 2), { mode: 0o600 });
    await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: repairId }, { $set: { approvedBy: actor, approvedScope: plan, backupDir, startedAt: new Date(), status: 'RUNNING' } }, { upsert: true });
    for (const spec of specs) {
      const original = before.primary.find(tx => Number(tx.id) === spec.id);
      const row = before.rows.find(row => Number(row.erpTransactionId) === spec.id);
      const patch = patchFor(spec);
      const prior = await db.collection('dispatch_reconciliation_repairs').findOne({ _id: repairId });
      let after = await getDispatchTransactionById(spec.id);
      identity(after, spec, false);
      if (after.dispatchType !== 'Only for Invoice') {
        const previous = prior.operations?.[spec.id];
        assert.ok(!previous || (serviceAuth && previous.error === 'Unauthorized' && previous.status === 'SENDING'),
          'Earlier repair intent exists; verify the previous outcome before any retry');
        if (previous) await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: repairId }, {
          $push: { rejectedAttempts: { ...previous, transactionId: spec.id, status: 'REJECTED_AUTH', verifiedUnchangedAt: new Date() } },
        });
        await appendDispatchAudit(db, row, { actor, outcome: 'RECONCILIATION_PREPARED', apiCall: { method: 'PATCH', transactionId: spec.id, patch }, message: 'User approved removal of duplicate invoice physical quantity; preserve invoice value and existing DNs.', resolved: false });
        await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: repairId }, { $set: { [`operations.${spec.id}`]: { status: 'SENDING', before: original, patch, at: new Date() } } });
        try { await patchDispatchTransaction(spec.id, patch, { idempotencyKey: `${repairId}:${spec.id}` }); }
        catch (error) {
          await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: repairId }, { $set: { status: 'VERIFICATION_REQUIRED', [`operations.${spec.id}.error`]: String(error.message) } });
          throw error;
        }
        after = await getDispatchTransactionById(spec.id);
      }
      identity(after, spec, false); assert.equal(after.dispatchType, 'Only for Invoice'); preserved(original, after);
      let dn = await getDispatchTransactionById(spec.dnId); identity(dn, spec, true);
      if (!dn.invoiceNo) {
        const current = await db.collection('dispatch_reconciliation_repairs').findOne({ _id: repairId });
        assert.ok(!current.operations?.[spec.id]?.dnMapping, 'An earlier DN mapping intent exists; verify its outcome before retrying');
        const dnPatch = { invoiceNo: spec.invoice };
        await appendDispatchAudit(db, row, { actor, outcome: 'RECONCILIATION_PREPARED', apiCall: { method: 'PATCH', transactionId: spec.dnId, patch: dnPatch }, message: 'ERP did not apply linkedDnIds; explicitly link this existing DN to its approved invoice, keeping its physical quantity unchanged.', resolved: false });
        await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: repairId }, { $set: { [`operations.${spec.id}.dnMapping`]: { status: 'SENDING', before: dn, patch: dnPatch, at: new Date() } } });
        await patchDispatchTransaction(spec.dnId, dnPatch, { idempotencyKey: `${repairId}:dn:${spec.dnId}` });
        dn = await getDispatchTransactionById(spec.dnId);
        identity(dn, spec, true);
        await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: repairId }, { $set: { [`operations.${spec.id}.dnMapping.status`]: 'VERIFIED', [`operations.${spec.id}.dnMapping.after`]: dn } });
      }
      assert.equal(dn.invoiceNo, spec.invoice, 'DN invoice ownership mapping not verified');
      preserved(before.primary.find(tx => Number(tx.id) === spec.dnId), dn);
      await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: repairId }, { $set: { [`operations.${spec.id}.status`]: 'ERP_VERIFIED', [`operations.${spec.id}.after`]: after, [`operations.${spec.id}.dnAfter`]: dn } });
      if (row.erpQuantityReconciliation?.repairId === repairId) {
        assert.ok(row.writePayloads?.length && row.writePayloads.every(payload => payload.dispatchType === 'Only for Invoice' && Number(payload.effectiveQty) === 0 && payload.linkedDnNos === spec.dn), 'Stored repaired evidence does not match');
        await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: repairId }, { $set: { [`operations.${spec.id}.status`]: 'APP_VERIFIED' } });
        continue;
      }
      const now = new Date();
      const canonical = payload => ({ ...payload, ...patch });
      const set = { erpTransactions: [after], existingDispatch: after, verifiedAt: now, updatedAt: now,
        erpQuantityReconciliation: { repairId, at: now, transactionId: spec.id, physicalQty: 0, linkedDnId: spec.dnId, linkedDnNo: spec.dn, approvedBy: actor },
        writePayloads: (row.writePayloads || []).map(canonical), proposedPayloads: (row.proposedPayloads || []).map(canonical) };
      set.postingStatus = { ...dispatchPostingStatus({ ...row, ...set }), checkedAt: now, sourceVersion: Number(row.version || 0) + 1 };
      const changed = await db.collection('dispatch_lines').updateOne({ _id: row._id, version: row.version, erpTransactionId: spec.id, processingState: row.processingState }, {
        $set: set, $inc: { version: 1 }, $push: { erpReconciliationHistory: { repairId, at: now, actor, before: { writePayloads: row.writePayloads, proposedPayloads: row.proposedPayloads, erpTransactions: row.erpTransactions, manualItemVerification: row.manualItemVerification }, after } },
      });
      assert.equal(changed.modifiedCount, 1, 'Application row changed; ERP is corrected but app evidence needs reconciliation');
      await appendDispatchAudit(db, { ...row, ...set }, { actor, outcome: 'RECONCILIATION_VERIFIED', apiResponse: { invoice: after, delivery: dn }, transactionId: spec.id, message: 'Existing invoice converted to billing-only. Physical DN quantity and invoice amount preserved; no new dispatch created.', resolved: true });
      await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: repairId }, { $set: { [`operations.${spec.id}.status`]: 'APP_VERIFIED' } });
      console.log(JSON.stringify({ verified: spec.id, invoice: spec.invoice, physicalQty: after.effectiveQty, value: after.jobValue, linkedDn: dn.dnNo }));
    }
    const final = await snapshot(db);
    assert.equal(Number(final.order.dispatchQty), 6300); assert.equal(Number(final.order.pendingQty), 1400);
    // ERP's FMS customer label differs from the legacy order label. Resolve the
    // actual JOB/S.No target before querying the item view's exact buyer filter.
    const targets = (await findFmsEntries({ jobNo: '1668', serialNumber: '3169', voucherDate: '2026-12-18' }))
      .filter(entry => Number(entry.jobNo) === 1668 && Number(entry.serialNumber) === 3169 && Number(entry.jobCardId) === 1769 && entry.itemName === itemName);
    assert.equal(targets.length, 1, 'JOB/S.No item view identity is ambiguous');
    const balance = await readDispatchItemBalance(targets[0]);
    assert.equal(balance.dispatchedQty, 6300); assert.equal(Number(balance.pendingQty), 1400);
    const report = { at: new Date(), repairId, order: final.order, balance, transactions: final.primary, erpCreates: 0, erpDeletes: 0 };
    await writeFile(`${backupDir}/verified.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
    await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: repairId }, { $set: { status: 'VERIFIED', verifiedAt: new Date(), report } });
    console.log(JSON.stringify({ status: 'VERIFIED', dispatched: 6300, pending: 1400, invoiceValuesPreserved: true, backupDir }));
  });
} finally { await client.close(); }
