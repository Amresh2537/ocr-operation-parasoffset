// Authorized full pending recheck: application metadata writes, ERP GETs only.
import './lib/server-runtime.mjs';
import { MongoClient, ObjectId } from 'mongodb';
import { randomUUID, createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, appendFile, rename, open, unlink } from 'node:fs/promises';
import path from 'node:path';
import { dispatchSourceReferences } from '../bridge/dispatch-references.mjs';
import { withClientAliases } from '../src/lib/dispatch-client-aliases.mjs';
import { buildRecheckPlan, recheckSkipReason, isDeliveryRecheck, currentRecheckResults, installRecheckReadOnlyHttpGuard } from './lib/dispatch-recheck-plan.mjs';

// This applies to this process only; existing automatic workers retain their settings.
process.env.DISPATCH_WRITE_ENABLED = 'false';
const httpGuard = installRecheckReadOnlyHttpGuard();
const { evaluateDispatchLine } = await import('../src/lib/dispatch-processing.js');
const { prepareAutomaticInvoiceBilling } = await import('../src/lib/dispatch-invoice-billing.js');
const { verifyLinkedNotes } = await import('../src/lib/dispatch-linked-notes.js');
const { getClientAliases } = await import('../src/lib/dispatch-erp-client.js');
const codeHash = createHash('sha256');
for (const file of ['dispatch-processing.js', 'dispatch-erp-client.js', 'dispatch-party-name.mjs',
  'dispatch-learning.mjs', 'dispatch-linked-notes.js', 'dispatch-standing-instructions.mjs',
  'dispatch-posting-rules.mjs', 'dispatch-linked-family.js']) codeHash.update(await readFile(new URL(`../src/lib/${file}`, import.meta.url)));
codeHash.update(await readFile(new URL('../src/config/dispatch-party-aliases.mjs', import.meta.url)));
const codeRevision = codeHash.digest('hex');
const args = process.argv.slice(2);
const resume = args.indexOf('--resume');
const directory = path.resolve(resume >= 0 ? args[resume + 1] : `output/full-dispatch-recheck-${Date.now()}`);
const root = path.resolve('output') + path.sep;
if (!directory.startsWith(root)) throw Error('Recheck output must remain inside the workspace output directory.');
const statusPath = path.join(directory, 'status.json');
const planPath = path.join(directory, 'plan.json');
const resultsPath = path.join(directory, 'results.jsonl');
const lockPath = path.join(directory, 'runner.lock');
await mkdir(directory, { recursive: true });
try {
  const lock = JSON.parse(await readFile(lockPath, 'utf8'));
  try { process.kill(lock.pid, 0); throw Error(`A recheck is already running with PID ${lock.pid}.`); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
  await unlink(lockPath);
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const lockFile = await open(lockPath, 'wx');
await lockFile.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date() }));
await lockFile.close();

const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 12, maxConnecting: 4,
  serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000, socketTimeoutMS: 45000 });
let db, plan, status, stopping = false, persistence = Promise.resolve();
const completed = new Set(), active = new Set();
const actor = { type: 'system', runId: randomUUID(), displayName: 'User-requested full rule recheck' };
const countBy = (rows, fn) => rows.reduce((counts, row) => {
  const key = String(fn(row) ?? 'NONE'); counts[key] = (counts[key] || 0) + 1; return counts;
}, {});
const checkpoint = () => {
  persistence = persistence.then(async () => {
    status.heartbeatAt = new Date().toISOString();
    status.http = { ...httpGuard.stats };
    status.completedVouchers = completed.size;
    status.activeVouchers = [...active];
    await writeFile(`${statusPath}.tmp`, JSON.stringify(status, null, 2), { mode: 0o600 });
    await rename(`${statusPath}.tmp`, statusPath);
  });
  return persistence;
};
const rowSummary = row => ({ id: String(row._id), invoice: row.voucherNumber, state: row.processingState,
  evaluatedAt: row.evaluatedAt, aliases: row.clientAliasEvidence?.status,
  standingRules: row.appliedStandingInstructions, learningRules: row.appliedLearningRules,
  postingRules: row.postingRuleAudit,
  blockers: (row.flags || []).filter(flag => ['block', 'technical'].includes(flag.severity)) });

