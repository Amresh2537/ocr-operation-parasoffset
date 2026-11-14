// One-time transition of previously held Excel records into the app's normal
// automatic dispatch queue. No ERP request or posting loop runs in this script.
import { MongoClient } from 'mongodb';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { admitReceivedVouchers, queueAdmissionUpdate } from '../src/lib/dispatch-queue-admission.mjs';

const filename = process.argv[2];
if (!filename || process.env.MONGODB_DB !== 'parasoffset') throw new Error('Verified import and parasoffset destination required');
const input = JSON.parse(await readFile(filename, 'utf8'));
const importId = `excel:${input.sha256}`;
const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
if (process.env.DISPATCH_WRITE_ENABLED !== 'true' || !companyKey) throw new Error('Automatic dispatch is not configured');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  const record = await db.collection('dispatch_excel_imports').findOne({ _id: importId, status: 'COMPLETED', companyKey });
  if (!record || record.result?.verified !== true) throw new Error('Verified completed import required');
  const policy = await db.collection('dispatch_settings').findOne({ _id: 'received-automation', enabled: true, companyKey });
  if (!policy) throw new Error('Enable automatic clean writes in the app before queuing records');
  const now = new Date();
  const scope = { companyKey, excelImportId: importId };
  const actor = { type: 'user-request', message: 'Use the common automatic ERP dispatch process for Excel and bridge data.' };
  const session = client.startSession();
  let released;
  try {
    await session.withTransaction(async () => {
      await db.collection('dispatch_documents').updateMany(scope, { $set: { reportOnly: false, syncMode: 'BACKFILL', automationAuthorizedAt: now } }, { session });
      released = await db.collection('dispatch_lines').updateMany({ ...scope, processingState: 'EXCEL_REVIEW_REQUIRED',
        $or: [{ attemptId: { $exists: false } }, { attemptId: null }], erpTransactionId: { $exists: false } },
      { $set: { processingState: 'UNPROCESSED', reportOnly: false, syncMode: 'BACKFILL', updatedAt: now, automationAuthorizedAt: now },
        $inc: { version: 1 }, $pull: { flags: { code: 'excel_source_review' } },
        $push: { events: { at: now, state: 'UNPROCESSED', actor, message: 'Received source queued for the common automatic ERP checks and posting.' } } }, { session });
      await db.collection('dispatch_sync_runs').updateMany({ excelImportId: importId }, { $set: { reportOnly: false, syncMode: 'BACKFILL', reviewRequired: false, automationAuthorizedAt: now } }, { session });
      await db.collection('dispatch_excel_imports').updateOne({ _id: importId }, { $set: { automaticProcessing: true, automationAuthorizedAt: now, automationAuthorization: actor } }, { session });
    });
  } finally { await session.endSession(); }
  // Also admit this one-time backlog into a currently running app snapshot.
  // The claimed voucher and completed prefix stay unchanged; no ERP calls run
  // here. The resident app worker continues the very same durable queue.
  let admitted = 0;
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const runs = await db.collection('dispatch_push_runs').find({ 'actor.type': 'automatic-received', 'actor.companyKey': companyKey, status: { $in: ['RUNNING', 'BUSY'] } }, { projection: { _id: 1 } }).toArray();
  for (const { _id } of runs) for (let retry = 0; retry < 10; retry++) {
    const run = await db.collection('dispatch_push_runs').findOne({ _id });
    if (!run || run.actor.generation !== policy.generation) break;
    const rows = await db.collection('dispatch_lines').find({ ...scope, sourcePresent: true,
      processingState: { $in: ['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR'] },
      voucherDate: { $gte: '2026-04-01', $lte: today },
      $or: [{ attemptId: { $exists: false } }, { attemptId: null }] },
    { projection: { companyKey: 1, voucherGuid: 1, voucherTypeName: 1, voucherNumber: 1, voucherDate: 1, sourceAlterId: 1, sourceFingerprint: 1 } }).toArray();
    const groups = new Map();
    for (const row of rows) {
      if ((_id.endsWith(':CURRENT') && row.voucherDate < today) || (_id.endsWith(':HISTORY') && row.voucherDate >= today)) continue;
      const key = JSON.stringify([row.companyKey, row.voucherGuid]);
      if (!groups.has(key)) groups.set(key, { companyKey: row.companyKey, voucherGuid: row.voucherGuid, voucherTypeName: row.voucherTypeName, voucherNumber: row.voucherNumber, voucherDate: row.voucherDate, lines: [] });
      groups.get(key).lines.push({ id: String(row._id), sourceAlterId: row.sourceAlterId, sourceFingerprint: row.sourceFingerprint || null });
    }
    const admission = admitReceivedVouchers(run, [...groups.values()]);
    if (!admission) break;
    const change = queueAdmissionUpdate(run, admission.queue);
    const updated = await db.collection('dispatch_push_runs').updateOne(change.filter, change.update);
    if (updated.modifiedCount) { admitted += admission.added; break; }
  }
  const states = await db.collection('dispatch_lines').aggregate([{ $match: scope }, { $group: { _id: '$processingState', count: { $sum: 1 } } }]).toArray();
  const result = { importId, queued: released.modifiedCount, admittedVouchers: admitted, states, automaticProcessing: true };
  await writeFile(path.join(path.dirname(filename), 'automation-queued.json'), JSON.stringify(result, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(String(error.message).replace(/mongodb(?:\+srv)?:\/\/\S+/g, '[redacted MongoDB URI]'));
  process.exitCode = 1;
} finally { await client.close(); }
