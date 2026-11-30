import './lib/server-runtime.mjs';
import { randomUUID } from 'node:crypto';
const [{ database }, { runDispatchAiFallback }] = await Promise.all([
  import('../src/lib/mongodb.js'), import('../src/lib/dispatch-ai-fallback.js'),
]);
const owner = randomUUID();
let stopped = false;
async function tick() {
  const db = await database({ ensureIndexes: false });
  const workers = db.collection('dispatch_settings');
  const now = new Date();
  const previous = await workers.findOne({ _id: 'ai-fallback-worker' });
  if (previous?.owner !== owner && previous?.expiresAt > now) return;
  if (previous) {
    const claimed = await workers.updateOne({ _id: previous._id, owner: previous.owner, expiresAt: previous.expiresAt },
      { $set: { owner, pid: process.pid, expiresAt: new Date(Date.now() + 10 * 60000), heartbeatAt: now } });
    if (!claimed.matchedCount) return;
  } else {
    try { await workers.insertOne({ _id: 'ai-fallback-worker', owner, pid: process.pid, expiresAt: new Date(Date.now() + 10 * 60000), heartbeatAt: now }); }
    catch (error) { if (error.code === 11000) return; throw error; }
  }
  try {
    const result = await runDispatchAiFallback(db);
    await workers.updateOne({ _id: 'ai-fallback-worker', owner }, { $set: { lastResult: result, heartbeatAt: new Date(),
      expiresAt: new Date(Date.now() + 90000), status: result.status } });
    console.log(JSON.stringify({ event: 'dispatch_ai_review', at: new Date(), result }));
  } catch {
    await workers.updateOne({ _id: 'ai-fallback-worker', owner }, { $set: { status: 'UNAVAILABLE', heartbeatAt: new Date(), expiresAt: new Date(Date.now() + 90000) } });
    console.error(JSON.stringify({ event: 'dispatch_ai_review_unavailable', at: new Date() }));
  }
}
process.on('SIGINT', () => { stopped = true; });
process.on('SIGTERM', () => { stopped = true; });
try {
  do {
    await tick();
    if (process.argv.includes('--once')) break;
    await new Promise(resolve => setTimeout(resolve, 60000));
  } while (!stopped);
} finally {
  for (const key of ['__parasMongoPromise', '__parasInteractiveMongoPromise']) await (await globalThis[key]?.catch(() => null))?.close();
}
