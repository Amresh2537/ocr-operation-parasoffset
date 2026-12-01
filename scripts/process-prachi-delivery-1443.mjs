import './lib/server-runtime.mjs';
import { MongoClient, ObjectId } from 'mongodb';
import { effectiveDispatchSource } from '../src/lib/dispatch-effective-source.mjs';

if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Expected parasoffset database');
const apply = process.argv.includes('--apply');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 4, serverSelectionTimeoutMS: 10000 });
const actor = { type: 'user', userId: 'explicit-user-prachi-1443-2026-12-01' };
const selected = [['6b09259a2818da62b136b7bd', '2965'], ['6b09259a2818da62b136b7c0', '2964']];
try {
  await client.connect();
  const db = client.db('parasoffset');
  const { evaluateDispatchLine, saveDispatchOverride, postDispatchLine, verifyDispatchLine } = await import('../src/lib/dispatch-processing.js');
  const approved = [];
  for (const [id, serial] of selected) {
    let row = await db.collection('dispatch_lines').findOne({ _id: new ObjectId(id), voucherNumber: 'POPL/1443/26-27' });
    if (!row) throw Error('Selected delivery item not found');
    const source = effectiveDispatchSource(row);
    if (source.quantity !== 10477 || String(source.jobReference) !== '1552'
      || String(source.serialReference) !== serial || String(source.challanNo) !== '2103'
      || row.partyName !== 'PRACHI (INDIA) PRIVATE LIMITED(DELHI)' || row.voucherTypeName !== 'Delivery Challan'
      || source.linkedDnNos || row.overrides?.quantitySplits?.length) throw Error('Selected delivery identity or allocation changed');
    if (apply && !['POSTED', 'ALREADY_RECORDED'].includes(row.processingState)) {
      if (['POSTING', 'VERIFICATION_REQUIRED'].includes(row.processingState)) {
        row = await verifyDispatchLine(db, row._id, { actor });
      } else {
        if (row.attemptId || row.erpTransactionId) throw Error('Verify the existing ERP attempt first');
        row = await evaluateDispatchLine(db, row._id, { actor, autoPost: false, strictDocument: true });
        if (!['POSTED', 'ALREADY_RECORDED', 'READY_TO_POST'].includes(row.processingState)) {
          const blocks = (row.flags || []).filter(flag => ['block', 'technical'].includes(flag.severity));
          if (!blocks.length || blocks.some(flag => !['qty_exceeds_order', 'qty_exceeds_pending'].includes(flag.code))) {
            throw Error(JSON.stringify({ serial, state: row.processingState, blocks }));
          }
          row = await saveDispatchOverride(db, String(row._id), {
            version: row.version, quantitySplits: [], confirmQuantityException: true,
            note: `User confirmed Prachi Delhi and ERP Prachi are the same buyer and approved all 10477 copies against 10400 ordered (77 excess) for this item only, JC 1552 / S.No ${serial}, delivery POPL/1443/26-27, challan 2103, on 2026-12-01.`,
          }, actor);
        }
      }
    }
    approved.push(row);
    console.log(JSON.stringify({ phase: 'reviewed', serial, state: row.processingState, flags: row.flags }));
  }
  if (apply) {
    for (const row of approved) {
      const current = await db.collection('dispatch_lines').findOne({ _id: row._id });
      if (current.processingState === 'READY_TO_POST') await postDispatchLine(db, String(current._id), {
        actor, expectedVersion: current.version, manualPost: true,
      });
    }
  }
  const results = await db.collection('dispatch_lines').find({ _id: { $in: selected.map(([id]) => new ObjectId(id)) } }, {
    projection: { voucherNumber: 1, serialReference: 1, quantity: 1, processingState: 1, erpTransactionId: 1, verifiedAt: 1, flags: 1, postingRuleAudit: 1 },
  }).toArray();
  console.log(JSON.stringify({ apply, results }));
  if (apply && results.some(row => !['POSTED', 'ALREADY_RECORDED'].includes(row.processingState))) process.exitCode = 1;
} finally { await client.close(); }