async function evaluateCurrent(id, original) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await db.collection('dispatch_lines').findOne({ _id: id });
    const reason = current ? recheckSkipReason(current, original) : 'SOURCE_NOT_FOUND';
    if (reason) return { id: String(id), state: current?.processingState, skipped: reason };
    if (current.quantityRole === 'accounting_only') return { id: String(id), state: current.processingState,
      skipped: 'SOURCE_ACCOUNTING_ONLY_NO_PHYSICAL_ITEM' };
    try { return rowSummary(await evaluateDispatchLine(db, id, { actor, autoPost: false, strictDocument: true })); }
    catch (error) {
      if (attempt === 0 && error.status === 409 && /chang|written|lock/i.test(error.message)) continue;
      return { id: String(id), state: current.processingState, error: { code: error.code || error.name, reason: error.message } };
    }
  }
}

async function checkVoucher(item) {
  const startedAt = new Date().toISOString();
  const original = new Map(item.lines.map(row => [row.id, row]));
  let rows = await db.collection('dispatch_lines').find({ companyKey: item.companyKey,
    voucherGuid: item.voucherGuid, sourcePresent: true }).sort({ sourceLineIndex: 1 }).toArray();
  const result = { voucherGuid: item.voucherGuid, invoice: item.voucherNumber,
    type: item.voucherTypeName, startedAt, results: [] };
  await withClientAliases(rows[0]?.partyName, getClientAliases, async () => {
    try {
      if (!isDeliveryRecheck(item)) rows = await prepareAutomaticInvoiceBilling(db, rows, actor);
    } catch (error) { result.billingPreparation = { code: error.code || error.name, reason: error.message }; }
    for (const planned of item.lines) {
      const id = new ObjectId(planned.id);
      result.results.push(await evaluateCurrent(id, original.get(planned.id)));
    }
    if (!isDeliveryRecheck(item)) {
      const current = await db.collection('dispatch_lines').find({ companyKey: item.companyKey,
        voucherGuid: item.voucherGuid, sourcePresent: true }).toArray();
      const linked = current.filter(row => original.has(String(row._id)) && !recheckSkipReason(row)
        && !['charge_only', 'accounting_only'].includes(row.quantityRole)
        && dispatchSourceReferences(row).linkedDnNos
        && !(row.ruleResult === 'same_physical_delivery' && row.deliveryReconciliation));
      if (linked.length) {
        try {
          const verifiedLinkedDnPayloads = await verifyLinkedNotes(db, linked);
          result.deliveryVerification = { status: 'VERIFIED' };
          for (const row of linked) {
            const fresh = await db.collection('dispatch_lines').findOne({ _id: row._id });
            if (recheckSkipReason(fresh, original.get(String(row._id)))) continue;
            const checked = await evaluateDispatchLine(db, row._id, { actor, autoPost: false,
              strictDocument: true, linkedDnQuantityVerified: true, verifiedLinkedDnPayloads });
            const index = result.results.findIndex(r => r.id === String(row._id));
            if (index >= 0) result.results[index] = rowSummary(checked);
          }
        } catch (error) { result.deliveryVerification = { status: 'HELD', code: error.code || error.name, reason: error.message }; }
      }
    }
  });
  result.finishedAt = new Date().toISOString();
  return result;
}

async function saveResult(result) {
  result.codeRevision = codeRevision;
  await appendFile(resultsPath, JSON.stringify(result) + '\n', { mode: 0o600 });
  completed.add(result.voucherGuid);
  status.checkedLines += result.results.filter(row => !row.skipped && !row.error).length;
  status.skippedDuringRun += result.results.filter(row => row.skipped).length;
  status.lineErrors += result.results.filter(row => row.error).length;
  for (const row of result.results) {
    status.states[row.state || 'UNKNOWN'] = (status.states[row.state || 'UNKNOWN'] || 0) + 1;
    if (row.aliases) status.aliasEvidence[row.aliases] = (status.aliasEvidence[row.aliases] || 0) + 1;
  }
  if (result.error) status.voucherErrors++;
  if (result.deliveryVerification) status.dnVerification[result.deliveryVerification.status]++;
  status.lastResult = { invoice: result.invoice, lines: result.results.length,
    states: countBy(result.results, row => row.state), error: result.error };
  await checkpoint();
}

