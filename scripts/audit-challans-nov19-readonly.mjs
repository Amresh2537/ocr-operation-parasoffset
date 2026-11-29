// Read-only investigation of the user's reported duplicate. Never evaluates,
// posts, edits or removes a transaction, and never initializes Mongo indexes.
import { MongoClient } from 'mongodb';
import { writeFile } from 'node:fs/promises';
import { applicationModule } from '../tests/helpers/phase10-module-loader.mjs';

process.loadEnvFile('.env.local');
const output = '/private/tmp/dispatch-challans-nov19-audit.json';
const report = { checkedAt: new Date().toISOString(), transactions: [], orders: [], lines: [], audits: [], errors: [] };
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000, socketTimeoutMS: 20000 });
const fields = ['id', 'jobCardNo', 'jobCardId', 'dispatchOrderId', 'orderId', 'partyName', 'itemName', 'itemCode',
  'challanNo', 'dnNo', 'invoiceNo', 'dispatchDate', 'dispatchQty', 'effectiveQty', 'dispatchType', 'linkedDnNos',
  'isBillable', 'isAdhoc', 'createdAt', 'updatedAt', 'createdBy', 'createdByName', 'created_by', 'source', 'entrySource', 'remarks', 'notes'];
const pick = (row, keys = fields) => row && Object.fromEntries(keys.filter(key => row[key] !== undefined).map(key => [key, row[key]]));
const refs = /^(?:POPL\/)?(?:1205|1608|1559|2177)(?:\/|$)/i;
const relevant = row => [3418, 3305].includes(Number(row.id)) || ['challanNo', 'dnNo', 'invoiceNo'].some(key => refs.test(String(row[key] || '')));
const capture = async (name, work) => {
  try { return await work(); }
  catch (error) { report.errors.push({ name, error: error.name, code: error.code, status: error.status }); return null; }
};
try {
  const api = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  const primary = await Promise.all([3418, 3305].map(id => capture(`transaction ${id}`, () => api.getDispatchTransactionById(id))));
  report.transactions = primary.filter(Boolean).map(row => ({ ...pick(row), availableFields: Object.keys(row) }));
  const all = await capture('transaction register', () => api.listDispatchTransactions({}, { signal: AbortSignal.timeout(60000) }));
  report.relatedTransactions = (all || []).filter(relevant).map(row => pick(row));
  const orderIds = [...new Set(primary.filter(Boolean).map(row => row.dispatchOrderId ?? row.orderId).filter(Boolean))];
  report.orders = (await Promise.all(orderIds.map(id => capture(`order ${id}`, () => api.getDispatchOrder(id))))).filter(Boolean);
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  const transactionIds = [...new Set([3418, 3305, ...report.relatedTransactions.map(row => Number(row.id))])];
  const ids = [...transactionIds, ...transactionIds.map(String)];
  const names = [...new Set(['1205', '1608', '1559', 'POPL/1205/26-27', 'POPL/1608/26-27', 'POPL/1559/26-27', '2177/2026-27', '2177',
    ...report.relatedTransactions.flatMap(row => [row.challanNo, row.dnNo, row.invoiceNo]).filter(Boolean)])];
  report.lines = await db.collection('dispatch_lines').find({ $or: [
    { erpTransactionId: { $in: ids } }, { 'erpTransactions.id': { $in: ids } }, { 'existingDispatch.id': { $in: ids } },
    { voucherNumber: { $in: names } }, { challanNo: { $in: names } }, { dispatchDocumentNumber: { $in: names } },
  ] }, { maxTimeMS: 10000, projection: {
    companyKey: 1, voucherGuid: 1, voucherNumber: 1, voucherDate: 1, voucherTypeName: 1, itemName: 1, description: 1,
    quantity: 1, jobReference: 1, serialReference: 1, challanNo: 1, dispatchDocumentNumber: 1, linkedDnNos: 1,
    processingState: 1, erpTransactionId: 1, erpTransactions: 1, existingDispatch: 1, proposedPayloads: 1,
    attemptId: 1, postedAt: 1, verifiedAt: 1, evaluatedAt: 1, flags: 1, overrides: 1, postingApproval: 1,
    events: { $slice: -25 },
  } }).limit(100).toArray();
  report.audits = await db.collection('dispatch_audit').find({ $or: [
    { lineId: { $in: report.lines.map(row => row._id) } }, { transactionId: { $in: ids } }, { docNo: { $in: names } },
  ] }, { maxTimeMS: 15000, projection: {
    timestamp: 1, at: 1, lineId: 1, docNo: 1, date: 1, client: 1, ruleResult: 1, outcome: 1,
    transactionId: 1, actor: 1, message: 1, attemptId: 1, apiCall: 1, apiResponse: 1, flags: 1,
  } }).sort({ timestamp: -1 }).limit(500).toArray();
} catch (error) {
  report.errors.push({ name: 'audit', error: error.name, code: error.code });
  process.exitCode = 1;
} finally {
  await client.close();
  await writeFile(output, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output, transactions: report.transactions, related: report.relatedTransactions?.length,
    orders: report.orders.length, lines: report.lines.length, audits: report.audits.length, errors: report.errors }));
}
