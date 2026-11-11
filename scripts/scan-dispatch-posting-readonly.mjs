// Fresh ERP order inventory + small source fields; never posts or changes Mongo.
import { MongoClient } from 'mongodb';
import { readFile, writeFile } from 'node:fs/promises';
import { evaluateDispatchRules, normalizeDispatchText } from '../src/lib/dispatch-rules.mjs';
process.loadEnvFile('.env.local');
const file = new URL('../src/lib/dispatch-erp-client.js', import.meta.url);
let code = await readFile(file, 'utf8');
code = code.replace('import "server-only";', '').replace(/from "(\.\.?\/[^"\n]+)"/g, (_, spec) => `from ${JSON.stringify(new URL(spec, file).href)}`);
const erp = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 15000, socketTimeoutMS: 30000 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const company = String(process.env.TALLY_COMPANY_NAME || '').trim().toLocaleLowerCase('en-IN').replace(/\s+/g, ' ');
  const fields = ['companyKey', 'voucherGuid', 'voucherNumber', 'voucherTypeName', 'voucherDate', 'partyName', 'itemName',
    'description', 'quantity', 'jobReference', 'serialReference', 'challanNo', 'linkedDnNos', 'poNumber', 'flags', 'overrides', 'processingState', 'attemptId'];
  const rows = await db.collection('dispatch_lines').find({ companyKey: company, sourcePresent: true,
    voucherDate: { $gte: '2026-04-01' }, processingState: { $in: ['UNPROCESSED', 'READY_TO_POST', 'REVIEW_REQUIRED', 'ERROR'] } },
  { projection: Object.fromEntries(fields.map(field => [field, 1])), maxTimeMS: 15000 }).toArray();
  console.log(JSON.stringify({ stage: 'source_loaded', rows: rows.length }));
  const orders = await erp.listDispatchOrders();
  console.log(JSON.stringify({ stage: 'fresh_orders_loaded', orders: orders.length }));
  const ready = [], exactTitles = [], classifications = {};
  for (const row of rows) {
    if (!(Number(row.quantity) > 0) || row.attemptId) continue;
    const job = Number(String(row.overrides?.values?.jobCardNo || row.jobReference || '').match(/\d+/)?.[0]);
    const candidates = job ? orders.filter(order => Number(order.jobCardNo) === job) : orders;
    const result = evaluateDispatchRules({ source: row, orders: candidates, overrides: row.overrides || {},
      strictDocument: true, missingJobInvoiceMode: 'automatic' });
    classifications[result.outcome] = (classifications[result.outcome] || 0) + 1;
    const summary = { id: String(row._id), voucher: row.voucherNumber, guid: row.voucherGuid, type: row.voucherTypeName,
      party: row.partyName, item: row.itemName, description: row.description, quantity: row.quantity, job: row.jobReference,
      serial: row.serialReference, challan: row.challanNo, linkedDnNos: row.linkedDnNos,
      storedFlags: row.flags?.map(flag => ({ code: flag.code, severity: flag.severity })),
      outcome: result.outcome, flags: result.flags, payloads: result.payloads };
    if (result.outcome === 'READY_TO_POST') ready.push(summary);
    const titles = [row.itemName, ...String(row.description || '').split(/\r?\n/)].map(normalizeDispatchText).filter(Boolean);
    const matches = candidates.filter(order => titles.includes(normalizeDispatchText(order.itemName)) && Number(order.pendingQty) >= Number(row.quantity));
    if (matches.length) exactTitles.push({ ...summary, matches: matches.map(order => ({ id: order.id, job: order.jobCardNo,
      item: order.itemName, party: order.partyName, pending: order.pendingQty })) });
  }
  const report = { checkedAt: new Date().toISOString(), erpWrites: 0, databaseMutations: 0, rows: rows.length,
    freshOrderCount: orders.length, classifications, ready, exactTitles };
  await writeFile('reports/dispatch-fresh-posting-scan-2026-11-11.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, exactTitles: exactTitles.length, ready: ready.map(row => ({ voucher: row.voucher, id: row.id, flags: row.storedFlags })) }, null, 2));
} finally { await client.close(); }
