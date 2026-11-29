// Read-only evidence for a selected voucher's quantity, overrides and ERP orders.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { gunzipSync } from 'node:zlib';
import { effectiveDispatchSource } from '../src/lib/dispatch-effective-source.mjs';
const { lookupCandidatesForLine, listDispatchTransactions } = await import('../src/lib/dispatch-erp-client.js');
const voucherNumber = process.argv[2];
const serialNumber = process.argv[3];
if (!voucherNumber || process.env.MONGODB_DB !== 'parasoffset') throw Error('Voucher number and parasoffset database required');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 1, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect();
  const rows = await client.db('parasoffset').collection('dispatch_lines').find({ voucherNumber, ...(serialNumber ? { serialReference: serialNumber } : {}) }, { maxTimeMS: 10000 }).limit(30).toArray();
  for (const row of rows) {
    const source = effectiveDispatchSource(row);
    const lookup = await lookupCandidatesForLine(row);
    const [transactions, related] = await Promise.all([
      listDispatchTransactions({ jobCardNo: row.jobReference }),
      client.db('parasoffset').collection('dispatch_lines').find({ jobReference: row.jobReference, serialReference: row.serialReference },
        { projection: { voucherNumber: 1, voucherTypeName: 1, voucherDate: 1, quantity: 1, challanNo: 1, linkedDnNos: 1, processingState: 1, erpTransactionId: 1, overrides: 1 }, maxTimeMS: 10000 }).limit(40).toArray(),
    ]);
    const savedSource = await client.db('parasoffset').collection('tally_sheet_sources').findOne({ voucherNumber, voucherDate: row.voucherDate });
    const payloadBytes = savedSource?.payloadGzip;
    const savedPayload = payloadBytes ? JSON.parse(gunzipSync(Buffer.isBuffer(payloadBytes) ? payloadBytes : Buffer.from(payloadBytes.value()), { maxOutputLength: 8 * 1024 * 1024 }).toString('utf8')) : null;
    console.log(JSON.stringify({ id: String(row._id), voucherNumber, quantity: row.quantity, originalQuantity: row.originalQuantity,
      effectiveQuantity: source.quantity, overrides: row.overrides, state: row.processingState, version: row.version,
      job: row.jobReference, serial: row.serialReference, flags: row.flags, erpTransactionId: row.erpTransactionId,
      orders: lookup.orders.filter(order => Number(order.jobCardNo) === Number(row.jobReference)), fmsItems: lookup.jobEntries.filter(entry => Number(entry.serialNumber) === Number(row.serialReference)),
      transactions: transactions.filter(tx => Number(tx.jobCardNo) === Number(row.jobReference)
        && (Number(tx.dispatchQty) === Number(row.quantity) || tx.invoiceNo === voucherNumber || lookup.jobEntries.some(entry => Number(entry.serialNumber) === Number(row.serialReference) && entry.itemName === tx.itemName))),
      related, sourceEvidence: { description: row.description, linkedDnNos: row.linkedDnNos, invoiceContext: row.invoiceContext,
        sheetVoucher: savedPayload?.voucher, sheetItems: savedPayload?.tables?.Items?.filter(item => item.SerialReferences === row.serialReference) }, databaseMutations: 0, erpWrites: 0 }));
  }
} finally { await client.close(); }
