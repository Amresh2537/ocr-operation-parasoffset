import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { mkdir, writeFile } from 'node:fs/promises';
const { listDispatchOrders, listDispatchTransactions, findFmsEntries } = await import('../src/lib/dispatch-erp-client.js');
const targets = [{ job: '1636', serial: '3120' }, { job: '1709', serial: '3228' }, { job: '1646', serial: '3130' }];
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect(); const db = client.db(process.env.MONGODB_DB);
  const report = { checkedAt: new Date().toISOString(), readOnly: true, targets: [] };
  for (const target of targets) {
    const jobNo = Number(target.job);
    const filter = { $or: [{ jobReference: target.job }, { serialReference: target.serial },
      { 'overrides.values.jobReference': target.job }, { 'writePayloads.jobCardNo': jobNo }, { 'writePayloads.jobCardNo': target.job }] };
    const rows = await db.collection('dispatch_lines').find(filter, { projection: {
      voucherNumber: 1, voucherTypeName: 1, voucherDate: 1, partyName: 1, itemName: 1, description: 1, jobReference: 1, serialReference: 1,
      quantity: 1, processingState: 1, overrides: 1, manualSubmission: 1, erpTransactionId: 1, writePayloads: 1, erpResponse: 1,
      erpTransactions: 1, proposedPayloads: 1, lastTechnicalError: 1, flags: 1, attemptId: 1, postingProvenance: 1, updatedAt: 1,
    }, maxTimeMS: 15000 }).sort({ updatedAt: -1 }).limit(25).toArray();
    const reads = await Promise.allSettled([
      listDispatchOrders({ jobCardNo: target.job }), listDispatchTransactions({ jobCardNo: target.job }),
      findFmsEntries({ jobNo: target.job, serialNumber: target.serial, voucherDate: '2026-12-05' }),
    ]);
    const result = { ...target, appRows: rows };
    ['orders','transactions','fms'].forEach((name, index) => {
      const read = reads[index]; result[name] = read.status === 'fulfilled' ? read.value : { error: read.reason.message };
    });
    report.targets.push(result);
  }
  await mkdir('output/dispatch-screen-20261205', { recursive: true });
  await writeFile('output/dispatch-screen-20261205/diagnosis.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally { await client.close(); }
