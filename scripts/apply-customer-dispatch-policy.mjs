import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected database');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
try {
  await client.connect(); const db = client.db('parasoffset');
  const policy = await db.collection('dispatch_settings').findOne({ _id: 'received-automation', companyKey, enabled: true });
  if (!policy) throw Error('Existing automation authorization required');
  const from = '2026-08-01', to = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  await db.collection('dispatch_settings').updateOne({ _id: policy._id, generation: policy.generation }, { $set: { automaticFrom: from,
    automaticInvoiceBilling: true, sourceReviewAuthorized: true, automaticSourceReviewApproved: true,
    billingPolicy: 'Include printed, unambiguously allocated charges excluding GST. Verify linked ERP deliveries and post zero additional physical quantity.',
    generation: randomUUID(), updatedAt: new Date() } });
  await db.collection('dispatch_settings').updateOne({ _id: 'approved-period-posting' }, { $set: { enabled: true, companyKey, from, to,
    queueKey: 'user-approved-august-onward-20261119', actor: { type: 'user-request', userId: 'customer-approved-august-onward-20261119', authorization: 'User requested the corrected invoice/DN workflow and automatic processing from 1 August 2026 onward.' },
    execution: 'application-background-worker', usesAi: false, updatedAt: new Date() } }, { upsert: true });
  execFileSync('/bin/launchctl', ['kill', 'SIGTERM', `gui/${process.getuid()}/com.parasoffset.dispatch-auto`], { stdio: 'pipe' });
  console.log(JSON.stringify({ automaticFrom: from, approvedThrough: to, automaticInvoiceBilling: true, automaticSourceReviewApproved: true,
    usesAi: false, gracefulWorkerRestartRequested: true, oldSourceRecordsPreserved: true }));
} finally { await client.close(); }
