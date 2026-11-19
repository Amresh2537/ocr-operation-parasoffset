import './lib/server-runtime.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { MongoClient, BSON } from 'mongodb';
const { listDispatchOrders, listDispatchTransactions } = await import('../src/lib/dispatch-erp-client.js');
const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected database');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect(); const db = client.db('parasoffset');
  const numbers = ['812/2026-27', 'POPL/345/26-27', 'POPL/395/26-27'];
  const [rows, documents, orderMatches, transactionMatches] = await Promise.all([
    db.collection('dispatch_lines').find({ companyKey, voucherNumber: { $in: numbers } }).toArray(),
    db.collection('dispatch_documents').find({ companyKey, voucherNumber: { $in: numbers } }).toArray(),
    listDispatchOrders({ jobCardNo: '29' }), listDispatchTransactions({ jobCardNo: '29' }),
  ]);
  const orders = orderMatches.filter(order => Number(order.jobCardNo) === 29);
  const transactions = transactionMatches.filter(tx => Number(tx.jobCardNo) === 29);
  const invoice = transactions.filter(tx => tx.invoiceNo === numbers[0]);
  const dn345 = transactions.filter(tx => tx.dnNo === numbers[1]);
  const dn395 = transactions.filter(tx => tx.dnNo === numbers[2]);
  const dir = 'backups/invoice812-20261119'; await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/inspection.ejson`, BSON.EJSON.stringify({ at: new Date(), rows, documents, orders, invoice, dn345, dn395 }, null, 2), { mode: 0o600 });
  const keys = ['_id', 'voucherNumber', 'voucherDate', 'sourceLineIndex', 'itemName', 'description', 'quantity', 'quantityRole', 'rate', 'amount', 'challanNo', 'linkedDnNos', 'jobReference', 'processingState', 'erpTransactionId', 'flags'];
  console.log(JSON.stringify({ rows: rows.map(row => Object.fromEntries(keys.map(key => [key, row[key]]))), orders, invoice, dn345, dn395 }));
} finally { await client.close(); }
