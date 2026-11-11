// Read-only business status and fresh ERP GET verification. Never posts a row.
import { MongoClient } from 'mongodb';
import { readFile, writeFile } from 'node:fs/promises';
process.loadEnvFile('.env.local');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 1, compressors: ['zlib'], connectTimeoutMS: 30000, serverSelectionTimeoutMS: 30000, socketTimeoutMS: 90000 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const options = { maxTimeMS: 15000 };
  const states = await db.collection('dispatch_lines').aggregate([{ $group: { _id: { state: '$processingState', reportOnly: '$reportOnly', syncMode: '$syncMode', present: '$sourcePresent' }, count: { $sum: 1 } } }], options).toArray();
  const documents = await db.collection('dispatch_documents').aggregate([{ $group: { _id: '$voucherTypeName', count: { $sum: 1 }, firstDate: { $min: '$voucherDate' }, lastDate: { $max: '$voucherDate' }, latestReceive: { $max: '$sourceUpdatedAt' } } }], options).toArray();
  const preApril = await db.collection('dispatch_documents').countDocuments({ voucherDate: { $lt: '2026-04-01' } }, options);
  const policy = await db.collection('dispatch_settings').findOne({ _id: 'received-automation' }, { projection: { enabled: 1, updatedAt: 1, companyKey: 1 }, ...options });
  const workers = await db.collection('dispatch_push_runs').find({}, { projection: { status: 1, startedAt: 1, updatedAt: 1, totals: 1, lastResult: 1, 'actor.type': 1 }, ...options }).sort({ updatedAt: -1 }).limit(5).toArray();
  const syncs = await db.collection('dispatch_sync_runs').find({}, { projection: { status: 1, syncMode: 1, reportOnly: 1, startedAt: 1, completedAt: 1, documentsRecorded: 1, linesRecorded: 1, error: 1 }, ...options }).sort({ startedAt: -1 }).limit(4).toArray();
  const postedAudits = await db.collection('dispatch_audit').aggregate([{ $match: { outcome: 'POSTED' } }, { $group: { _id: '$actor.type', count: { $sum: 1 }, latest: { $max: '$timestamp' } } }], options).toArray();
  const samples = await db.collection('dispatch_lines').find({ processingState: { $in: ['POSTED', 'ALREADY_RECORDED'] } }, { projection: { processingState: 1, challanNo: 1, existingDispatch: 1, erpTransactionId: 1, erpTransactions: 1 }, ...options }).limit(3).toArray();
  let source = await readFile(new URL('../src/lib/dispatch-erp-client.js', import.meta.url), 'utf8');
  source = source.replace('import "server-only";', '').replace(/from "(\.\.?\/[^"\n]+)"/g, (_all, spec) => `from ${JSON.stringify(new URL(spec, new URL('../src/lib/dispatch-erp-client.js', import.meta.url)).href)}`);
  const erp = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  const freshErpChecks = [];
  for (const row of samples) {
    const stored = row.existingDispatch || row.erpTransactions?.[0];
    const challanNo = stored?.challanNo || row.challanNo;
    if (!challanNo) { freshErpChecks.push({ lineId: String(row._id), state: row.processingState, checked: false, reason: 'No challan reference' }); continue; }
    try {
      let transactions = await erp.listDispatchTransactions({ challanNo });
      if (!transactions.length) { const single = await erp.getDispatchTransaction(challanNo); if (single) transactions = [single]; }
      const expectedId = row.erpTransactionId ?? stored?.id;
      freshErpChecks.push({ lineId: String(row._id), state: row.processingState, checked: true, expectedId: expectedId ?? null,
        matchingTransactionFound: expectedId != null ? transactions.some(item => String(item.id) === String(expectedId)) : null,
        erpRowsReturned: transactions.length });
    } catch (error) { freshErpChecks.push({ lineId: String(row._id), state: row.processingState, checked: false, error: error.code || error.name }); }
  }
  const result = { checkedAt: new Date().toISOString(), databaseMutations: 0, erpWrites: 0, states, documents, preApril, policy, workers, syncs, postedAudits, freshErpChecks,
    localConfigurationOnly: { writesEnabled: process.env.DISPATCH_WRITE_ENABLED === 'true', companyConfigured: Boolean(process.env.TALLY_COMPANY_NAME), cronConfigured: Boolean(process.env.CRON_SECRET) } };
  await writeFile('reports/dispatch-posting-status-2026-11-11.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} catch (error) { console.error(JSON.stringify({ failure: { name: error.name, message: error.message } })); process.exitCode = 1; }
finally { await client.close(); }
