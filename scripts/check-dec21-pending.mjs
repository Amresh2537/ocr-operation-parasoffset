import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { writeFile } from 'node:fs/promises';
const { evaluateDispatchLine, verifyDispatchLine } = await import('../src/lib/dispatch-processing.js');
const api = await import('../src/lib/dispatch-erp-client.js');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000, maxPoolSize: 3 });
const actor = { type: 'mcp', userId: 'codex-explicit-pending-check-2026-12-21', displayName: 'Codex executing user-requested verification; no ERP writes' };
const report = { startedAt: new Date(), erpWrites: 0, statusRefresh: true, results: [] };
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (db.databaseName !== 'parasoffset' || !companyKey) throw Error('Unexpected company/database');
  const rows = await db.collection('dispatch_lines').find({ companyKey, processingState: { $in: ['ERROR', 'VERIFICATION_REQUIRED'] } }, { maxTimeMS: 15000 }).toArray();
  if (rows.length > 30) throw Error('Pending scope changed; inspect before continuing.');
  report.before = rows.map(row => ({ id: String(row._id), voucher: row.voucherNumber, state: row.processingState, version: row.version }));
  for (let offset = 0; offset < rows.length; offset += 2) {
    await Promise.all(rows.slice(offset, offset + 2).map(async original => {
      const result = { id: String(original._id), voucher: original.voucherNumber, before: original.processingState };
      try {
        let row;
        if (original.processingState === 'VERIFICATION_REQUIRED')
          row = await verifyDispatchLine(db, original._id, { actor });
        else if (!original.attemptId && !original.erpTransactionId)
          row = await evaluateDispatchLine(db, original._id, { actor, autoPost: false, strictDocument: true });
        else throw Error('An existing write identity requires verification, not re-evaluation.');
        result.after = row.processingState;
        result.transactionId = row.erpTransactionId;
        result.lastVerificationAt = row.lastVerificationAt;
        result.reason = row.lastTechnicalError || row.flags?.filter(flag => ['block', 'technical'].includes(flag.severity)).map(flag => flag.reason).join(' ') || '';
        if (original.pairedWrite) {
          result.pairedReadback = [];
          for (const plan of original.pairedWrite.plans || []) {
            const tx = await api.getDispatchTransactionById(plan.transactionId);
            result.pairedReadback.push(tx && Object.fromEntries(['id', 'invoiceNo', 'dnNo', 'dispatchType', 'dispatchQty', 'effectiveQty', 'isBillable', 'rate', 'jobValue'].map(key => [key, tx[key]])));
          }
        } else if (original.processingState === 'VERIFICATION_REQUIRED' && row.processingState !== 'POSTED') {
          const txs = await api.listDispatchTransactions({ invoiceNo: original.voucherNumber });
          result.invoiceCandidates = txs.map(tx => Object.fromEntries(['id', 'invoiceNo', 'dnNo', 'challanNo', 'dispatchType', 'jobCardNo', 'itemName', 'dispatchQty', 'effectiveQty', 'dispatchDate', 'isBillable'].map(key => [key, tx[key]])));
          result.expected = (original.writePayloads || []).map(payload => Object.fromEntries(['invoiceNo', 'challanNo', 'jobCardNo', 'itemName', 'dispatchQty', 'effectiveQty', 'dispatchDate'].map(key => [key, payload[key]])));
        }
      } catch (error) { result.error = error.message; }
      report.results.push(result);
      console.log(JSON.stringify(result));
      await writeFile('reports/dispatch-pending-recheck-2026-12-21.json', JSON.stringify(report, null, 2));
    }));
  }
  report.finalStates = await db.collection('dispatch_lines').aggregate([{ $match: { companyKey, processingState: { $in: ['ERROR', 'VERIFICATION_REQUIRED'] } } },
    { $group: { _id: '$processingState', count: { $sum: 1 } } }], { maxTimeMS: 15000 }).toArray();
  report.finishedAt = new Date();
  await writeFile('reports/dispatch-pending-recheck-2026-12-21.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ finished: true, finalStates: report.finalStates }));
} finally { await client.close(); }
