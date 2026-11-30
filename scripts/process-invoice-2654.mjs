// One-time, explicit user approval for invoice 2654; use the normal audited save flow.
import './lib/server-runtime.mjs';
import { MongoClient, ObjectId } from 'mongodb';
import { effectiveDispatchSource } from '../src/lib/dispatch-effective-source.mjs';

if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Expected parasoffset database');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 10000 });
const actor = { type: 'user', userId: 'explicit-user-invoice-2654-2026-11-30' };
try {
  await client.connect();
  const db = client.db('parasoffset');
  let row = await db.collection('dispatch_lines').findOne({ _id: new ObjectId('6b0561b9de42aecce9dae7b7'), voucherNumber: '2654/2026-27' });
  if (!row) throw Error('Selected invoice line not found');
  const source = effectiveDispatchSource(row);
  if (source.quantity !== 26400 || String(source.jobReference) !== '1049' || String(source.serialReference) !== '2190'
    || row.overrides?.values?.orderId !== 1833 || row.partyName !== 'Placero International Private Limited')
    throw Error('Invoice quantity, buyer or allocation changed; review required');
  if (!['POSTED', 'ALREADY_RECORDED'].includes(row.processingState)) {
    const { saveDispatchOverride, postDispatchLine } = await import('../src/lib/dispatch-processing.js');
    if (!row.overrides?.confirmQuantityException) {
      row = await saveDispatchOverride(db, String(row._id), { version: row.version,
        confirmQuantityException: true, quantitySplits: row.overrides?.quantitySplits || [],
        note: 'User explicitly reviewed invoice 2654 on 2026-11-30 and approved the actual dispatched quantity 26400 above ERP pending 23704 on order 1833. Retain the full physical quantity.' }, actor);
    }
    if (row.processingState === 'READY_TO_POST') row = await postDispatchLine(db, String(row._id), {
      actor, expectedVersion: row.version, manualPost: true });
  }
  const saved = await db.collection('dispatch_lines').findOne({ _id: row._id });
  console.log(JSON.stringify({ invoice: saved.voucherNumber, quantity: effectiveDispatchSource(saved).quantity,
    state: saved.processingState, approved: saved.overrides?.confirmQuantityException,
    transactionId: saved.erpTransactionId, verifiedAt: saved.verifiedAt,
    flags: saved.flags, capacityAudit: saved.postingRuleAudit }));
} finally { await client.close(); }
