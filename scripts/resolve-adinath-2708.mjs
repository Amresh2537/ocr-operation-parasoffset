// Explicit user-requested correction of one existing invoice. Default: dry-run.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { expandDispatchSources } from '../src/lib/dispatch-source-compression.mjs';
import { effectiveDispatchSource } from '../src/lib/dispatch-effective-source.mjs';
import { legacyInvoiceRecheck, reviewedBlankChallan } from '../src/lib/dispatch-recheck-evidence.mjs';
import { dispatchSourcePostingBlock } from '../src/lib/dispatch-review-summary.mjs';
const { recheckDispatchAmendment } = await import('../src/lib/dispatch-amendment-service.js');
const { appendDispatchAudit } = await import('../src/lib/dispatch-audit.js');
const api = await import('../src/lib/dispatch-erp-client.js');

const apply = process.argv.includes('--apply');
const printedJobOnly = process.argv.includes('--printed-job-only');
const invoice = '2708/2026-27', operationId = `adinath-2708-${printedJobOnly ? 'printed-job' : 'existing-job'}-correction-20261209`;
const actor = { type: 'user-authorized-repair', userId: 'codex:explicit-user-request' };
const note = 'User explicitly requested resolution of ADINATH invoice 2708. Fresh FMS confirms JC 1012 / S.No 2117. Preserve existing quantities, values and approved adhoc exceptions.';
const expected = new Map([[4127, [2127, 2037]], [4161, [2117, 2014]], [4162, [2126, 2052]],
  [4163, [2122, 1979]], [4164, [2128, 3092]], [4165, [2116, 2012]]]);
