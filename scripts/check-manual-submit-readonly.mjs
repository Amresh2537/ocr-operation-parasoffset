import './lib/server-runtime.mjs';
import { MongoClient, ObjectId } from 'mongodb';
const api = await import('../src/lib/dispatch-erp-client.js');
const { resolveManualDispatchTarget, manualDispatchPayloads } = await import('../src/lib/dispatch-manual-submit.mjs');
const { dispatchSourceReferences } = await import('../bridge/dispatch-references.mjs');
const id = process.argv[2]; if (!ObjectId.isValid(id)) throw Error('Provide a valid source line ID');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 1, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect();
  const row = await client.db(process.env.MONGODB_DB).collection('dispatch_lines').findOne({ _id: new ObjectId(id) });
  if (!row) throw Error('Source row missing');
  const source = dispatchSourceReferences(row);
  const [entries, orders, transactions] = await Promise.all([
    api.findFmsEntries({ jobNo: source.jobReference, serialNumber: source.serialReference, voucherDate: source.voucherDate }),
    api.listDispatchOrders({ jobCardNo: source.jobReference }), api.listDispatchTransactions({ jobCardNo: source.jobReference }),
  ]);
  const target = resolveManualDispatchTarget(source, entries, orders);
  const balance = await api.readDispatchItemBalance(target);
  const payloads = manualDispatchPayloads(source, row, { attemptId: 'read-only-preview', at: new Date(), createdBy: 'Read-only preview' }, target);
  console.log(JSON.stringify({ readOnly: true, passed: true, voucher: row.voucherNumber, sourceState: row.processingState,
    existingAttempt: row.attemptId || null, target: { job: target.jobNo, serial: target.serialNumber, item: target.itemName, jobCardId: target.jobCardId },
    quantity: source.quantity, balance, existingPhysicalDocuments: transactions.filter(tx => tx.dnNo === row.voucherNumber && Number(tx.effectiveQty) > 0).map(tx => tx.id), payloads }));
} finally { await client.close(); }
