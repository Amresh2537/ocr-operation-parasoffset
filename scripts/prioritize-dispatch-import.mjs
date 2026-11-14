import { MongoClient } from 'mongodb';
import { readFile } from 'node:fs/promises';
import { prioritizeReceivedVouchers, queueAdmissionUpdate } from '../src/lib/dispatch-queue-admission.mjs';

const input = JSON.parse(await readFile(process.argv[2], 'utf8'));
const importId = `excel:${input.sha256}`;
if (process.env.MONGODB_DB !== 'parasoffset') throw new Error('Unexpected database');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  const imported = await db.collection('dispatch_excel_imports').findOne({ _id: importId, status: 'COMPLETED', automaticProcessing: true });
  if (!imported) throw new Error('Authorized completed import required');
  const policy = await db.collection('dispatch_settings').findOne({ _id: 'received-automation', enabled: true, companyKey: imported.companyKey });
  if (!policy) throw new Error('Automatic posting policy is disabled');
  const docs = await db.collection('dispatch_documents').find({ excelImportId: importId, documentState: 'RECEIVED' }, { projection: { voucherGuid: 1 } }).toArray();
  const guids = new Set(docs.map(doc => doc.voucherGuid));
  const runs = await db.collection('dispatch_push_runs').find({ 'actor.type': 'automatic-received', 'actor.companyKey': imported.companyKey, status: { $in: ['RUNNING', 'BUSY'] } }, { projection: { _id: 1 } }).toArray();
  for (const { _id } of runs) for (let retry = 0; retry < 10; retry++) {
    const run = await db.collection('dispatch_push_runs').findOne({ _id });
    if (!run || run.actor.generation !== policy.generation) break;
    const queue = prioritizeReceivedVouchers(run, guids);
    if (!queue) break;
    const change = queueAdmissionUpdate(run, queue);
    const result = await db.collection('dispatch_push_runs').updateOne(change.filter, change.update);
    if (result.modifiedCount) {
      const anchor = run.cursor + (run.status === 'BUSY' ? 1 : 0);
      console.log(JSON.stringify({ runId: run.runId, cursor: run.cursor, priorityVouchers: queue.slice(anchor).filter(doc => guids.has(doc.voucherGuid)).length, nextVoucher: queue[anchor]?.voucherNumber, nextSourceIsThisImport: guids.has(queue[anchor]?.voucherGuid) }));
      break;
    }
  }
  await db.collection('dispatch_excel_imports').updateOne({ _id: importId }, { $set: { priorityRequestedAt: new Date() } });
} finally { await client.close(); }
