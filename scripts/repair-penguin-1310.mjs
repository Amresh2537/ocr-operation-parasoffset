// Explicit, scoped repair for the user-authorized November 22 Penguin issue.
// Default is read-only. --apply creates the verified missing order and posts
// the saved DN/invoice pair through the normal leases, rules and audit trail.
import './lib/server-runtime.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { MongoClient, ObjectId, BSON } from 'mongodb';
import { effectiveDispatchSource } from '../src/lib/dispatch-effective-source.mjs';
import { expandDispatchSources } from '../src/lib/dispatch-source-compression.mjs';
const api = await import('../src/lib/dispatch-erp-client.js');
const { postDispatchLine, evaluateDispatchLine } = await import('../src/lib/dispatch-processing.js');
const { prepareAutomaticInvoiceBilling } = await import('../src/lib/dispatch-invoice-billing.js');
const apply = process.argv.includes('--apply');
const repairId = 'penguin-1310-nov22-2026', directory = `backups/${repairId}`;
const actor = { type: 'mcp', userId: repairId };
const normalize = value => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const sourceIds = ['6b016acf585217aa37371995', '6b016acf585217aa37371996'].map(v => new ObjectId(v));
const relevant = tx => Number(tx.jobCardNo) === 1310 || [tx.challanNo, tx.invoiceNo, tx.dnNo, tx.linkedDnNos]
  .some(value => String(value || '').split(/[\s,]+/).some(v => ['1971', '2565/2026-27', 'POPL/1402/26-27'].includes(v)));
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, socketTimeoutMS: 25000 });
try {
  if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected database');
  await client.connect(); const db = client.db(process.env.MONGODB_DB);
  const seeds = await db.collection('dispatch_lines').find({ _id: { $in: sourceIds } }).toArray();
  if (seeds.length !== 2 || seeds[0].companyKey !== seeds[1].companyKey) throw Error('Expected saved source pair is unavailable');
  const scope = { companyKey: seeds[0].companyKey, voucherGuid: { $in: seeds.map(row => row.voucherGuid) } };
  const [rawRows, documents, cards, entries, orders, transactions] = await Promise.all([
    db.collection('dispatch_lines').find(scope).toArray(), db.collection('dispatch_documents').find(scope).toArray(),
    api.findErpJobCards('1310'), api.findFmsEntries({ jobNo: '1310', voucherDate: '2026-11-18' }),
    api.listDispatchOrders(), api.listDispatchTransactions(),
  ]);
  const rows = rawRows.map(row => effectiveDispatchSource(expandDispatchSources(row)));
  if (rows.length !== 2 || documents.length !== 2 || rows.some(row => !row.sourcePresent || row.voucherDate !== '2026-11-18'
    || normalize(row.partyName) !== normalize('Penguin Random House India Pvt. Ltd.') || String(row.jobReference) !== '1310'
    || String(row.serialReference) !== '2582' || Number(row.quantity) !== 3005 || row.challanNo !== '1971'
    || !String(row.description).includes('9780143453277'))) throw Error('Saved source identity changed; no write');
  const invoice = rows.find(row => row.voucherNumber === '2565/2026-27');
  const dn = rows.find(row => row.voucherNumber === 'POPL/1402/26-27');
  if (!invoice || !dn || invoice.linkedDnNos !== dn.voucherNumber || Number(invoice.amount) !== 85071.55
    || Number(invoice.rate) !== 28.31 || invoice.unit !== 'Nos' || dn.unit !== 'Nos') throw Error('Saved billing, link or unit differs');
  const card = cards.find(card => Number(card.id) === 1411 && Number(card.jobCardNumber) === 1310);
  const matches = entries.filter(entry => Number(entry.serialNumber) === 2582 && Number(entry.jobNo) === 1310 && Number(entry.jobCardId) === 1411);
  if (!card || matches.length !== 1) throw Error('ERP JOB/S.No identity is ambiguous');
  const entry = matches[0];
  if (normalize(card.clientName) !== normalize(invoice.partyName) || normalize(entry.partyName) !== normalize(invoice.partyName)
    || entry.itemCode !== '9780143453277' || Number(entry.qty) !== 3000 || card.poNumber !== '4500052583'
    || entry.poNumber !== card.poNumber) throw Error('ERP buyer, ISBN, order quantity or PO does not match');
  const payload = { jobCardNo: 1310, jobCardId: 1411, partyName: entry.partyName, itemName: entry.itemName,
    orderQty: '3000', poNo: entry.poNumber, unit: invoice.unit };
  const sameOrders = orders.filter(order => Number(order.jobCardNo) === 1310 || Number(order.jobCardId) === 1411);
  if (sameOrders.length > 1 || sameOrders.some(order => Number(order.jobCardNo) !== 1310 || Number(order.jobCardId) !== 1411
    || order.itemName !== payload.itemName || normalize(order.partyName) !== normalize(payload.partyName)
    || Number(order.orderQty) !== 3000 || String(order.poNo) !== entry.poNumber)) throw Error('Existing ERP order conflicts');
  const ledger = transactions.filter(relevant);
  console.log(JSON.stringify({ apply, source: rows.map(row => ({ id: row._id, voucher: row.voucherNumber, state: row.processingState })),
    payload, existingOrderId: sameOrders[0]?.id ?? null, existingTransactions: ledger.map(tx => ({ id: tx.id, invoiceNo: tx.invoiceNo, dnNo: tx.dnNo, dispatchQty: tx.dispatchQty })) }));
  if (apply) {
    if (!api.dispatchWritesEnabled()) throw Error('The configured ERP write switch is disabled');
    await mkdir(directory, { recursive: true });
    const prior = await db.collection('dispatch_reconciliation_repairs').findOne({ _id: repairId });
    if (!prior) {
      if (ledger.length || rows.some(row => row.attemptId || row.erpTransactionId)) throw Error('An existing dispatch must be reconciled before this repair');
      await writeFile(`${directory}/before.ejson`, BSON.EJSON.stringify({ at: new Date(), rows: rawRows, documents, cards, entries, orders: sameOrders, ledger }), { mode: 0o600 });
      await db.collection('dispatch_reconciliation_repairs').insertOne({ _id: repairId, createdAt: new Date(),
        authorization: 'User requested complete repair, actual posting and deployment on 23 November 2026.', payload, sourceIds });
    }
    let orderId = sameOrders[0]?.id;
    if (!orderId) {
      if (prior?.orderAttempt) throw Error('Earlier order outcome needs verification; no resend');
      const claim = await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: repairId, orderAttempt: { $exists: false } },
        { $set: { orderAttempt: { status: 'SENDING', at: new Date(), payload } } });
      if (claim.modifiedCount !== 1) throw Error('Another repair owns order creation');
      const created = await api.createDispatchOrder(payload, { idempotencyKey: `${repairId}:order` });
      orderId = created.id;
      await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: repairId }, { $set: { 'orderAttempt.id': orderId, 'orderAttempt.status': 'ACKNOWLEDGED' } });
    }
    const order = await api.getDispatchOrder(orderId);
    if (!order || Number(order.jobCardNo) !== 1310 || Number(order.jobCardId) !== 1411 || Number(order.orderQty) !== 3000
      || order.itemName !== payload.itemName || order.partyName !== payload.partyName || order.poNo !== payload.poNo) throw Error('Order readback failed');
    const uniqueOrders = (await api.listDispatchOrders()).filter(row => Number(row.jobCardNo) === 1310 || Number(row.jobCardId) === 1411);
    if (uniqueOrders.length !== 1 || String(uniqueOrders[0].id) !== String(orderId)) throw Error('Order uniqueness verification failed');
    await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: repairId }, { $set: { orderId, status: 'ORDER_VERIFIED', updatedAt: new Date() } });
    console.log(JSON.stringify({ stage: 'ORDER_VERIFIED', orderId }));
    if (!invoice.attemptId && !invoice.erpTransactionId) await prepareAutomaticInvoiceBilling(db, [invoice], actor);
    const result = await postDispatchLine(db, invoice._id, { actor });
    console.log(JSON.stringify({ stage: 'INVOICE_RESULT', state: result.processingState, flags: result.flags, transactionId: result.erpTransactionId }));
    if (result.processingState !== 'POSTED' && result.processingState !== 'ALREADY_RECORDED') {
      const pending = await Promise.all((await api.listDispatchTransactions()).filter(relevant).map(api.readDispatchTransactionDetails));
      await writeFile(`${directory}/pending-verification.json`, JSON.stringify({ at: new Date(), order, transactions: pending,
        state: result.processingState, reason: result.lastTechnicalError }, null, 2), { mode: 0o600 });
      await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: repairId }, { $set: {
        status: 'ERP_BILLING_CORRECTION_REQUIRED', transactionId: pending[0]?.id, reason: result.lastTechnicalError, updatedAt: new Date() } });
      throw Error('Invoice still requires verification; no write replay');
    }
    // Posting the other source must be idempotent and add no physical quantity.
    await postDispatchLine(db, dn._id, { actor });
    const verified = await Promise.all((await api.listDispatchTransactions()).filter(relevant).map(api.readDispatchTransactionDetails));
    if (verified.length !== 1 || Number(verified[0].dispatchQty) !== 3005 || Number(verified[0].effectiveQty) !== 3005
      || verified[0].invoiceNo !== invoice.voucherNumber || verified[0].dnNo !== dn.voucherNumber
      || verified[0].challanNo !== '1971' || Number(verified[0].jobValue) !== 85071.55 || verified[0].isBillable === false)
      throw Error('Final shared physical dispatch/billing verification failed');
    await writeFile(`${directory}/verification.json`, JSON.stringify({ at: new Date(), order, transactions: verified }, null, 2), { mode: 0o600 });
    await db.collection('dispatch_reconciliation_repairs').updateOne({ _id: repairId }, { $set: { status: 'VERIFIED', transactionId: verified[0].id, verifiedAt: new Date() } });
    console.log(JSON.stringify({ stage: 'VERIFIED', orderId, transactionId: verified[0].id, physicalQuantity: 3005, jobValue: verified[0].jobValue }));
  }
} finally { await client.close(); }
