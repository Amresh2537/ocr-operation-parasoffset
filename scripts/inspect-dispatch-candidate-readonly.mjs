import { MongoClient } from 'mongodb';
import { readFile, writeFile } from 'node:fs/promises';
import { normalizeStoredDispatchLine } from '../src/lib/dispatch-source-refresh.mjs';
import { dispatchSourceReferences } from '../bridge/dispatch-references.mjs';
import { evaluateDispatchRules } from '../src/lib/dispatch-rules.mjs';
process.loadEnvFile('.env.local');
const file = new URL('../src/lib/dispatch-erp-client.js', import.meta.url);
let code = await readFile(file, 'utf8');
code = code.replace('import "server-only";', '').replace(/from "(\.\.?\/[^"\n]+)"/g, (_, spec) => `from ${JSON.stringify(new URL(spec, file).href)}`);
const erp = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const names = process.argv.slice(2).length ? process.argv.slice(2) : ['POPL/11/26-27', 'POPL/29/26-27', 'POPL/138/26-27', 'POPL/347/26-27', '432/2026-27'];
  const results = [];
  for (const voucherNumber of names) {
    const rows = await db.collection('dispatch_lines').find({ voucherNumber }, { maxTimeMS: 15000 }).toArray();
    const evaluated = [];
    for (const row of rows) {
      if (['POSTED', 'ALREADY_RECORDED'].includes(row.processingState)) continue;
      const source = dispatchSourceReferences(normalizeStoredDispatchLine(row));
      try {
        const transactions = await erp.listDispatchTransactions({ challanNo: source.challanNo });
        if (!transactions.length) { const single = await erp.getDispatchTransaction(source.challanNo); if (single) transactions.push(single); }
        const lookup = await erp.lookupCandidatesForLine(source);
        const rules = evaluateDispatchRules({ source, ...lookup, transactions, overrides: row.overrides || {}, missingJobInvoiceMode: 'automatic', strictDocument: true });
        const duplicate = await erp.checkDispatchDuplicate({ challanNo: source.challanNo, dnNo: /delivery/i.test(source.voucherTypeName) ? source.voucherNumber : undefined, invoiceNo: /delivery/i.test(source.voucherTypeName) ? undefined : source.voucherNumber });
        evaluated.push({ id: String(row._id), source: Object.fromEntries(['voucherNumber', 'voucherDate', 'voucherTypeName', 'partyName', 'itemName', 'description', 'quantity', 'jobReference', 'serialReference', 'challanNo', 'linkedDnNos'].map(key => [key, source[key]])),
          storedState: row.processingState, storedFlags: row.flags, erpTransactions: transactions, duplicate, rules,
          freshOrders: lookup.orders.map(order => Object.fromEntries(['id', 'jobCardNo', 'itemName', 'orderQty', 'pendingQty', 'status'].map(key => [key, order[key]]))) });
      } catch (error) { evaluated.push({ id: String(row._id), error: { name: error.name, code: error.code, message: error.message } }); }
    }
    results.push({ voucherNumber, evaluated });
    console.log(JSON.stringify({ voucherNumber, evaluated }));
    await writeFile('reports/dispatch-posting-candidate-evidence.json', JSON.stringify({ checkedAt: new Date().toISOString(), erpWrites: 0, databaseMutations: 0, results }, null, 2));
  }
} finally { await client.close(); }
