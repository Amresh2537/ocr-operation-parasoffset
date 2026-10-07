import { MongoClient } from 'mongodb';
process.loadEnvFile('.env.local');
const result = { checkedAt: new Date().toISOString(), scope: 'Read-only Mongo find and ERP GET; no writes' };
const fields = ['fileName','page','sourceRow','jobName','jobNumber','jobCardNumber','selectedOperationId','actualMachineId','sourceMachineName','quantity','status','reviewed','acceptedWarnings','acceptedSaveWarnings','lastValidationError','lastValidationAt','updatedAt','warningAcceptedAt','machineSelectionReview'];
let rows = [];
if (process.env.MONGODB_URI) {
 const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
 try {
  await client.connect();
  rows = await client.db(process.env.MONGODB_DB || 'paras_pdf_extraction').collection('entries').find({ page: 8, quantity: 1530, fileName: /post[ _-]*press/i }, { projection: Object.fromEntries(fields.map(key => [key, 1])) }).toArray();
  result.rows = rows.map(row => ({ id: String(row._id), ...Object.fromEntries(fields.filter(key => key in row).map(key => [key, row[key]])) }));
 } catch { result.rows = 'unverified: database read unavailable'; }
 finally { await client.close(); }
} else result.rows = 'unverified: database credential unavailable';
const key = process.env.ERP_SCHEDULE_API_KEY;
const base = (process.env.ERP_BASE_URL || 'https://parasfms.replit.app').replace(/\/$/, '');
async function read(path) {
 const response = await fetch(base + path, { method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${key}` }, redirect: 'manual', signal: AbortSignal.timeout(20000) });
 if (response.status !== 200) throw new Error('read');
 return response.json();
}
const quantities = row => Object.fromEntries(Object.entries(row || {}).filter(([key, value]) => /qty|quantity|planned|completed|pending/i.test(key) && (typeof value === 'number' || typeof value === 'string' || value == null)));
if (key) {
 try {
  const operations = await read('/api/schedule/operations?status=all&jobCardNumber=779');
  if (!Array.isArray(operations)) throw new Error('shape');
  const selectedIds = new Set(rows.map(row => Number(row.selectedOperationId)));
  const selected = operations.filter(op => /die\s*cutting/i.test(op.operationName || '') || selectedIds.has(Number(op.operationKey || op.operationId)));
  result.operations = selected.map(op => ({ operationKey: op.operationKey || op.operationId, operationName: op.operationName, jobCardNumber: op.jobCardNumber, jobName: op.jobName, component: op.component, machineId: op.machineId, machineName: op.machineName, unit: op.unit, status: op.status, ...quantities(op) }));
  result.details = [];
  for (const op of selected) {
   const operationId = Number(op.operationKey || op.operationId);
   if (!Number.isSafeInteger(operationId) || operationId <= 0) continue;
   const detail = await read(`/api/schedule/operations/${operationId}`);
   const completions = Array.isArray(detail.completions) ? detail.completions : [];
   result.details.push({ operationId, detailKeys: Object.keys(detail), ...quantities(detail), operation: detail.operation ? quantities(detail.operation) : undefined, completionCount: completions.length, completedQtySum: completions.reduce((sum, entry) => sum + Number(entry.completedQty || 0), 0), completions: completions.map(entry => ({ id: entry.id, completedQty: entry.completedQty, workDate: entry.workDate, actualMachineId: entry.actualMachineId })) });
  }
 } catch { result.erp = 'unverified: ERP inventory/detail read unavailable'; }
} else result.erp = 'unverified: ERP read credential unavailable';
console.log(JSON.stringify(result, null, 2));
