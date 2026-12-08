// Scoped source/ERP evidence only. Never evaluates, approves or writes records.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { dispatchSourceReferences } from '../bridge/dispatch-references.mjs';
import { expandDispatchSources } from '../src/lib/dispatch-source-compression.mjs';
import { planLinkedInvoiceFamily } from '../src/lib/dispatch-linked-family.mjs';
const { findFmsEntries, listDispatchOrders, listDispatchTransactions } = await import('../src/lib/dispatch-erp-client.js');

const [jobNo, serialNumber, invoiceNumber, ...notes] = process.argv.slice(2);
if (!/^\d+$/.test(jobNo || '') || !/^\d+$/.test(serialNumber || '') || !invoiceNumber || !notes.length) throw Error('Provide JOB, S.No, invoice number and delivery-note numbers.');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000, socketTimeoutMS: 30000 });
const fields = ['voucherNumber','voucherGuid','voucherTypeName','voucherDate','companyKey','partyName','itemName','description','quantity','rate','amount','unit','jobReference','serialReference','challanNo','linkedDnNos','processingState','sourcePresent','version','quantityRole','invoiceBilling','invoiceContext','flags','proposedPayloads','existingDispatch','erpTransactionId','erpTransactions','attemptId','manualSubmission','pairedWrite'];
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'paras_pdf_extraction');
  const rows = await db.collection('dispatch_lines').find({ voucherNumber: { $in: [invoiceNumber, ...notes] } }, { maxTimeMS: 15000 }).toArray();
  const sources = rows.map(raw => {
    const row = dispatchSourceReferences(expandDispatchSources(raw));
    return { id: String(row._id), ...Object.fromEntries(fields.map(field => [field, row[field]])) };
  });
  const date = sources.find(row => row.voucherNumber === invoiceNumber)?.voucherDate || '2026-12-08';
  const [entries, orders, transactions] = await Promise.all([
    findFmsEntries({ jobNo, serialNumber, voucherDate: date }), listDispatchOrders({ jobCardNo: jobNo }), listDispatchTransactions({ jobCardNo: jobNo }),
  ]);
  const invoiceRows = rows.filter(row => row.voucherNumber === invoiceNumber).map(expandDispatchSources);
  const deliveryRows = rows.filter(row => notes.includes(row.voucherNumber)).map(expandDispatchSources);
  const search = String(invoiceRows[0]?.description || '').split(/\r?\n/)[0];
  const automaticEntries = await findFmsEntries({ itemName: search, partyName: invoiceRows[0]?.partyName, voucherDate: date });
  console.log(JSON.stringify({ sources, fmsItems: entries.filter(entry => Number(entry.jobNo) === Number(jobNo) && Number(entry.serialNumber) === Number(serialNumber)), orders, transactions,
    automaticFamilyPlan: planLinkedInvoiceFamily(invoiceRows, deliveryRows, automaticEntries), databaseMutations: 0, erpWrites: 0 }));
} finally { await client.close(); }
