// Uses the application's durable voucher queue, duplicate checks and ERP
// readback. No direct ERP POSTs or relaxed matching rules are implemented here.
import './lib/server-runtime.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { MongoClient, BSON } from 'mongodb';
import { expandDispatchSources } from '../src/lib/dispatch-source-compression.mjs';
import { dispatchSourceIssues, dispatchPostingStatus } from '../src/lib/dispatch-posting-status.mjs';
import { dispatchSourceReferences } from '../bridge/dispatch-references.mjs';
import { normalizeStoredDispatchLine } from '../src/lib/dispatch-source-refresh.mjs';
const { dispatchWritesEnabled, dispatchWriteMode, listDispatchOrders } = await import('../src/lib/dispatch-erp-client.js');

const mode = process.argv[2] || 'inspect';
if (!['inspect', 'approve', 'push', 'report', 'verify'].includes(mode)) throw Error('Use inspect, approve, push, verify or report');
const dir = 'output/october-november-posting-20261118';
await mkdir(dir, { recursive: true });
const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
if (!companyKey || process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected database/company');
const scope = { companyKey, sourcePresent: true, voucherDate: { $gte: '2026-10-01', $lte: '2026-11-18' } };
const actor = { type: 'user-request', userId: 'explicit-oct-nov-posting-2026-11-18', authorization: 'User explicitly requested ERP posting of October and November uploaded dispatch entries.' };
const key = 'user-approved-oct-nov-2026-11-18';
const done = ['POSTED', 'ALREADY_RECORDED'];
const open = ['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR'];
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 5, serverSelectionTimeoutMS: 10000, socketTimeoutMS: 45000 });
const counts = (items, field) => items.reduce((a, row) => { const key = row[field] ?? 'unspecified'; a[key] = (a[key] || 0) + 1; return a; }, {});
function sourceEligibility(row) {
  const source = dispatchSourceReferences(normalizeStoredDispatchLine(expandDispatchSources(row)));
  const view = { ...source, reviewHold: undefined };
  // Line-break encoding is not a disagreement in commercial source facts.
  const normalize = value => String(value ?? '').replace(/_x000D_/gi, '').replace(/\s+/g, ' ').trim();
  const conflicts = (row.tallyRecoEvidence?.conflicts || []).filter(c => normalize(c.existing) !== normalize(c.incoming));
  const issues = dispatchSourceIssues(view);
  if (conflicts.length) issues.push({ code: 'source_export_conflict', reason: `Unresolved source differences: ${[...new Set(conflicts.map(c => c.field))].join(', ')}.` });
  return { source, issues, conflicts, complete: !issues.length && row.quantityRole !== 'accounting_only' };
}
try {
  await client.connect(); const db = client.db('parasoffset');
  let rows = await db.collection('dispatch_lines').find(scope).toArray();
  const policy = await db.collection('dispatch_settings').findOne({ _id: 'received-automation' });
  if (policy?.companyKey !== companyKey) throw Error('Saved company differs');
  const beforePath = `${dir}/before.ejson`;
  if (mode === 'inspect') {
    const documents = await db.collection('dispatch_documents').find({ companyKey, voucherDate: scope.voucherDate }).toArray();
    try { await writeFile(beforePath, BSON.EJSON.stringify({ at: new Date(), rows, documents, policy }, null, 2), { mode: 0o600, flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const pending = rows.filter(r => open.includes(r.processingState) && !r.attemptId && !r.erpTransactionId && r.quantityRole !== 'charge_only');
    const reasons = {}, fields = {};
    for (const row of pending) for (const issue of sourceEligibility(row).issues) { reasons[issue.code] = (reasons[issue.code] || 0) + 1; for (const field of issue.fields || []) fields[field] = (fields[field] || 0) + 1; }
    const orders = await listDispatchOrders({ jobCardNo: '859' });
    const summary = { at: new Date(), period: scope.voucherDate, totalRows: rows.length, months: counts(rows.map(r => ({ month: r.voucherDate.slice(0, 7) })), 'month'),
      states: counts(rows, 'processingState'), roles: counts(rows, 'quantityRole'), writesEnabled: dispatchWritesEnabled(), writeMode: dispatchWriteMode(), erpReachable: true, sampleJobOrders: orders.length,
      pendingPhysicalRows: pending.length, sourceCompletePendingRows: pending.filter(row => sourceEligibility(row).complete).length,
      sourceBlockedPendingRows: pending.filter(row => !sourceEligibility(row).complete).length, sourceReasons: reasons, missingFields: fields,
      manualHolds: rows.filter(r => r.reviewHold?.manualApprovalRequired).length, existingUncertain: rows.filter(r => ['POSTING', 'VERIFICATION_REQUIRED'].includes(r.processingState)).length };
    await writeFile(`${dir}/preflight.json`, JSON.stringify(summary, null, 2)); console.log(JSON.stringify(summary));
  }
  if (mode === 'approve') {
    if (!dispatchWritesEnabled()) throw Error('ERP writes are disabled');
    const approved = [], blocked = [];
    for (const row of rows.filter(r => r.reviewHold && open.includes(r.processingState) && !r.attemptId && !r.erpTransactionId)) {
      const eligibility = sourceEligibility(row);
      if (!eligibility.complete && row.quantityRole !== 'charge_only') { blocked.push({ id: String(row._id), voucher: row.voucherNumber, month: row.voucherDate.slice(0, 7), issues: eligibility.issues }); continue; }
      const now = new Date();
      const result = await db.collection('dispatch_lines').updateOne({ _id: row._id, version: row.version ?? { $exists: false }, processingState: row.processingState,
        'reviewHold.importId': row.reviewHold.importId, attemptId: { $in: [null] }, erpTransactionId: { $in: [null] } }, {
        $unset: { reviewHold: '' }, $inc: { version: 1 },
        $set: { postingApproval: { at: now, actor, mode: 'explicit-user-request', importId: row.reviewHold.importId, period: { from: '2026-10-01', to: '2026-11-18' } }, updatedAt: now },
        $push: { events: { at: now, actor, state: row.processingState, message: 'User explicitly approved October/November ERP posting. Required source checks passed; fresh ERP matching and duplicate checks still required.' } },
      });
      if (result.modifiedCount) approved.push({ id: String(row._id), voucherGuid: row.voucherGuid, voucher: row.voucherNumber });
    }
    for (const voucherGuid of new Set(approved.map(r => r.voucherGuid))) {
      if (!(await db.collection('dispatch_lines').countDocuments({ companyKey, voucherGuid, sourcePresent: true, reviewHold: { $exists: true } })))
        await db.collection('dispatch_documents').updateOne({ companyKey, voucherGuid }, { $unset: { reviewHold: '' }, $set: { updatedAt: new Date(), postingApproval: { at: new Date(), actor } } });
    }
    const summary = { at: new Date(), approved: approved.length, blocked: blocked.length, approvedRows: approved, blockedRows: blocked };
    await writeFile(`${dir}/approval.json`, JSON.stringify(summary, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ at: summary.at, approved: summary.approved, blocked: summary.blocked }));
  }
  if (mode === 'push') {
    if (!dispatchWritesEnabled()) throw Error('ERP writes are disabled');
    const { startReceivedPush, stepReceivedPush } = await import('../src/lib/dispatch-received-push.js');
    const eligible = rows.filter(row => open.includes(row.processingState) && !row.attemptId && !row.erpTransactionId && !row.reviewHold
      && row.quantityRole !== 'charge_only' && sourceEligibility(row).complete);
    const existing = await db.collection('dispatch_push_runs').findOne({ _id: key });
    let run;
    if (existing?.status === 'COMPLETED') { console.log(JSON.stringify({ alreadyCompleted: true, totals: existing.totals })); }
    else {
      run = await startReceivedPush(db, actor, { key, scope: { ...scope, _id: { $in: eligible.map(row => row._id) } } });
      console.log(JSON.stringify({ stage: 'start', run }));
      while (run.status === 'RUNNING') {
        run = await stepReceivedPush(db, run.runId, key);
        await writeFile(`${dir}/progress.json`, JSON.stringify({ at: new Date(), run }, null, 2));
        console.log(JSON.stringify({ stage: 'voucher', ...run }));
      }
      if (run.status !== 'COMPLETED') throw Error(`Queue is ${run.status}; inspect active processing before resuming`);
    }
  }
  if (mode === 'verify') {
    const { verifyDispatchLine } = await import('../src/lib/dispatch-processing.js');
    const unresolved = rows.filter(row => ['POSTING', 'VERIFICATION_REQUIRED'].includes(row.processingState));
    const results = [];
    for (const row of unresolved) {
      try { const next = await verifyDispatchLine(db, row._id, { actor }); results.push({ id: String(row._id), voucher: row.voucherNumber, before: row.processingState, after: next.processingState }); }
      catch (error) { results.push({ id: String(row._id), voucher: row.voucherNumber, error: error.message }); }
    }
    await writeFile(`${dir}/verification.json`, JSON.stringify(results, null, 2)); console.log(JSON.stringify({ verified: results }));
  }
  if (mode === 'report') {
    rows = await db.collection('dispatch_lines').find(scope).toArray();
    const before = BSON.EJSON.parse(await readFile(beforePath, 'utf8'));
    const original = new Map(before.rows.map(row => [String(row._id), row]));
    const run = await db.collection('dispatch_push_runs').findOne({ _id: key });
    const newlyDone = rows.filter(row => done.includes(row.processingState) && !done.includes(original.get(String(row._id))?.processingState));
    const remaining = rows.filter(row => !done.includes(row.processingState) && row.quantityRole !== 'charge_only' && !['SOURCE_CANCELLED', 'SOURCE_OPTIONAL', 'REJECTED'].includes(row.processingState));
    const flags = {}, details = [];
    for (const row of remaining) {
      const eligibility = sourceEligibility(row), status = dispatchPostingStatus(row);
      for (const issue of eligibility.issues) flags[issue.code] = (flags[issue.code] || 0) + 1;
      for (const flag of row.flags || []) if (['block', 'technical'].includes(flag.severity) && !['tally_reco_review', 'tally_reco_conflict'].includes(flag.code)) flags[flag.code] = (flags[flag.code] || 0) + 1;
      details.push({ id: String(row._id), voucher: row.voucherNumber, date: row.voucherDate, item: row.itemName, state: row.processingState, reasons: [...eligibility.issues.map(i => i.reason), ...status.blockers.map(i => i.reason)], manualHold: Boolean(row.reviewHold) });
    }
    const months = {};
    for (const month of ['2026-10', '2026-11']) {
      const monthRows = rows.filter(row => row.voucherDate.startsWith(month));
      months[month] = { totalRows: monthRows.length, states: counts(monthRows, 'processingState'), newlyPosted: newlyDone.filter(row => row.voucherDate.startsWith(month) && row.processingState === 'POSTED').length,
        newlyRecognizedExisting: newlyDone.filter(row => row.voucherDate.startsWith(month) && row.processingState === 'ALREADY_RECORDED').length };
    }
    const summary = { at: new Date(), months, newlyPosted: newlyDone.filter(row => row.processingState === 'POSTED').length, newlyRecognizedExisting: newlyDone.filter(row => row.processingState === 'ALREADY_RECORDED').length,
      alreadyRecordedBefore: before.rows.filter(row => done.includes(row.processingState)).length, remainingPhysicalRows: remaining.length,
      chargeRows: rows.filter(row => row.quantityRole === 'charge_only').length, flags, run: run && { status: run.status, cursor: run.cursor, vouchers: run.queue.length, totals: run.totals },
      completed: newlyDone.map(row => ({ id: String(row._id), voucher: row.voucherNumber, state: row.processingState, transactionId: row.erpTransactionId, verifiedAt: row.verifiedAt })), remaining: details };
    await writeFile(`${dir}/result.json`, JSON.stringify(summary, null, 2), { mode: 0o600 });
    const markdown = `# October and November ERP posting\n\nChecked through 18 November 2026.\n\n| Month | Item rows | Newly posted | Existing ERP records newly verified |\n| --- | ---: | ---: | ---: |\n${Object.entries(months).map(([month, m]) => `| ${month} | ${m.totalRows} | ${m.newlyPosted} | ${m.newlyRecognizedExisting} |`).join('\n')}\n\n${summary.alreadyRecordedBefore} item rows were already recorded before this run. ${remaining.length} physical/source rows remain unresolved; ${summary.chargeRows} charge-only rows are retained without adding physical dispatch.\n\n## Reasons requiring review\n\n| Reason | Rows |\n| --- | ---: |\n${Object.entries(flags).map(([reason, count]) => `| ${reason} | ${count} |`).join('\n')}\n\nOne item can have multiple reasons. Writes use the application's voucher locks, fresh matching, duplicate checks and post-write readback. Uncertain outcomes are verified without resending.\n\n## Completed records\n\n${summary.completed.map(row => `- ${row.voucher}: ${row.state}, ERP transaction ${row.transactionId || 'not provided'}.`).join('\n') || 'No additional ERP records were verified.'}\n`;
    await writeFile(`${dir}/posting-report.md`, markdown);
    console.log(JSON.stringify({ ...summary, completed: summary.completed.length, remaining: summary.remaining.length }));
  }
} catch (error) {
  console.error(JSON.stringify({ error: error.name, code: error.code, message: String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/g, '[redacted]') })); process.exitCode = 1;
} finally { await client.close(); }
