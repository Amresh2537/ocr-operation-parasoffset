// One explicitly user-authorized live test using an existing, unposted DN.
import './lib/server-runtime.mjs';
import { MongoClient, ObjectId } from 'mongodb';
import { mkdir, writeFile } from 'node:fs/promises';
const api = await import('../src/lib/dispatch-erp-client.js');
const { resolveManualDispatchTarget, manualDispatchPayloads } = await import('../src/lib/dispatch-manual-submit.mjs');
const { dispatchSourceReferences } = await import('../bridge/dispatch-references.mjs');
const apply = process.argv.includes('--apply');
const id = new ObjectId('6b138e5dce71818caf7a1348');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect(); const db = client.db(process.env.MONGODB_DB);
  if (db.databaseName !== 'parasoffset') throw Error('Unexpected database');
  const row = await db.collection('dispatch_lines').findOne({ _id: id });
  if (!row || row.voucherNumber !== 'POPL/1506/26-27' || Number(row.quantity) !== 16 || row.partyName !== 'ALL INDIA S S JAIN CONFERENCE') throw Error('Test source differs');
  if (row.attemptId || row.erpTransactionId || ['POSTED','ALREADY_RECORDED','POSTING','VERIFICATION_REQUIRED'].includes(row.processingState)) {
    console.log(JSON.stringify({ alreadyAttempted: true, state: row.processingState, erpTransactionId: row.erpTransactionId, attemptId: row.attemptId }));
    if (apply) throw Error('The test has already been attempted; verify it instead of resending');
  } else {
    const corrections = { values: { jobCardNo: '1709', serialReference: '3228' }, note: 'User explicitly requested one live Dispatch save test. Correct S.No resolved from unique live JOB 1709 and exact December first-issue product; original printed S.No retained in source.' };
    const reviewed = { ...row, overrides: { ...row.overrides, values: { ...row.overrides?.values, ...corrections.values } } };
    const source = dispatchSourceReferences(reviewed);
    const [entries, orders, transactions] = await Promise.all([
      api.findFmsEntries({ jobNo: '1709', serialNumber: '3228', voucherDate: source.voucherDate }),
      api.listDispatchOrders({ jobCardNo: '1709' }), api.listDispatchTransactions({ jobCardNo: '1709' }),
    ]);
    if (transactions.some(tx => tx.dnNo === row.voucherNumber || tx.challanNo === source.challanNo)) throw Error('This document/challan is already in ERP; no test write permitted');
    const target = resolveManualDispatchTarget(source, entries, orders);
    const balance = await api.readDispatchItemBalance(target);
    if (Number(balance.pendingQty) < 16) throw Error('Insufficient verified item capacity for the test');
    const payloads = manualDispatchPayloads(source, reviewed, { attemptId: 'preview-only', createdBy: 'User-authorized test via Codex', at: new Date() }, target);
    const report = { checkedAt: new Date().toISOString(), apply, voucher: row.voucherNumber, job: target.jobNo,
      serial: target.serialNumber, product: target.itemName, quantity: 16, beforeBalance: balance, payloads };
    await mkdir('output/dispatch-screen-20261205', { recursive: true });
    await writeFile('output/dispatch-screen-20261205/live-save-test-preview.json', JSON.stringify({ ...report, sourceBefore: row }, null, 2));
    console.log(JSON.stringify(report));
    if (apply) {
      const { submitManualDispatchLine } = await import('../src/lib/dispatch-processing.js');
      const actor = { type: 'user', userId: 'codex-explicit-user-request', displayName: 'User-authorized Dispatch test via Codex' };
      const result = await submitManualDispatchLine(db, String(id), { version: row.version, corrections }, actor);
      const afterBalance = await api.readDispatchItemBalance(target);
      const outcome = { voucher: row.voucherNumber, state: result.processingState, manualStatus: result.manualSubmission?.status,
        transactionId: result.erpTransactionId, attemptId: result.attemptId, error: result.lastTechnicalError,
        response: result.erpResponse, transactions: result.erpTransactions, beforeBalance: balance, afterBalance };
      await writeFile('output/dispatch-screen-20261205/live-save-test-result.json', JSON.stringify(outcome, null, 2));
      console.log(JSON.stringify(outcome));
      if (result.processingState !== 'POSTED') process.exitCode = 1;
    }
  }
} finally { await client.close(); }
