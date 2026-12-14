// Read-only live health audit. Never evaluates or posts a voucher, creates
// indexes, alters queues, or repairs history. Reports uncertainty explicitly.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { mkdir, writeFile } from 'node:fs/promises';
import { dispatchWorkerHealth } from '../src/lib/dispatch-worker-health.mjs';
const api = await import('../src/lib/dispatch-erp-client.js');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 10000, socketTimeoutMS: 25000 });
const report = { checkedAt: new Date().toISOString(), readOnly: true, erpWrites: 0, databaseMutations: 0 };
const directory = 'output/dispatch-health-20261214';
await mkdir(directory, { recursive: true });
const save = () => writeFile(`${directory}/live-audit.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  const company = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (db.databaseName !== 'parasoffset' || !company) throw Error('Unexpected company/database');
  const fields = ['voucherGuid', 'voucherNumber', 'voucherTypeName', 'voucherDate', 'jobReference', 'serialReference',
    'quantity', 'processingState', 'attemptId', 'erpTransactionId', 'writePayloads', 'flags', 'lastTechnicalError',
    'evaluatedAt', 'verifiedAt', 'postingProvenance', 'updatedAt'];
  const [policy, worker, runs, rows] = await Promise.all([
    db.collection('dispatch_settings').findOne({ _id: 'received-automation' }),
    db.collection('dispatch_settings').findOne({ _id: 'automatic-worker' }),
    db.collection('dispatch_push_runs').find({ 'actor.companyKey': company }, { maxTimeMS: 15000,
      projection: { status: 1, cursor: 1, totals: 1, lastResult: 1, startedAt: 1, updatedAt: 1, 'actor.type': 1 } })
      .sort({ updatedAt: -1 }).limit(8).toArray(),
    db.collection('dispatch_lines').find({ companyKey: company, sourcePresent: true, voucherDate: { $gte: '2026-04-01' } },
      { maxTimeMS: 15000, projection: Object.fromEntries(fields.map(key => [key, 1])) }).toArray(),
  ]);
  report.settings = { localDispatchEnabled: process.env.DISPATCH_ENABLED === 'true', localWritesEnabled: api.dispatchWritesEnabled(),
    policy: policy && Object.fromEntries(['enabled', 'automaticInvoiceBilling', 'automaticFrom', 'sourceReviewAuthorized'].map(key => [key, policy[key]])) };
  report.worker = worker && { ...Object.fromEntries(['status', 'heartbeatAt', 'lastCompletedAt', 'lastError'].map(key => [key, worker[key]])),
    active: dispatchWorkerHealth(worker, company).active };
  report.runs = runs;
  const states = {}, flags = {}, recentFlags = {};
  const cutoff = Date.now() - 24 * 60 * 60000;
  for (const row of rows) {
    states[row.processingState] = (states[row.processingState] || 0) + 1;
    if (['UNPROCESSED', 'ERROR', 'REVIEW_REQUIRED', 'READY_TO_POST'].includes(row.processingState)) {
      for (const flag of (row.flags || []).filter(flag => ['block', 'technical'].includes(flag.severity))) {
        flags[flag.code] = (flags[flag.code] || 0) + 1;
        if (new Date(row.evaluatedAt).getTime() >= cutoff) recentFlags[flag.reason] = (recentFlags[flag.reason] || 0) + 1;
      }
    }
  }
  report.states = states; report.pendingFlags = flags; report.last24hPendingReasons = recentFlags;
  report.recentPosts = rows.filter(row => ['POSTED', 'ALREADY_RECORDED'].includes(row.processingState)
    && new Date(row.verifiedAt).getTime() >= cutoff).sort((a, b) => new Date(b.verifiedAt) - new Date(a.verifiedAt)).slice(0, 15)
    .map(row => ({ voucher: row.voucherNumber, state: row.processingState, verifiedAt: row.verifiedAt,
      transactionId: row.erpTransactionId, actor: row.postingProvenance?.actorType }));
  report.uncertainWrites = rows.filter(row => ['VERIFICATION_REQUIRED', 'POSTING'].includes(row.processingState))
    .map(row => ({ voucher: row.voucherNumber, state: row.processingState, attemptId: row.attemptId, updatedAt: row.updatedAt, error: row.lastTechnicalError }));
  await save();
  console.log(JSON.stringify({ stage: 'database', worker: report.worker, states, recentPosts: report.recentPosts.length, uncertainWrites: report.uncertainWrites.length }));
  let ledger;
  report.scanRetries = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    try { ledger = await api.listDispatchTransactions(); break; }
    catch (error) {
      if (error.code !== 'ERP_LIST_INCOMPLETE' || attempt === 2) throw error;
      // Start a new complete GET scan; never reuse a partial list. Concurrent
      // posting can legitimately change the total during pagination.
      report.scanRetries.push({ at: new Date().toISOString(), code: error.code, message: error.message });
      console.log(JSON.stringify({ stage: 'scan-retry', attempt: attempt + 1, code: error.code }));
    }
  }
  const ownedIds = new Set(rows.filter(row => row.attemptId).map(row => Number(row.erpTransactionId)).filter(Boolean));
  const owned = ledger.filter(tx => ownedIds.has(Number(tx.id)));
  report.erp = { ledgerRows: ledger.length, applicationOwnedRows: owned.length,
    missingOwnedIds: [...ownedIds].filter(id => !ledger.some(tx => Number(tx.id) === id)),
    physicalQuantityProblems: owned.filter(tx => ['Delivery Note', 'Invoice'].includes(tx.dispatchType)
      && (!(Number(tx.dispatchQty) > 0) || tx.effectiveQty == null || Number(tx.effectiveQty) !== Number(tx.dispatchQty))),
    invoiceDoubleCountProblems: owned.filter(tx => tx.dispatchType === 'Only for Invoice' && Number(tx.effectiveQty) !== 0) };
  const byId = new Map(ledger.map(tx => [Number(tx.id), tx]));
  report.bindingProblems = [];
  for (const row of rows.filter(row => ['POSTED', 'ALREADY_RECORDED'].includes(row.processingState) && row.attemptId)) {
    for (const payload of row.writePayloads || []) {
      if (payload.dispatchType !== 'Only for Invoice' || !payload.linkedDnIds?.length) continue;
      const linked = payload.linkedDnIds.map(id => byId.get(Number(id)));
      if (linked.some(tx => !tx || String(tx.invoiceNo) !== String(payload.invoiceNo))
        || Math.abs(linked.reduce((sum, tx) => sum + Number(tx?.effectiveQty || 0), 0) - Number(payload.dispatchQty)) > 0.000001)
        report.bindingProblems.push({ voucher: row.voucherNumber, linkedDnIds: payload.linkedDnIds, invoiceQuantity: payload.dispatchQty, deliveries: linked });
    }
  }
  const groups = new Map();
  for (const tx of owned.filter(tx => ['Invoice', 'Delivery Note'].includes(tx.dispatchType))) {
    const number = tx.dispatchType === 'Delivery Note' ? tx.dnNo : tx.invoiceNo;
    if (!number) continue;
    const key = JSON.stringify([tx.dispatchType, number, tx.jobCardId || tx.jobCardNo, tx.itemName, tx.dispatchQty, tx.dispatchDate]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(tx.id);
  }
  // Candidates only: distinct source lines (e.g. different ISBNs or repeated
  // charge lines) may share all fields retained by a legacy ERP export. Never
  // label these confirmed duplicates or delete them without source review.
  report.possibleDuplicateGroups = [...groups.values()].filter(ids => ids.length > 1);
  const finalWorker = await db.collection('dispatch_settings').findOne({ _id: 'automatic-worker' });
  report.workerAfter = finalWorker && { heartbeatAt: finalWorker.heartbeatAt, lastCompletedAt: finalWorker.lastCompletedAt,
    status: finalWorker.status, active: dispatchWorkerHealth(finalWorker, company).active,
    heartbeatAdvanced: new Date(finalWorker.heartbeatAt).getTime() > new Date(worker?.heartbeatAt).getTime() };
  console.log(JSON.stringify({ stage: 'erp-audit', checked: owned.length, physicalQuantityProblems: report.erp.physicalQuantityProblems.length,
    invoiceDoubleCountProblems: report.erp.invoiceDoubleCountProblems.length, bindingProblems: report.bindingProblems.length,
    possibleDuplicateGroups: report.possibleDuplicateGroups.length, workerAfter: report.workerAfter }));
} catch (error) {
  report.error = { name: error.name, code: error.code, message: error.message };
  console.error(JSON.stringify({ stage: 'audit-error', ...report.error }));
  process.exitCode = 1;
} finally { report.finishedAt = new Date().toISOString(); await save(); await client.close(); }