const patch = printedJobOnly ? { jobCardNo: 1012 } : { jobCardNo: 1012, jobCardId: 1096 };
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 10000, socketTimeoutMS: 15000 });
const assert = (condition, message) => { if (!condition) throw Error(message); };
let report = { invoice, apply, operationId, printedJobOnly, noNewDispatch: true, checkedAt: new Date().toISOString() };
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB), operations = db.collection('dispatch_manual_link_repairs');
  const rawRows = await db.collection('dispatch_lines').find({ voucherNumber: invoice, sourcePresent: true }).toArray();
  const rows = rawRows.map(expandDispatchSources);
  const companies = [...new Set(rows.map(row => row.companyKey))], vouchers = [...new Set(rows.map(row => row.voucherGuid))];
  assert(rows.length === 6 && companies.length === 1 && vouchers.length === 1, 'Invoice source scope changed.');
  const [transactions, entries] = await Promise.all([
    api.listDispatchTransactions({ invoiceNo: invoice }), api.findFmsEntries({ jobNo: '1012', voucherDate: '2026-12-02' }),
  ]);
  assert(transactions.length === 6 && new Set(rows.map(row => row.erpTransactionId)).size === 6, 'Existing transaction identities are ambiguous.');
  const before = transactions.find(tx => tx.id === 4161);
  assert(before && [1012, 2117].includes(Number(before.jobCardNo)), 'ACTION WORDS ERP JOB changed unexpectedly.');
  const plans = rows.map(row => {
    const scope = expected.get(row.erpTransactionId);
    assert(scope && row.voucherDate === '2026-12-02' && Number(row.serialReference) === scope[0], 'Source date or item identity changed.');
    assert(Number(row.quantity) === scope[1] && row.manualSubmission?.status === 'POSTED', 'Original approved quantity/posting evidence changed.');
    const source = effectiveDispatchSource({ ...row, overrides: { ...row.overrides, values: { ...row.overrides?.values, jobCardNo: '1012' } } });
    const tx = transactions.find(tx => tx.id === row.erpTransactionId);
    assert(tx && Number(tx.dispatchQty) === scope[1] && Number(tx.effectiveQty) === scope[1]
      && Number(tx.rate) === Number(source.rate) && Number(tx.jobValue) === Number(source.amount), 'Existing quantity or billing differs.');
    const conflicts = row.tallySheetEvidence?.conflicts || [];
    assert(conflicts.every(conflict => reviewedBlankChallan(row, conflict)), 'An unreviewed source conflict remains.');
    const sourceBlock = dispatchSourcePostingBlock(source);
    assert(!sourceBlock, `Source ${row.erpTransactionId}: ${sourceBlock}`);
    const verifiedTx = row.erpTransactionId === 4161 ? { ...tx, ...patch } : tx;
    assert(legacyInvoiceRecheck(source, [verifiedTx], entries), 'Fresh FMS does not identify the exact existing product.');
    const target = entries.find(entry => Number(entry.serialNumber) === scope[0]);
    assert(Number(source.quantity) <= Number(target.qty) || row.overrides?.confirmQuantityException === true,
      'The existing quantity exception was not explicitly approved.');
    return { id: String(row._id), transactionId: tx.id, serial: scope[0], quantity: scope[1], value: Number(tx.jobValue),
      item: tx.itemName, currentState: row.processingState, version: row.version, sourceFingerprint: row.sourceFingerprint,
      blankChallanConflicts: conflicts.length };
  });
  report = { ...report, plans, patch: { transactionId: 4161, beforeJob: before.jobCardNo, ...patch },
    physicalQuantity: transactions.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0),
    billingValue: transactions.reduce((sum, tx) => sum + Number(tx.jobValue), 0) };
  if (apply) {
    assert(api.dispatchWritesEnabled(), 'ERP writes are disabled.');
    const leaseId = randomUUID();
    const filter = { companyKey: companies[0], voucherGuid: vouchers[0] };
    const locked = await db.collection('dispatch_documents').findOneAndUpdate({ ...filter, documentState: 'RECEIVED', isCancelled: { $ne: true },
      $or: [{ writeLock: { $exists: false } }, { 'writeLock.expiresAt': { $lt: new Date() } }] },
    { $set: { writeLock: { attemptId: leaseId, expiresAt: new Date(Date.now() + 300000) } } }, { returnDocument: 'after' });
    assert(locked, 'The invoice is cancelled or another process holds its lease.');
    try {
      for (const row of rows) {
        const current = await db.collection('dispatch_lines').findOne({ _id: row._id, version: row.version, sourceFingerprint: row.sourceFingerprint });
        assert(current, 'Source changed since the reviewed plan.');
      }
      let operation = await operations.findOne({ _id: operationId });
      if (!operation) {
        const fresh = await api.getDispatchTransactionById(4161);
        // The list supplies a redundant jobName alias; by-id supplies itemName.
        assert(fresh && Object.keys(before).filter(field => field !== 'jobName')
          .every(field => String(fresh[field] ?? '') === String(before[field] ?? '')), 'ERP changed since planning.');
        operation = { _id: operationId, actor, authorizedRequest: 'then resolve it na', note, baseline: before, patch,
          sourceSnapshots: rawRows, transactionSnapshots: transactions, status: 'INTENT', at: new Date() };
        await operations.insertOne(operation);
        if (Number(before.jobCardNo) !== 1012 || (!printedJobOnly && Number(before.jobCardId) !== 1096)) {
          // Single primary-key identity PATCH. No quantity, billing, order or
          // adhoc flag changes. Persisted intent prevents uncertain replay.
          try { await api.patchDispatchTransaction(4161, patch, { idempotencyKey: operationId }); }
          catch (error) { await operations.updateOne({ _id: operationId }, { $set: {
            status: error.status >= 400 && error.status < 500 && !error.unknownOutcome ? 'REJECTED' : 'VERIFICATION_REQUIRED',
            responseStatus: error.status || null, error: String(error.message).slice(0, 1000) } }); }
        }
      }
      const after = await api.getDispatchTransactionById(4161);
      const baseline = operation.baseline;
      const protectedFields = ['id', 'challanNo', 'invoiceNo', 'dnNo', 'linkedDnNos', 'dispatchDate', 'dispatchQty', 'effectiveQty',
        'rate', 'jobValue', 'partyName', 'itemName', 'dispatchType', 'isAdhoc', 'isBillable', 'dispatchOrderId'];
      if (printedJobOnly) protectedFields.push('jobCardId');
      assert(Number(after?.jobCardNo) === 1012 && (printedJobOnly || Number(after?.jobCardId) === 1096)
        && protectedFields.every(field => String(after[field] ?? '') === String(baseline[field] ?? '')),
      'ERP correction outcome remains unverified. No update will be resent.');
      await operations.updateOne({ _id: operationId }, { $set: { status: 'ERP_VERIFIED', after, verifiedAt: new Date() } });
      const action = rows.find(row => row.erpTransactionId === 4161);
      if (String(action.overrides?.values?.jobCardNo) !== '1012') {
        const override = { ...action.overrides, values: { ...action.overrides?.values, jobCardNo: '1012', serialReference: '2117' }, note, by: actor, at: new Date() };
        const saved = await db.collection('dispatch_lines').findOneAndUpdate({ _id: action._id, version: action.version,
          sourceFingerprint: action.sourceFingerprint }, { $set: { overrides: override, existingDispatch: after, erpTransactions: [after], updatedAt: new Date() },
          $push: { overrideHistory: { previous: action.overrides, current: override, operationId } }, $inc: { version: 1 } }, { returnDocument: 'after' });
        assert(saved, 'Source changed before saving the verified JOB correction.');
        await appendDispatchAudit(db, saved, { actor, outcome: saved.processingState, transactionId: 4161,
          message: note, apiResponse: { before: baseline, after }, resolved: false });
      }
    } finally {
      await db.collection('dispatch_documents').updateOne({ ...filter, 'writeLock.attemptId': leaseId }, { $unset: { writeLock: '' } });
    }
    const results = [];
    for (const planned of plans) {
      const row = await db.collection('dispatch_lines').findOne({ erpTransactionId: planned.transactionId, ...filter });
      let saved = row;
      if (!['POSTED', 'ALREADY_RECORDED'].includes(row.processingState))
        saved = await recheckDispatchAmendment(db, String(row._id), { version: row.version }, actor);
      results.push({ id: String(saved._id), transactionId: saved.erpTransactionId, state: saved.processingState,
        job: effectiveDispatchSource(saved).jobReference, serial: effectiveDispatchSource(saved).serialReference });
    }
    const finalLedger = await api.listDispatchTransactions({ invoiceNo: invoice });
    assert(finalLedger.length === 6 && finalLedger.reduce((sum, tx) => sum + Number(tx.effectiveQty), 0) === report.physicalQuantity
      && finalLedger.reduce((sum, tx) => sum + Number(tx.jobValue), 0) === report.billingValue, 'Final ledger totals changed unexpectedly.');
    assert(results.every(row => ['POSTED', 'ALREADY_RECORDED'].includes(row.state)), 'Not all source entries are verified.');
    await operations.updateOne({ _id: operationId }, { $set: { status: 'VERIFIED', results, completedAt: new Date() } });
    report = { ...report, verified: true, results, erpTransactionCount: finalLedger.length };
  }
  await mkdir('reports', { recursive: true });
  await writeFile(`reports/adinath-2708-${apply ? 'resolved' : 'plan'}-2026-12-09.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} catch (error) {
  console.log(JSON.stringify({ invoice, apply, error: String(error.message).slice(0, 1200) }));
  process.exitCode = 1;
} finally { await client.close(); }
