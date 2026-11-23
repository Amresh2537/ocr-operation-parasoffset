// Fresh, read-only ERP scan; optionally reorder only the unclaimed portion of
// the existing approved queue. Full evaluation/readback remains in the writer.
import './lib/server-runtime.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { prioritizeReceivedVouchers, queueAdmissionUpdate } from '../src/lib/dispatch-queue-admission.mjs';
import { evaluateDispatchRules } from '../src/lib/dispatch-rules.mjs';
const [{ database }, { listDispatchOrders }] = await Promise.all([
  import('../src/lib/mongodb.js'), import('../src/lib/dispatch-erp-client.js'),
]);
try {
  const db = await database({ ensureIndexes: false });
  const company = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (process.env.MONGODB_DB !== 'parasoffset' || !company) throw Error('Unexpected database/company');
  const approval = await db.collection('dispatch_settings').findOne({ _id: 'approved-period-posting', enabled: true, companyKey: company });
  if (!approval?.actor?.authorization || !approval.queueKey?.startsWith('user-approved-')) throw Error('Existing approved scope required');
  const run = await db.collection('dispatch_push_runs').findOne({ _id: approval.queueKey });
  if (!run || !['RUNNING', 'BUSY'].includes(run.status)) throw Error('No running approved queue');
  const pending = new Set(run.queue.slice(run.cursor + (run.status === 'BUSY' ? 1 : 0)).map(item => item.voucherGuid));
  const rows = await db.collection('dispatch_lines').find({ companyKey: company, sourcePresent: true,
    voucherDate: { $gte: approval.from, $lte: approval.to }, reviewHold: { $exists: false },
    processingState: { $in: ['READY_TO_POST', 'REVIEW_REQUIRED', 'UNPROCESSED', 'ERROR'] }, attemptId: { $in: [null] },
  }, { projection: Object.fromEntries(['companyKey','voucherGuid','voucherNumber','voucherTypeName','voucherDate','partyName','itemName','description','quantity','unit','jobReference','serialReference','challanNo','linkedDnNos','poNumber','overrides','processingState','quantityRole'].map(field => [field, 1])), maxTimeMS: 15000 }).toArray();
  const orders = await listDispatchOrders();
  const byJob = new Map();
  for (const order of orders) { const job = Number(order.jobCardNo); if (!byJob.has(job)) byJob.set(job, []); byJob.get(job).push(order); }
  const candidates = [], outcomes = {};
  for (const row of rows) {
    if (!pending.has(row.voucherGuid) || row.quantityRole === 'charge_only' || row.quantityRole === 'accounting_only') continue;
    const job = Number(String(row.overrides?.values?.jobCardNo || row.jobReference || '').match(/\d+/)?.[0]);
    const result = evaluateDispatchRules({ source: row, orders: job ? byJob.get(job) || [] : orders,
      overrides: row.overrides || {}, strictDocument: true, missingJobInvoiceMode: 'automatic' });
    outcomes[result.outcome] = (outcomes[result.outcome] || 0) + 1;
    if (result.outcome === 'READY_TO_POST' || row.processingState === 'READY_TO_POST') candidates.push({ voucherGuid: row.voucherGuid, voucher: row.voucherNumber, type: row.voucherTypeName, sourceLineId: String(row._id), preliminaryOutcome: result.outcome });
  }
  let reprioritized = false;
  if (process.argv.includes('--prioritize') && candidates.length) {
    const current = await db.collection('dispatch_push_runs').findOne({ _id: run._id, runId: run.runId });
    const queue = prioritizeReceivedVouchers(current, new Set(candidates.map(row => row.voucherGuid)));
    if (queue) {
      const change = queueAdmissionUpdate(current, queue);
      reprioritized = Boolean((await db.collection('dispatch_push_runs').updateOne(change.filter, change.update)).modifiedCount);
    }
  }
  const report = { checkedAt: new Date().toISOString(), scope: { from: approval.from, to: approval.to }, freshErpOrders: orders.length,
    outcomes, candidates, reprioritized, erpWrites: 0, sourceChanges: 0,
    note: 'Preliminary candidate scan only; full matching, duplicate/quantity checks and write verification still required' };
  await mkdir('output/dispatch-local-20261121', { recursive: true });
  await writeFile('output/dispatch-local-20261121/priority-scan.json', JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(report));
} catch (error) {
  console.error(JSON.stringify({ name: error.name, message: String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/g, '[redacted]') }));
  process.exitCode = 1;
} finally {
  for (const key of ['__parasMongoPromise', '__parasInteractiveMongoPromise']) await (await globalThis[key]?.catch(() => null))?.close();
}
