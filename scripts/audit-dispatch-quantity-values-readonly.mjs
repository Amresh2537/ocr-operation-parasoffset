// Read-only comparison of the video example and application-owned ERP writes.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { mkdir, writeFile } from 'node:fs/promises';
const { getDispatchTransactionById, getDispatchOrder, listDispatchTransactions } = await import('../src/lib/dispatch-erp-client.js');
const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
if (process.env.MONGODB_DB !== 'parasoffset' || !companyKey) throw Error('Expected company and database.');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 10000 });
const report = { checkedAt: new Date(), databaseWrites: 0, erpWrites: 0, example: {}, scan: null };
const pick = (row, fields) => row && Object.fromEntries(fields.filter(field => row[field] !== undefined).map(field => [field, row[field]]));
const txFields = ['id', 'challanNo', 'jobCardNo', 'jobCardId', 'dispatchOrderId', 'partyName', 'itemName', 'orderQty', 'dispatchQty',
  'effectiveQty', 'rate', 'jobValue', 'dispatchType', 'invoiceNo', 'dnNo', 'challanStatus', 'createdBy', 'createdByName', 'createdAt', 'remarks'];
try {
  const [, transaction, order] = await Promise.all([client.connect(), getDispatchTransactionById(3717), getDispatchOrder(1600)]);
  const db = client.db('parasoffset');
  const lines = await db.collection('dispatch_lines').find({ companyKey, voucherNumber: '2656/2026-27' }, { maxTimeMS: 10000 }).toArray();
  const audits = await db.collection('dispatch_audit').find({ companyKey, docNo: '2656/2026-27' }, { maxTimeMS: 10000,
    projection: { at: 1, timestamp: 1, outcome: 1, transactionId: 1, actor: 1, apiCall: 1, apiResponse: 1, extractedFields: 1, message: 1, attemptId: 1 } }).sort({ at: -1 }).limit(20).toArray();
  report.example = { transaction: pick(transaction, txFields), order: pick(order, ['id', 'jobCardNo', 'jobCardId', 'partyName', 'itemName', 'orderQty', 'pendingQty']),
    lines: lines.map(row => pick(row, ['_id', 'voucherNumber', 'voucherDate', 'partyName', 'description', 'quantity', 'rate', 'amount',
      'processingState', 'erpTransactionId', 'proposedPayloads', 'writePayloads', 'overrides', 'invoiceBilling', 'invoiceContext'])), audits };
  console.log(JSON.stringify({ stage: 'example', transaction: report.example.transaction, lines: report.example.lines,
    postings: audits.filter(row => row.outcome === 'POSTED').map(row => pick(row, ['at', 'actor', 'apiCall', 'attemptId'])) }));
  if (process.argv.includes('--scan')) {
    const postings = await db.collection('dispatch_audit').find({ companyKey, outcome: 'POSTED', transactionId: { $ne: null } },
      { projection: { transactionId: 1, docNo: 1, lineId: 1, at: 1 }, maxTimeMS: 10000 }).limit(5001).toArray();
    if (postings.length > 5000) throw Error('Audit scope exceeds 5000 postings; narrow the scan.');
    const ids = new Set(postings.map(row => Number(row.transactionId)));
    const ledger = await listDispatchTransactions({}, { signal: AbortSignal.timeout(60000) });
    const owned = ledger.filter(row => ids.has(Number(row.id)));
    report.scan = { postingAudits: postings.length, uniqueOwnedIds: ids.size, verifiedOwnedRows: owned.length,
      missingOwnedIds: [...ids].filter(id => !owned.some(row => Number(row.id) === id)),
      physicalQuantityProblems: owned.filter(row => ['Invoice', 'Delivery Note'].includes(row.dispatchType)
        && (!(Number(row.dispatchQty) > 0) || row.effectiveQty == null || Number(row.effectiveQty) !== Number(row.dispatchQty))).map(row => pick(row, txFields)),
      invoiceValueCandidates: owned.filter(row => row.dispatchType === 'Invoice' && row.invoiceNo && !(Number(row.jobValue) > 0)).map(row => pick(row, txFields)),
      unmapped: owned.filter(row => row.challanStatus === 'Unmapped').map(row => pick(row, txFields)) };
    console.log(JSON.stringify({ stage: 'scan', ...report.scan }));
  }
  await mkdir('reports/video-dispatch-audit-2026-11-30', { recursive: true });
  await writeFile('reports/video-dispatch-audit-2026-11-30/evidence.json', JSON.stringify(report, null, 2));
} finally { await client.close(); }
