import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { setDispatchAiPolicy } from '../src/lib/dispatch-ai-policy.mjs';
import { resolveAiConnection } from '../src/lib/ai-provider.mjs';
import { sessionSecret } from '../src/lib/session-secret.mjs';

const mode = process.argv[2] || 'inspect';
if (!['inspect', 'enable', 'disable', 'once'].includes(mode)) throw Error('Use inspect, enable, disable or once.');
if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Expected parasoffset database.');
const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
if (!companyKey) throw Error('Company is required.');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect();
  const db = client.db('parasoffset');
  const ai = await db.collection('app_settings').findOne({ _id: 'ai-connections' }) || {};
  const connection = resolveAiConnection(ai, 'anthropic', process.env, sessionSecret());
  const automation = await db.collection('dispatch_settings').findOne({ _id: 'received-automation' });
  if (mode === 'enable') {
    if (!connection.enabled || !connection.model) throw Error('Connect Claude and select a model in Connections before enabling the fallback.');
    const previous = await db.collection('dispatch_settings').findOne({ _id: 'ai-fallback' });
    await setDispatchAiPolicy(db, { enabled: true, version: previous?.version || 0, autoPost: true, dailyLimit: 20 },
      { type: 'user', userId: 'explicit-user-ai-fallback-2026-11-30' });
  }
  if (mode === 'disable') {
    const previous = await db.collection('dispatch_settings').findOne({ _id: 'ai-fallback' });
    await setDispatchAiPolicy(db, { enabled: false, version: previous?.version || 0, autoPost: Boolean(previous?.autoPost), dailyLimit: previous?.dailyLimit || 20 },
      { type: 'user', userId: 'explicit-user-ai-fallback-2026-11-30' });
  }
  if (mode === 'once') {
    const { runDispatchAiFallback } = await import('../src/lib/dispatch-ai-fallback.js');
    console.log(JSON.stringify({ result: await runDispatchAiFallback(db) }));
  }
  const policy = await db.collection('dispatch_settings').findOne({ _id: 'ai-fallback' });
  const worker = await db.collection('dispatch_settings').findOne({ _id: 'ai-fallback-worker' });
  console.log(JSON.stringify({ mode, companyKey, claude: { configured: connection.enabled, model: connection.model,
    testStatus: connection.testStatus }, automationEnabled: Boolean(automation?.enabled),
    fallback: policy ? { enabled: policy.enabled, autoPost: policy.autoPost, dailyLimit: policy.dailyLimit, provider: policy.provider } : null,
    worker: worker ? { status: worker.status, heartbeatAt: worker.heartbeatAt, lastResult: worker.lastResult } : null }));
} finally {
  await client.close();
  for (const key of ['__parasMongoPromise', '__parasInteractiveMongoPromise']) await (await globalThis[key]?.catch(() => null))?.close();
}
