// User-requested equivalent of the dashboard's delivery-first client recheck.
// Preserve historical/report-only flags and never impersonate a logged-in user.
import './lib/server-runtime.mjs';
import { MongoClient, ObjectId } from 'mongodb';
import { mkdir, writeFile } from 'node:fs/promises';
import { recheckClientRules } from '../src/lib/dispatch-rule-recheck.mjs';
import { dispatchPendingStates } from '../src/lib/dispatch-entry-list.mjs';
import { listStandingInstructions } from '../src/lib/dispatch-standing-instructions.mjs';
const { evaluateDispatchLine } = await import('../src/lib/dispatch-processing.js');
const { prepareReviewedInvoiceBilling } = await import('../src/lib/dispatch-invoice-billing.js');
const { dispatchWritesEnabled } = await import('../src/lib/dispatch-erp-client.js');

const client = new MongoClient(process.env.MONGODB_URI, {
  maxPoolSize: 4, serverSelectionTimeoutMS: 10000, socketTimeoutMS: 45000,
});
const id = '6b24e2441bf5886dbe9f9614';
const directory = 'output/cbs-client-rule-recheck';
const path = `${directory}/${Date.now()}.json`;
const report = { startedAt: new Date(), execution: 'same backend service as Check against new rule; no browser session',
  selectedId: id, batches: [], done: false, erpWrites: 0 };
const persist = () => writeFile(path, JSON.stringify(report, null, 2), { mode: 0o600 });
try {
  await mkdir(directory, { recursive: true });
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  const selected = await db.collection('dispatch_lines').findOne({ _id: new ObjectId(id) });
  const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (db.databaseName !== 'parasoffset' || !companyKey || selected?.companyKey !== companyKey
    || selected.partyName !== 'CBS PUBLISHERS & DISTRIBUTORS PVT. LTD., DELHI') throw Error('Unexpected client scope');
  const scope = { companyKey, partyName: selected.partyName,
    processingState: { $in: dispatchPendingStates }, quantityRole: { $nin: ['charge_only', 'accounting_only'] } };
  report.partyName = selected.partyName;
  report.instructions = await listStandingInstructions(db, { companyKey });
  report.before = await db.collection('dispatch_lines').find(scope, { projection: {
    voucherNumber: 1, voucherTypeName: 1, processingState: 1, flags: 1, reportOnly: 1, syncMode: 1,
  } }).toArray();
  // This CLI has no interactive ERP identity. Stop if a live item would need
  // that session; do not substitute a synthetic user to authorize a write.
  if (report.before.some(row => !row.reportOnly && row.syncMode === 'LIVE'))
    throw Error('Live posting requires the authenticated dashboard button; this historical recheck has no browser session.');
  const actor = { type: 'system', source: 'explicit-user-requested-cbs-client-rule-recheck',
    note: 'User requested checking old pending items against the separate-challan rule.' };
  let cursor = { phase: 'deliveries' };
  await persist();
  for (let batchNumber = 0; batchNumber < 500; batchNumber++) {
    const batch = await recheckClientRules(db, { id, ...cursor }, actor, {
      prepare: prepareReviewedInvoiceBilling, evaluate: evaluateDispatchLine,
      writesEnabled: dispatchWritesEnabled(),
      post: async () => { throw Error('An item became live during historical recheck. Use the authenticated dashboard to post.'); },
    });
    report.batches.push(batch);
    await persist();
    console.log(JSON.stringify({ batch: batchNumber + 1, phase: cursor.phase, done: batch.done,
      results: batch.results.map(row => ({ id: row.id, state: row.state, skipped: row.skipped })) }));
    if (batch.done) { report.done = true; break; }
    cursor = { after: batch.after, through: batch.through, phase: batch.phase };
  }
  if (!report.done) throw Error('Client recheck exceeded batch bound; saved cursor is available in report.');
  const results = report.batches.flatMap(batch => batch.results);
  const ids = report.before.map(row => row._id);
  report.after = await db.collection('dispatch_lines').find({ _id: { $in: ids } }, { projection: {
    voucherNumber: 1, voucherTypeName: 1, processingState: 1, flags: 1, reportOnly: 1, syncMode: 1, erpTransactionId: 1,
  } }).toArray();
  report.summary = { pendingAtStart: report.before.length, checked: results.length,
    states: Object.fromEntries([...new Set(results.map(row => row.state))].map(state => [state, results.filter(row => row.state === state).length])),
    skipped: results.filter(row => row.skipped).length, errors: results.filter(row => row.state === 'ERROR').length,
    duplicateHoldNoLongerListed: report.before.filter(before => before.flags?.some(flag =>
      ['sno_reuse_different_dn', 'item_written_under_different_dn'].includes(flag.code))
      && report.after.some(after => String(after._id) === String(before._id) && after.processingState !== 'ERROR'
        && !after.flags?.some(flag => ['sno_reuse_different_dn', 'item_written_under_different_dn'].includes(flag.code))))
      .map(row => row.voucherNumber),
  };
  console.log(JSON.stringify({ report: path, ...report.summary }));
} catch (error) {
  report.error = { name: error.name, code: error.code, message: error.message };
  console.error(JSON.stringify(report.error)); process.exitCode = 1;
} finally {
  report.finishedAt = new Date();
  await persist();
  await client.close();
}
