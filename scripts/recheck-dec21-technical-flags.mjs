import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { writeFile } from 'node:fs/promises';
const { evaluateDispatchLine } = await import('../src/lib/dispatch-processing.js');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000, maxPoolSize: 3 });
const actor = { type: 'mcp', userId: 'codex-explicit-technical-recheck-2026-12-21', displayName: 'User-requested technical flag recheck; no ERP writes' };
const report = { startedAt: new Date(), erpWrites: 0, statusRefresh: true, results: [] };
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (db.databaseName !== 'parasoffset' || !companyKey) throw Error('Unexpected company/database');
  const scope = { companyKey, sourcePresent: true,
    processingState: { $in: ['UNPROCESSED', 'ERROR', 'REVIEW_REQUIRED', 'READY_TO_POST'] }, 'flags.severity': 'technical' };
  const rows = await db.collection('dispatch_lines').find(scope, { maxTimeMS: 15000 }).limit(31).toArray();
  if (rows.length > 30) throw Error('Unexpected technical recheck scope');
  report.before = rows.map(row => ({ id: String(row._id), voucher: row.voucherNumber, state: row.processingState, flags: row.flags }));
  for (let offset = 0; offset < rows.length; offset += 2) {
    await Promise.all(rows.slice(offset, offset + 2).map(async original => {
      const result = { id: String(original._id), voucher: original.voucherNumber };
      try {
        if (original.attemptId || original.erpTransactionId) throw Error('Existing ERP write identity: verification required; no re-evaluation.');
        const row = await evaluateDispatchLine(db, original._id, { actor, autoPost: false, strictDocument: true });
        result.state = row.processingState;
        result.technical = (row.flags || []).filter(flag => flag.severity === 'technical');
        result.blockers = (row.flags || []).filter(flag => flag.severity === 'block');
      } catch (error) { result.error = error.message; }
      report.results.push(result);
      console.log(JSON.stringify(result));
    }));
    await writeFile('reports/dispatch-technical-recheck-2026-12-21.json', JSON.stringify(report, null, 2));
  }
  report.remainingTechnical = await db.collection('dispatch_lines').find(scope, { projection: { voucherNumber: 1, flags: 1 }, maxTimeMS: 15000 }).toArray();
  report.errorCount = await db.collection('dispatch_lines').countDocuments({ companyKey, sourcePresent: true, processingState: 'ERROR' });
  report.worker = await db.collection('dispatch_settings').findOne({ _id: 'automatic-worker' }, { projection: { pid: 1, status: 1, heartbeatAt: 1, lastError: 1 } });
  report.finishedAt = new Date();
  await writeFile('reports/dispatch-technical-recheck-2026-12-21.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ finished: true, checked: report.results.length, remainingTechnical: report.remainingTechnical.length,
    errorCount: report.errorCount, worker: report.worker }));
} finally { await client.close(); }
