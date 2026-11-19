// One scoped user-authorized repair. Does not change the job card/FMS customer,
// invoice buyer, physical dispatch quantities or invoice billing values.
import './lib/server-runtime.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { MongoClient, BSON } from 'mongodb';
import { execFileSync } from 'node:child_process';
const { createDispatchOrder, findErpJobCards, findFmsEntries, getDispatchOrder, listDispatchOrders } = await import('../src/lib/dispatch-erp-client.js');
const { evaluateDispatchLine } = await import('../src/lib/dispatch-processing.js');
const apply = process.argv.includes('--apply');
if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected database');
const id = 'job-1118-2026-ramsons-la-coppera', directory = `backups/${id}`;
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
try {
  await client.connect(); const db = client.db('parasoffset');
  const [cards, entries, existing, rows] = await Promise.all([
    findErpJobCards('1118'), findFmsEntries({ jobNo: '1118', voucherDate: '2026-10-31' }), listDispatchOrders({ jobCardNo: '1118' }),
    db.collection('dispatch_lines').find({ jobReference: '1118', partyName: 'RAMSONS INDUSTRIES', voucherDate: { $gte: '2026-04-01', $lt: '2027-04-01' }, sourcePresent: true }).toArray(),
  ]);
  if (!cards.some(card => Number(card.id) === 1210 && card.clientName === 'LA COPPERA') || !rows.length) throw Error('Expected ERP/source identity not confirmed');
  const serials = [2292, 2293];
  const plan = serials.map(serial => {
    const matches = entries.filter(entry => Number(entry.serialNumber) === serial && Number(entry.jobNo) === 1118 && Number(entry.jobCardId) === 1210 && entry.partyName === 'LA COPPERA');
    if (matches.length !== 1 || Number(matches[0].qty) !== 5000 || !rows.some(row => Number(row.serialReference) === serial)) throw Error(`FMS/source evidence is not unique for S.No ${serial}`);
    const entry = matches[0];
    const payload = { jobCardNo: 1118, jobCardId: 1210, partyName: 'RAMSONS INDUSTRIES', itemName: entry.itemName, orderQty: '5000', unit: 'pcs' };
    const matchesOrder = order => Number(order.jobCardNo) === 1118 && order.itemName === payload.itemName;
    const same = existing.filter(matchesOrder);
    if (same.length > 1 || same.some(order => order.partyName !== payload.partyName || Number(order.orderQty) !== 5000 || Number(order.jobCardId) !== 1210)) throw Error(`Existing ERP order conflicts for S.No ${serial}`);
    return { serial, fmsId: entry.id, payload, existingId: same[0]?.id || null };
  });
  console.log(JSON.stringify({ apply, sourceRows: rows.length, plan }));
  if (!apply) process.exitCode = 0;
  else {
    await mkdir(directory, { recursive: true });
    const [policy, approved] = await Promise.all(['received-automation', 'approved-period-posting'].map(_id => db.collection('dispatch_settings').findOne({ _id })));
    await writeFile(`${directory}/before.ejson`, BSON.EJSON.stringify({ at: new Date(), plan, cards, entries, existing, rows, policy, approved }), { mode: 0o600 });
    for (const settings of [policy, approved].filter(Boolean)) await db.collection('dispatch_settings').updateOne({ _id: settings._id }, { $set: { enabled: false, scopedRepair: id } });
    const verified = [];
    try {
      await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: id }, { $setOnInsert: { createdAt: new Date(), confirmation: 'User confirmed RAMSONS INDUSTRIES and LA COPPERA are the same customer; retain RAMSONS as invoice buyer.', plan }, $set: { updatedAt: new Date() } }, { upsert: true });
      for (const item of plan) {
        let orderId = item.existingId;
        if (!orderId) {
          const repair = await db.collection('dispatch_reconciliation_repairs').findOne({ _id: id });
          if (repair.attempts?.[item.serial]) throw Error(`Earlier creation outcome needs verification for ${item.serial}; no automatic resend`);
          await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: id }, { $set: { [`attempts.${item.serial}`]: { startedAt: new Date(), status: 'SENDING', payload: item.payload } } });
          const created = await createDispatchOrder(item.payload, { idempotencyKey: `${id}:${item.serial}` });
          orderId = created.id;
        }
        const order = await getDispatchOrder(orderId);
        if (!order || Number(order.jobCardNo) !== 1118 || Number(order.jobCardId) !== 1210 || order.itemName !== item.payload.itemName || order.partyName !== 'RAMSONS INDUSTRIES' || Number(order.orderQty) !== 5000) throw Error(`ERP order readback mismatch for ${item.serial}`);
        verified.push({ serial: item.serial, id: order.id, itemName: order.itemName, buyer: order.partyName, orderQty: order.orderQty });
        await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: id }, { $set: { [`attempts.${item.serial}`]: { status: 'VERIFIED', id: order.id, verifiedAt: new Date() } } });
      }
      const finalOrders = (await listDispatchOrders({ jobCardNo: '1118' })).filter(order => Number(order.jobCardNo) === 1118);
      if (plan.some(item => finalOrders.filter(order => order.itemName === item.payload.itemName).length !== 1)) throw Error('ERP order uniqueness check failed');
      const checked = [];
      for (const row of rows) {
        if (row.attemptId || row.erpTransactionId || !['UNPROCESSED', 'REVIEW_REQUIRED', 'ERROR', 'READY_TO_POST'].includes(row.processingState)) continue;
        const result = await evaluateDispatchLine(db, row._id, { actor: { type: 'user-confirmed-job-repair', userId: id }, autoPost: false });
        checked.push({ voucher: result.voucherNumber, serial: result.serialReference, state: result.processingState, flags: result.flags });
      }
      await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: id }, { $set: { status: 'VERIFIED', verified, checked, finishedAt: new Date() } });
      await writeFile(`${directory}/verification.json`, JSON.stringify({ verified, checked }, null, 2), { mode: 0o600 });
      console.log(JSON.stringify({ stage: 'verified', verified, checked }));
    } finally {
      for (const settings of [policy, approved].filter(Boolean)) await db.collection('dispatch_settings').updateOne({ _id: settings._id, scopedRepair: id }, { $set: { enabled: settings.enabled }, $unset: { scopedRepair: '' } });
      if (policy?.enabled && process.platform === 'darwin') execFileSync('/bin/launchctl', ['kill', 'SIGTERM', `gui/${process.getuid()}/com.parasoffset.dispatch-auto`], { stdio: 'pipe' });
    }
  }
} finally { await client.close(); }
