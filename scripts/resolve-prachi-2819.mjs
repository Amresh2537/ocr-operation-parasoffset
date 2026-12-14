// Bounded live resolution of the user-requested Prachi delivery/invoice pair.
// Default: read-only inspection. --apply uses the normal automatic queue.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { mkdir, writeFile } from 'node:fs/promises';
const api = await import('../src/lib/dispatch-erp-client.js');
const { startReceivedPush, stepReceivedPush } = await import('../src/lib/dispatch-received-push.js');
const apply = process.argv.includes('--apply');
const names = ['POPL/1534/26-27', 'POPL/1536/26-27', '2819/2026-27'];
const title = 'UKG LITERACY SKILLS (MRP. 300)';
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 10000 });
const report = { startedAt: new Date().toISOString(), apply, documents: names, scope: 'User-requested DN 1536 followed by invoice 2819; DN 1534 retained.' };
const completed = row => ['POSTED', 'ALREADY_RECORDED'].includes(row.processingState);
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  if (db.databaseName !== 'parasoffset') throw Error('Unexpected database');
  const company = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const readRows = () => db.collection('dispatch_lines').find({ companyKey: company, sourcePresent: true,
    voucherNumber: { $in: names }, jobReference: '1483', serialReference: '2845' }, { maxTimeMS: 15000 }).toArray();
  const rows = await readRows();
  const select = name => rows.filter(row => row.voucherNumber === name);
  if (names.some(name => select(name).length !== 1)) throw Error('Expected one JC 1483 / S.No 2845 item on each document');
  const [dn1, dn2, invoice] = names.map(name => select(name)[0]);
  if (Number(dn1.quantity) !== 5200 || Number(dn2.quantity) !== 5200 || Number(invoice.quantity) !== 10400
    || dn1.challanNo !== '2328' || dn2.challanNo !== '2329' || Number(invoice.amount) !== 177688
    || invoice.voucherDate !== '2026-12-11'
    || !names.slice(0, 2).every(name => String(invoice.linkedDnNos).split(/[\s,]+/).includes(name)))
    throw Error('Source changed from the requested Prachi transaction');
  const [entries, policy] = await Promise.all([
    api.findFmsEntries({ jobNo: '1483', serialNumber: '2845', voucherDate: invoice.voucherDate }),
    db.collection('dispatch_settings').findOne({ _id: 'received-automation' }),
  ]);
  const targets = entries.filter(entry => Number(entry.jobNo) === 1483 && Number(entry.serialNumber) === 2845);
  if (targets.length !== 1 || targets[0].itemName !== title || Number(targets[0].qty) !== 10400) throw Error('ERP FMS allocation changed');
  const target = targets[0];
  const ledger = async () => (await api.listDispatchTransactions({ jobCardNo: '1483' }))
    .filter(tx => Number(tx.jobCardNo) === 1483 && tx.itemName === title);
  const summarize = items => items.map(row => ({ id: String(row._id), voucher: row.voucherNumber,
    state: row.processingState, version: row.version, transactionId: row.erpTransactionId, attemptId: row.attemptId,
    flags: row.flags, error: row.lastTechnicalError, payloads: row.writePayloads || row.proposedPayloads }));
  report.before = { rows: summarize(rows), balance: await api.readDispatchItemBalance(target), transactions: await ledger() };
  console.log(JSON.stringify({ stage: 'before', apply, rows: report.before.rows.map(({ payloads, ...row }) => row), balance: report.before.balance }));
  if (apply) {
    if (!policy?.enabled || policy.companyKey !== company || !api.dispatchWritesEnabled()) throw Error('Automatic posting authorization is disabled');
    if (!completed(dn1)) throw Error('DN 1534 needs verification first; this script never posts it');
    const pending = [dn2, invoice].filter(row => !completed(row));
    if (pending.some(row => row.attemptId || ['POSTING', 'VERIFICATION_REQUIRED', 'SOURCE_CHANGED_AFTER_POST'].includes(row.processingState)))
      throw Error('Previous/uncertain attempt exists. Verify the existing attempt instead of resending');
    if (pending.length) {
      const key = 'user-requested-prachi-1536-2819:2026-12-14';
      const actor = { type: 'automatic-received', userId: policy.enabledBy, companyKey: policy.companyKey, generation: policy.generation };
      const previous = await db.collection('dispatch_push_runs').findOne({ _id: key });
      if (previous?.status === 'RUNNING' && (previous.lastResult?.held || previous.lastResult?.errors)) {
        // Retire only this script's unclaimed, held queue. Never reset a BUSY
        // queue or a persisted ERP attempt; those require verification.
        const stopped = await db.collection('dispatch_push_runs').updateOne({ _id: key, runId: previous.runId,
          status: 'RUNNING', cursor: previous.cursor, updatedAt: previous.updatedAt },
        { $set: { status: 'STOPPED', updatedAt: new Date(), stoppedReason: 'Bounded Prachi queue held before write; restarting after correction.' } });
        if (!stopped.modifiedCount) throw Error('The previous queue changed; do not replace it');
      }
      let run = await startReceivedPush(db, actor, { key, scope: { companyKey: company, voucherGuid: { $in: pending.map(row => row.voucherGuid) } } });
      if (!run || run.totalVouchers !== pending.length || run.processedVouchers !== 0 || run.status !== 'RUNNING')
        throw Error('The bounded queue is not ready; inspect its existing result before retrying');
      report.steps = [];
      for (let i = 0; i < pending.length; i++) {
        run = await stepReceivedPush(db, run.runId, key);
        report.steps.push(run);
        console.log(JSON.stringify({ stage: 'queue-step', run }));
        if (run.lastResult?.held || run.lastResult?.errors) {
          if (run.status === 'RUNNING') await db.collection('dispatch_push_runs').updateOne({ _id: key, runId: run.runId,
            status: 'RUNNING', cursor: run.processedVouchers },
          { $set: { status: 'STOPPED', updatedAt: new Date(), stoppedReason: 'Bounded Prachi queue held; no later invoice step sent.' } });
          break;
        }
      }
    }
  }
  const afterRows = await readRows();
  report.after = { rows: summarize(afterRows), balance: await api.readDispatchItemBalance(target), transactions: await ledger() };
  const deliveries = report.after.transactions.filter(tx => names.slice(0, 2).includes(tx.dnNo)
    && ['Delivery Note', 'Invoice'].includes(tx.dispatchType) && Number(tx.effectiveQty) > 0);
  const bills = report.after.transactions.filter(tx => tx.invoiceNo === names[2] && tx.dispatchType === 'Only for Invoice');
  report.verified = afterRows.every(completed) && deliveries.length === 2
    && deliveries.every(tx => Number(tx.dispatchQty) === 5200 && Number(tx.effectiveQty) === 5200 && tx.invoiceNo === names[2])
    && new Set(deliveries.map(tx => tx.dnNo)).size === 2
    && bills.length === 1 && Number(bills[0].effectiveQty) === 0 && Number(bills[0].jobValue) === 177688
    && Number(report.after.balance.dispatchedQty) === 10400 && Number(report.after.balance.pendingQty) === 0;
  console.log(JSON.stringify({ stage: 'after', verified: report.verified, ...report.after }));
  if (apply && !report.verified) process.exitCode = 1;
} catch (error) {
  report.error = { name: error.name, code: error.code, message: error.message };
  console.error(JSON.stringify({ stage: 'error', ...report.error }));
  process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  await mkdir('output/prachi-2819-resolution', { recursive: true });
  await writeFile(`output/prachi-2819-resolution/${apply ? 'apply' : 'inspect'}-${Date.now()}.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
  await client.close();
}