const stop = () => { stopping = true; };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
let heartbeat;
try {
  await client.connect(); db = client.db(process.env.MONGODB_DB);
  const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!companyKey || db.databaseName !== 'parasoffset') throw Error('Unexpected company/database.');
  if (resume >= 0) {
    plan = JSON.parse(await readFile(planPath, 'utf8'));
    status = JSON.parse(await readFile(statusPath, 'utf8'));
    if (plan.companyKey !== companyKey) throw Error('Resume company differs.');
    const prior = await readFile(resultsPath, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
    const previousResults = prior.split('\n').filter(Boolean).map(JSON.parse);
    const currentResults = currentRecheckResults(previousResults, codeRevision);
    for (const result of currentResults) completed.add(result.voucherGuid);
    if (status.codeRevision !== codeRevision) {
      status.priorCodeCheckedLines = status.checkedLines;
      status.checkedLines = 0; status.skippedDuringRun = 0; status.lineErrors = 0; status.voucherErrors = 0;
      status.states = {}; status.aliasEvidence = {}; status.dnVerification = { VERIFIED: 0, HELD: 0 };
      status.note = 'Code changed: old-code results remain in the journal; the complete queue is checked against the current revision.';
    }
    actor.runId = status.runId;
  } else {
    const rows = await db.collection('dispatch_lines').find({ companyKey, sourcePresent: true,
      quantityRole: { $ne: 'charge_only' }, processingState: { $nin: ['POSTED','ALREADY_RECORDED','FORCE_CLOSED','REJECTED','SOURCE_OPTIONAL'] } },
    { projection: { companyKey: 1, voucherGuid: 1, voucherNumber: 1, voucherTypeName: 1, voucherDate: 1,
      sourcePresent: 1, processingState: 1, sourceFingerprint: 1, sourceAlterId: 1,
      quantityRole: 1, attemptId: 1, erpTransactionId: 1 }, maxTimeMS: 20000 }).toArray();
    plan = { companyKey, createdAt: new Date().toISOString(), ...buildRecheckPlan(rows) };
    await writeFile(planPath, JSON.stringify(plan, null, 2), { mode: 0o600 });
    status = { runId: actor.runId, startedAt: new Date().toISOString(), status: 'RUNNING', directory,
      pendingAtStart: rows.length, queuedLines: plan.queue.reduce((sum, item) => sum + item.lines.length, 0),
      totalVouchers: plan.queue.length, excludedLines: plan.skipped.length,
      excludedReasons: countBy(plan.skipped, row => row.reason),
      checkedLines: 0, skippedDuringRun: 0, lineErrors: 0, voucherErrors: 0, states: {}, aliasEvidence: {},
      dnVerification: { VERIFIED: 0, HELD: 0 }, erpWritesEnabled: false, concurrency: 4 };
  }
  status.pid = process.pid; status.status = 'RUNNING';
  status.codeRevision = codeRevision;
  await checkpoint();
  console.log(JSON.stringify({ event: 'recheck_started', ...status }));
  heartbeat = setInterval(() => {
    void checkpoint().then(() => console.log(JSON.stringify({ event: 'recheck_progress', phase: status.phase,
      checked: status.checkedLines, vouchers: completed.size, total: status.totalVouchers,
      errors: status.lineErrors + status.voucherErrors, active: [...active] }))).catch(error => {
      console.error(error.name); stopping = true;
    });
  }, 15000);
  for (const phase of ['deliveries', 'invoices']) {
    if (stopping) break;
    status.phase = phase;
    const queue = plan.queue.filter(item => isDeliveryRecheck(item) === (phase === 'deliveries') && !completed.has(item.voucherGuid));
    let next = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (!stopping && next < queue.length) {
        const item = queue[next++]; active.add(item.voucherNumber);
        let result;
        try { result = await checkVoucher(item); }
        catch (error) { result = { voucherGuid: item.voucherGuid, invoice: item.voucherNumber, results: [],
          error: { code: error.code || error.name, reason: error.message } }; }
        active.delete(item.voucherNumber);
        await saveResult(result);
      }
    }));
  }
  status.status = stopping ? 'STOPPED_RESUMABLE' : 'COMPLETED';
  status.finishedAt = new Date().toISOString();
  if (status.status === 'COMPLETED') {
    const ids = plan.queue.flatMap(item => item.lines.map(row => new ObjectId(row.id)));
    status.finalReadback = await db.collection('dispatch_lines').aggregate([
      { $match: { _id: { $in: ids } } }, { $group: { _id: '$processingState', lines: { $sum: 1 } } },
    ], { maxTimeMS: 20000 }).toArray();
  }
  await checkpoint(); console.log(JSON.stringify({ event: 'recheck_finished', ...status }));
} catch (error) {
  if (status) { status.status = 'FAILED_RESUMABLE'; status.error = { code: error.code || error.name, reason: error.message }; await checkpoint(); }
  console.error(JSON.stringify({ event: 'recheck_failed', name: error.name, message: error.message })); process.exitCode = 1;
} finally {
  clearInterval(heartbeat);
  await persistence.catch(() => {});
  await client.close(); httpGuard.restore(); await unlink(lockPath);
}
