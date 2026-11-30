// Explicit user approval: full 3043 units, including 43 excess, for this item only.
import './lib/server-runtime.mjs';
import { MongoClient, ObjectId } from 'mongodb';
import { effectiveDispatchSource } from '../src/lib/dispatch-effective-source.mjs';

if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Expected parasoffset database');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 2, serverSelectionTimeoutMS: 10000 });
const actor = { type: 'user', userId: 'explicit-user-keebo-1442-2026-11-30' };
try {
  await client.connect();
  const db = client.db('parasoffset');
  let row = await db.collection('dispatch_lines').findOne({ _id: new ObjectId('6b0925992818da62b136b79c'), voucherNumber: 'POPL/1442/26-27' });
  if (!row) throw Error('Selected delivery item not found');
  const source = effectiveDispatchSource(row);
  if (source.quantity !== 3043 || String(source.jobReference) !== '1457' || String(source.serialReference) !== '2798'
    || row.partyName !== 'Keebo Edutainment Private Limited' || row.voucherTypeName !== 'Delivery Challan')
    throw Error('Delivery quantity, buyer or allocation changed; review required');
  if (!['POSTED', 'ALREADY_RECORDED'].includes(row.processingState)) {
    const { saveDispatchOverride, postDispatchLine } = await import('../src/lib/dispatch-processing.js');
    if (!row.overrides?.confirmQuantityException || source.linkedDnNos) {
      if (source.linkedDnNos && source.linkedDnNos !== row.voucherNumber) throw Error('Unexpected linked delivery; review required');
      row = await saveDispatchOverride(db, String(row._id), { version: row.version, values: { linkedDnNos: '' },
        confirmQuantityException: true, quantitySplits: row.overrides?.quantitySplits || [],
        note: 'User explicitly approved all 3043 STEGOSAURUS units against 3000 ordered (43 excess) on 2026-11-30. Remove the mistaken self-reference; own delivery number POPL/1442/26-27 was already captured.' }, actor);
    }
    if (row.processingState === 'READY_TO_POST') row = await postDispatchLine(db, String(row._id), {
      actor, expectedVersion: row.version, manualPost: true });
  }
  const saved = await db.collection('dispatch_lines').findOne({ _id: row._id });
  console.log(JSON.stringify({ delivery: saved.voucherNumber, quantity: effectiveDispatchSource(saved).quantity,
    state: saved.processingState, approved: saved.overrides?.confirmQuantityException,
    transactionId: saved.erpTransactionId, verifiedAt: saved.verifiedAt,
    flags: saved.flags, capacityAudit: saved.postingRuleAudit }));
} finally { await client.close(); }
