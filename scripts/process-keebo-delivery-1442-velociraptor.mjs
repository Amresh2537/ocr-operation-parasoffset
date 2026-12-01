// One delivery only: user requested processing the selected 3,100-unit item.
import './lib/server-runtime.mjs';
import { MongoClient, ObjectId } from 'mongodb';
import { effectiveDispatchSource } from '../src/lib/dispatch-effective-source.mjs';

if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Expected parasoffset database');
const apply = process.argv.includes('--apply');
const client = new MongoClient(process.env.MONGODB_URI, {
  maxPoolSize: 2, serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000,
});
const actor = { type: 'user', userId: 'explicit-user-keebo-1442-velociraptor-2026-12-01' };
try {
  await client.connect();
  const db = client.db('parasoffset');
  const id = new ObjectId('6b0925992818da62b136b7a1');
  let row = await db.collection('dispatch_lines').findOne({ _id: id, voucherNumber: 'POPL/1442/26-27' });
  if (!row) throw Error('Selected delivery item not found');
  const source = effectiveDispatchSource(row);
  if (source.quantity !== 3100 || String(source.jobReference) !== '1457'
    || String(source.serialReference) !== '2801' || String(source.challanNo) !== '2050'
    || row.partyName !== 'Keebo Edutainment Private Limited' || row.voucherTypeName !== 'Delivery Challan'
    || source.linkedDnNos || row.overrides?.quantitySplits?.length) {
    throw Error('Delivery identity, quantity or allocation changed; review required');
  }
  if (apply && !['POSTED', 'ALREADY_RECORDED'].includes(row.processingState)) {
    const { saveDispatchOverride, postDispatchLine, verifyDispatchLine } = await import('../src/lib/dispatch-processing.js');
    if (['POSTING', 'VERIFICATION_REQUIRED'].includes(row.processingState)) {
      row = await verifyDispatchLine(db, id, { actor });
    } else {
      if (row.attemptId || row.erpTransactionId) throw Error('Verify the existing ERP attempt before processing');
      if (!row.overrides?.confirmQuantityException) {
        row = await saveDispatchOverride(db, String(id), {
          version: row.version, confirmQuantityException: true,
          note: 'User requested processing the selected VELOCIRAPTOR delivery on 2026-12-01: all 3100 units against 3000 ordered, including 100 excess, for POPL/1442/26-27, challan 2050, JC 1457, S.No 2801 only.',
        }, actor);
      }
      row = await postDispatchLine(db, String(id), { actor, expectedVersion: row.version, manualPost: true });
    }
  }
  const saved = await db.collection('dispatch_lines').findOne({ _id: id });
  console.log(JSON.stringify({ apply, delivery: saved.voucherNumber,
    quantity: effectiveDispatchSource(saved).quantity, state: saved.processingState,
    approved: saved.overrides?.confirmQuantityException, transactionId: saved.erpTransactionId,
    verifiedAt: saved.verifiedAt, flags: saved.flags, capacityAudit: saved.postingRuleAudit }));
  if (apply && !['POSTED', 'ALREADY_RECORDED'].includes(saved.processingState)) process.exitCode = 1;
} finally { await client.close(); }
