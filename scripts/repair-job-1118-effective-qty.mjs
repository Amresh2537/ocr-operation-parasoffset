import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { writeFile } from 'node:fs/promises';
const { getDispatchOrder, listDispatchTransactions, patchDispatchTransaction } = await import('../src/lib/dispatch-erp-client.js');
const apply = process.argv.includes('--apply');
const expected = new Map([[3523, { qty: 1200, order: 1942, dn: 'POPL/1236/26-27' }], [3524, { qty: 840, order: 1942, dn: 'POPL/1273/26-27' }], [3525, { qty: 3305, order: 1941, dn: 'POPL/1273/26-27' }]]);
if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected database');
const c = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
try {
  await c.connect(); const db = c.db('parasoffset');
  const before = (await listDispatchTransactions({ jobCardNo: '1118' })).filter(tx => expected.has(Number(tx.id)));
  if (before.length !== 3) throw Error('Expected exactly three delivery transactions');
  for (const tx of before) {
    const spec = expected.get(Number(tx.id));
    if (tx.dispatchType !== 'Delivery Note' || tx.partyName !== 'RAMSONS INDUSTRIES' || Number(tx.jobCardNo) !== 1118 || Number(tx.dispatchOrderId) !== spec.order || tx.dnNo !== spec.dn || Number(tx.dispatchQty) !== spec.qty
      || ![0, spec.qty].includes(Number(tx.effectiveQty)) || Number(tx.jobValue) !== 0) throw Error(`ERP baseline changed for ${tx.id}`);
  }
  console.log(JSON.stringify({ apply, changes: before.map(tx => ({ id: tx.id, dispatchQty: tx.dispatchQty, oldEffectiveQty: tx.effectiveQty, newEffectiveQty: String(expected.get(Number(tx.id)).qty), jobValue: '0' })) }));
  if (apply) {
    await writeFile(`backups/job-1118-2026-ramsons-la-coppera/effective-before-${Date.now()}.json`, JSON.stringify(before, null, 2), { mode: 0o600 });
    for (const tx of before) {
      const qty = expected.get(Number(tx.id)).qty;
      if (Number(tx.effectiveQty) === qty) continue;
      await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: 'job-1118-2026-ramsons-la-coppera' }, { $set: { [`effectiveQuantityRepair.${tx.id}`]: { at: new Date(), before: tx.effectiveQty, after: String(qty), status: 'SENDING' } } });
      // PATCH the existing primary-key record. Never create/resend a delivery.
      await patchDispatchTransaction(tx.id, { effectiveQty: String(qty), jobValue: '0' }, { idempotencyKey: `job-1118-effective:${tx.id}` });
    }
    const after = (await listDispatchTransactions({ jobCardNo: '1118' })).filter(tx => expected.has(Number(tx.id)));
    if (after.length !== 3 || after.some(tx => Number(tx.effectiveQty) !== expected.get(Number(tx.id)).qty || Number(tx.dispatchQty) !== expected.get(Number(tx.id)).qty || Number(tx.jobValue) !== 0)) throw Error('Effective quantity readback mismatch');
    const orders = await Promise.all([getDispatchOrder(1941), getDispatchOrder(1942)]);
    const totals = new Map([[1941, 3305], [1942, 2040]]);
    if (orders.some(order => !order || Number(order.dispatchQty) !== totals.get(Number(order.id)) || Number(order.pendingQty) !== 5000 - totals.get(Number(order.id)))) throw Error('ERP dispatch order totals did not reconcile; no additional PATCH or POST will be attempted');
    const report = { at: new Date(), transactions: after.map(tx => ({ id: tx.id, dnNo: tx.dnNo, dispatchQty: tx.dispatchQty, effectiveQty: tx.effectiveQty, jobValue: tx.jobValue })), orders: orders.map(order => ({ id: order.id, item: order.itemName, dispatched: order.dispatchQty, pending: order.pendingQty })) };
    await writeFile('backups/job-1118-2026-ramsons-la-coppera/effective-verification.json', JSON.stringify(report, null, 2), { mode: 0o600 });
    await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: 'job-1118-2026-ramsons-la-coppera' }, { $set: { effectiveQuantityVerification: report } });
    console.log(JSON.stringify(report));
  }
} finally { await c.close(); }
