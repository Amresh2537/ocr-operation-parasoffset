// Explicit foreground continuation of an existing user-approved queue.
// Never enables automation, releases source holds, or changes posting rules.
import './lib/server-runtime.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
const [{ database }, { dispatchWritesEnabled }, { receivedPushSnapshot, stepReceivedPush }] = await Promise.all([
  import('../src/lib/mongodb.js'), import('../src/lib/dispatch-erp-client.js'), import('../src/lib/dispatch-received-push.js'),
]);

const execute = process.argv.includes('--run');
const maxSteps = Number(process.argv.find(arg => arg.startsWith('--max-steps='))?.split('=')[1] || 2000);
if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 5000) throw Error('Invalid max steps');
const company = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
if (!company || process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected company/database configuration');
const directory = 'output/dispatch-local-20261121';
let stop = false;
process.on('SIGINT', () => { stop = true; });
process.on('SIGTERM', () => { stop = true; });
const started = new Date();
const report = { startedAt: started.toISOString(), mode: execute ? 'execute-approved-queue' : 'inspect', processed: 0, deltas: { posted: 0, alreadyRecorded: 0, held: 0, errors: 0 } };
const log = value => console.log(JSON.stringify(value));
try {
  const db = await database({ ensureIndexes: false });
  const approval = await db.collection('dispatch_settings').findOne({ _id: 'approved-period-posting', enabled: true });
  if (!approval || approval.companyKey !== company || !approval.actor?.authorization || !approval.queueKey?.startsWith('user-approved-')) throw Error('An existing approved company queue is required');
  const collection = db.collection('dispatch_push_runs');
  const initial = await collection.findOne({ _id: approval.queueKey });
  if (!initial || initial.actor?.type === 'automatic-received') throw Error('Expected an existing explicitly approved manual run');
  const policy = await db.collection('dispatch_settings').findOne({ _id: 'received-automation' }, { projection: { enabled: 1, updatedAt: 1, disabledBy: 1, disabledReason: 1 } });
  report.before = receivedPushSnapshot(initial);
  report.approvedPeriod = { from: approval.from, to: approval.to };
  log({ event: 'local_dispatch_start', execute, automation: policy, period: report.approvedPeriod, run: report.before });
  if (execute) {
    if (!dispatchWritesEnabled()) throw Error('Dispatch writes are disabled');
    await mkdir(directory, { recursive: true });
    const file = `${directory}/run-${started.getTime()}.json`;
    await writeFile(file, JSON.stringify(report, null, 2), { mode: 0o600 });
    log({ event: 'local_dispatch_report', file });
    for (let step = 0; step < maxSteps && !stop; step++) {
      const current = await collection.findOne({ _id: initial._id });
      if (current?.runId !== initial.runId) throw Error('The queue was replaced; local processing stopped');
      if (current.status === 'BUSY') {
        // A running background request owns it. Never steal its claim or
        // reset its deadline, including when the last heartbeat looks stale.
        log({ event: 'local_dispatch_wait', cursor: current.cursor, updatedAt: current.updatedAt });
        await new Promise(resolve => setTimeout(resolve, 3000));
        step--; continue;
      }
      if (current.status !== 'RUNNING') { report.after = receivedPushSnapshot(current); break; }
      try {
        const next = await stepReceivedPush(db, initial.runId, initial._id);
        report.processed++;
        for (const key of Object.keys(report.deltas)) report.deltas[key] += Number(next.lastResult?.[key] || 0);
        report.after = next;
        report.updatedAt = new Date().toISOString();
        await writeFile(file, JSON.stringify(report, null, 2), { mode: 0o600 });
        log({ event: 'local_dispatch_progress', processedHere: report.processed, cursor: next.processedVouchers, total: next.totalVouchers,
          deltas: report.deltas, result: next.lastResult });
        if (next.status !== 'RUNNING') break;
      } catch (error) {
        if (error.status === 409 && /processing, stopped or completed/.test(error.message)) continue;
        throw error;
      }
    }
    report.finishedAt = new Date().toISOString();
    report.stoppedAtVoucherBoundary = stop;
    report.after = receivedPushSnapshot(await collection.findOne({ _id: initial._id }));
    await writeFile(file, JSON.stringify(report, null, 2), { mode: 0o600 });
    log({ event: 'local_dispatch_done', ...report, file });
  }
} catch (error) {
  log({ event: 'local_dispatch_error', name: error.name, code: error.code || null,
    message: String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/g, '[redacted]') });
  process.exitCode = 1;
} finally {
  for (const key of ['__parasMongoPromise', '__parasInteractiveMongoPromise']) {
    const client = await globalThis[key]?.catch(() => null);
    await client?.close();
  }
}
