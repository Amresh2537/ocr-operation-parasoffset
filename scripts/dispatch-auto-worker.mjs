import './lib/server-runtime.mjs';
import { startDispatchWorkerLoop } from '../src/lib/dispatch-worker-loop.mjs';

// Next's extensionless imports are resolved by the runtime hooks above.
// Load server modules only after those hooks have been registered.
const [{ database }, { dispatchWritesEnabled }, { runHostedDispatchWorkers }] = await Promise.all([
  import('../src/lib/mongodb.js'), import('../src/lib/dispatch-erp-client.js'), import('../src/lib/dispatch-received-push.js'),
]);

const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
if (!companyKey || process.env.MONGODB_DB !== 'parasoffset') throw Error('Dispatch worker company/database is not configured.');
const enabled = () => dispatchWritesEnabled() && String(process.env.DISPATCH_ENABLED).toLowerCase() === 'true';
const intervalMs = 30_000;
if (process.argv.includes('--check')) {
  console.log(JSON.stringify({ ready: true, writesEnabled: enabled(), companyConfigured: Boolean(companyKey), intervalMs }));
  process.exit(0);
}
let activeBatch = Promise.resolve(), stopping = false;
const logError = error => console.error(JSON.stringify({ event: 'dispatch_automatic_error', at: new Date(), name: error.name, code: error.code || null }));

async function batch() {
  const db = await database({ ensureIndexes: false });
  const collection = db.collection('dispatch_settings');
  const report = async fields => collection.updateOne({ _id: 'automatic-worker' }, {
    $set: { companyKey, pid: process.pid, intervalMs, heartbeatAt: new Date(), ...fields },
    $setOnInsert: { startedAt: new Date() },
  }, { upsert: true });
  const policy = await collection.findOne({ _id: 'received-automation' });
  await report({ status: policy?.enabled ? 'PROCESSING' : 'PAUSED', lastError: null });
  const heartbeat = setInterval(() => { void report({}).catch(logError); }, 30_000);
  heartbeat.unref();
  try {
    const result = await runHostedDispatchWorkers(db);
    const deferred = Object.values(result).some(lane => lane.deferred);
    await report({ status: deferred ? 'ERROR' : policy?.enabled ? 'IDLE' : 'PAUSED', lastCompletedAt: new Date(), lastResult: result });
    console.log(JSON.stringify({ event: 'dispatch_automatic_batch', at: new Date(), result }));
  } catch (error) {
    await report({ status: 'ERROR', lastError: { name: error.name, code: error.code || null } }).catch(logError);
    throw error;
  } finally { clearInterval(heartbeat); }
}

async function closeConnections() {
  for (const key of ['__parasMongoPromise', '__parasInteractiveMongoPromise']) {
    const client = await globalThis[key]?.catch(() => null);
    await client?.close();
  }
}

if (process.argv.includes('--once')) {
  try { if (enabled()) await batch(); else throw Error('Dispatch writes are disabled.'); }
  catch (error) { logError(error); process.exitCode = 1; }
  finally { await closeConnections(); }
} else {
  const keepAlive = setInterval(() => {}, 60_000);
  const loop = startDispatchWorkerLoop({ enabled, intervalMs, initialDelayMs: 1000,
    run: () => { activeBatch = batch(); return activeBatch; }, onError: logError });
  async function stop() {
    if (stopping) return;
    stopping = true; loop.stop(); clearInterval(keepAlive);
    await activeBatch.catch(logError);
    const db = await database({ ensureIndexes: false });
    await db.collection('dispatch_settings').updateOne({ _id: 'automatic-worker', pid: process.pid },
      { $set: { status: 'STOPPED', heartbeatAt: new Date() } }).catch(logError);
    await closeConnections(); process.exit(0);
  }
  process.on('SIGTERM', () => { void stop().catch(error => { logError(error); process.exit(1); }); });
  process.on('SIGINT', () => { void stop().catch(error => { logError(error); process.exit(1); }); });
  console.log(JSON.stringify({ event: 'dispatch_automatic_started', at: new Date(), intervalMs, pid: process.pid }));
}
