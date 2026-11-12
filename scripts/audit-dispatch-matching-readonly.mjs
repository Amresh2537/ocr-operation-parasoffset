// Independent dry run. ERP GETs and Mongo reads only; no posting or row updates.
import { MongoClient } from 'mongodb';
import { readFile, writeFile } from 'node:fs/promises';
import { evaluateDispatchRules, normalizeDispatchText } from '../src/lib/dispatch-rules.mjs';
import { normalizeStoredDispatchLine } from '../src/lib/dispatch-source-refresh.mjs';
import { expandDispatchSources } from '../src/lib/dispatch-source-compression.mjs';
import { dispatchSourceReferences } from '../bridge/dispatch-references.mjs';
process.loadEnvFile('.env.local');
const file = new URL('../src/lib/dispatch-erp-client.js', import.meta.url);
const code = (await readFile(file, 'utf8')).replace('import "server-only";', '').replace(/from "(\.\.?\/[^"\n]+)"/g, (_, spec) => `from ${JSON.stringify(new URL(spec, file).href)}`);
const erp = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const fields = ['companyKey', 'voucherGuid', 'voucherNumber', 'voucherTypeName', 'voucherDate', 'partyName', 'itemName', 'description', 'quantity', 'jobReference', 'serialReference', 'challanNo', 'linkedDnNos', 'poNumber', 'flags', 'overrides', 'processingState', 'attemptId', 'erpTransactionId'];
  const rows = await db.collection('dispatch_lines').find({ sourcePresent: true }, { projection: Object.fromEntries(fields.map(field => [field, 1])), maxTimeMS: 15000 }).limit(5001).toArray();
  if (rows.length > 5000) throw Error('Narrow the audit scope before reading more than 5000 source rows.');
  console.log(JSON.stringify({ stage: 'source-summary-loaded', rows: rows.length }));
  const [orders, transactions] = await Promise.all([erp.listDispatchOrders(), erp.listDispatchTransactions()]);
  console.log(JSON.stringify({ stage: 'fresh-erp-ledgers-loaded', orders: orders.length, transactions: transactions.length }));
  const counts = {}, potentialReady = [], missingJobSamples = [], existingCandidates = [];
  let noErpOrderForJob = 0, missingOrZeroQuantity = 0;
  const sources = rows.map(row => dispatchSourceReferences(normalizeStoredDispatchLine(expandDispatchSources(row))));
  for (const source of sources.filter(row => ['REVIEW_REQUIRED', 'READY_TO_POST', 'UNPROCESSED', 'ERROR'].includes(row.processingState))) {
    const job = Number(String(source.jobReference || '').match(/\d+/)?.[0]);
    const jobOrders = orders.filter(order => Number(order.jobCardNo) === job);
    if (job && !jobOrders.length) {
      noErpOrderForJob++;
      if (missingJobSamples.length < 6) missingJobSamples.push({ voucher: source.voucherNumber, job, quantity: source.quantity });
    }
    if (!(Number(source.quantity) > 0)) missingOrZeroQuantity++;
    const related = transactions.filter(tx => normalizeDispatchText(tx.challanNo) === normalizeDispatchText(source.challanNo)
      || normalizeDispatchText(tx.invoiceNo) === normalizeDispatchText(source.voucherNumber) || normalizeDispatchText(tx.dnNo) === normalizeDispatchText(source.voucherNumber));
    const siblings = sources.filter(other => String(other._id) !== String(source._id) && other.companyKey === source.companyKey && other.voucherGuid === source.voucherGuid && Number(other.quantity) === Number(source.quantity));
    const result = evaluateDispatchRules({ source, orders, transactions: related, overrides: source.overrides || {}, strictDocument: true, siblingSources: siblings, missingJobInvoiceMode: 'automatic' });
    counts[result.outcome] = (counts[result.outcome] || 0) + 1;
    const summary = { id: String(source._id), voucher: source.voucherNumber, type: source.voucherTypeName, job: source.jobReference, quantity: source.quantity, flags: result.flags, storedFlags: source.flags, payloads: result.payloads };
    if (result.outcome === 'READY_TO_POST') potentialReady.push(summary);
    if (result.outcome === 'ALREADY_RECORDED') existingCandidates.push({ id: summary.id, voucher: summary.voucher, transactionId: result.existingTransaction?.id });
  }
  const posted = sources.filter(row => row.processingState === 'POSTED').map(row => ({ voucher: row.voucherNumber, id: row.erpTransactionId, existsInFreshErpLedger: transactions.some(tx => String(tx.id) === String(row.erpTransactionId)) }));
  const report = { checkedAt: new Date().toISOString(), databaseMutations: 0, erpWrites: 0, sourceRows: rows.length, erpOrders: orders.length, erpTransactions: transactions.length, noErpOrderForJob, missingOrZeroQuantity, counts, potentialReady, existingCandidates, missingJobSamples, posted,
    limitation: 'Potential matches still require live FMS/serial, local-conflict, linked-DN and duplicate checks. This dry run never authorizes posting.' };
  await writeFile('reports/dispatch-matching-readonly-2026-11-12.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, potentialReady: potentialReady.slice(0, 8), existingCandidates: existingCandidates.slice(0, 8) }, null, 2));
} catch (error) { console.log(JSON.stringify({ failure: error.name, code: error.code || null, status: error.status || null })); process.exitCode = 1; }
finally { await client.close(); }
