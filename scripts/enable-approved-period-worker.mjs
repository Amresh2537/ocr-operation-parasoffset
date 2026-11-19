import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
if (!companyKey || process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected company/database');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
try {
  await client.connect(); const db = client.db('parasoffset');
  const policy = await db.collection('dispatch_settings').findOne({ _id: 'received-automation', enabled: true, companyKey });
  if (!policy) throw Error('Existing administrator automation authorization required');
  const queueKey = 'user-approved-oct-nov-2026-11-18';
  const run = await db.collection('dispatch_push_runs').findOne({ _id: queueKey });
  if (!run?.actor?.authorization) throw Error('Explicit posting authorization missing');
  await db.collection('dispatch_settings').updateOne({ _id: 'approved-period-posting' }, { $set: {
    enabled: true, companyKey, from: '2026-10-01', to: '2026-11-18', queueKey,
    actor: run.actor, updatedAt: new Date(), execution: 'application-background-worker', usesAi: false,
  }, $setOnInsert: { createdAt: new Date() } }, { upsert: true });
  const label = 'com.parasoffset.dispatch-auto';
  const plist = await readFile(`${homedir()}/Library/LaunchAgents/${label}.plist`, 'utf8');
  if (!plist.includes('/pdf-extraction/scripts/dispatch-auto-worker.mjs')) throw Error('Installed worker belongs to another project');
  // SIGTERM lets the worker finish its claimed ERP voucher before restart.
  // launchd KeepAlive then reloads the updated application modules.
  execFileSync('/bin/launchctl', ['kill', 'SIGTERM', `gui/${process.getuid()}/${label}`], { stdio: 'pipe' });
  console.log(JSON.stringify({ saved: true, backgroundWorker: label, gracefulRestartRequested: true, usesAi: false, queue: { status: run.status, processed: run.cursor, total: run.queue.length, totals: run.totals } }));
} finally { await client.close(); }
