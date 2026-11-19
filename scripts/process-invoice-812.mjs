// Customer-approved billing-only example. Physical DN quantities stay intact.
import './lib/server-runtime.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { MongoClient, BSON } from 'mongodb';
const { getDispatchOrder, listDispatchTransactions } = await import('../src/lib/dispatch-erp-client.js');
const { startReceivedPush, stepReceivedPush } = await import('../src/lib/dispatch-received-push.js');
const mode = process.argv[2] || 'prepare';
if (!['prepare', 'push', 'verify'].includes(mode)) throw Error('Use prepare, push or verify');
const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
if (process.env.MONGODB_DB !== 'parasoffset') throw Error('Unexpected database');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3, serverSelectionTimeoutMS: 10000 });
const dir = 'backups/invoice812-20261119';
const actor = { type: 'user-request', userId: 'customer-approved-invoice812-20261119', authorization: 'User confirmed taxable invoice value 174728.85 including packing; no additional physical dispatch.' };
try {
  await client.connect(); const db = client.db('parasoffset');
  const rows = await db.collection('dispatch_lines').find({ companyKey, voucherNumber: '812/2026-27', sourcePresent: true }).sort({ sourceLineIndex: 1 }).toArray();
  if (rows.length !== 3 || rows[0].quantity !== 1019 || Number(rows[0].amount) !== 170325.85 || Number(rows[1].amount) !== 2038 || Number(rows[2].amount) !== 2365 || rows.some(r => r.voucherDate !== '2026-06-27' || String(r.jobReference) !== '29')) throw Error('Bill differs from approved PDF');
  const document = await db.collection('dispatch_documents').findOne({ companyKey, voucherGuid: rows[0].voucherGuid });
  const order = await getDispatchOrder(645);
  if (Number(order?.jobCardNo) !== 29 || Number(order.dispatchQty) !== 1019 || Number(order.pendingQty) !== 0) throw Error('ERP order differs from customer evidence');
  await mkdir(dir, { recursive: true });
  if (mode === 'prepare') {
    if (rows.some(r => r.attemptId || r.erpTransactionId)) throw Error('Previous write exists; verify rather than prepare again');
    try { await writeFile(`${dir}/before-billing.ejson`, BSON.EJSON.stringify({ rows, document, order }, null, 2), { mode: 0o600, flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const at = new Date();
    const billing = { jobValue: '174728.85', printingValue: '170325.85', packingValue: '4403.00', gstExcluded: true, currency: 'INR', approvedAt: at, actor,
      sourceFile: 'Oswaal Books and Learning Private Limited-8122026-27-27 Jun 26.pdf' };
    const context = { ...(rows[0].invoiceContext || {}), invoiceNumber: '812/2026-27', invoiceDate: '2026-06-27', buyer: rows[0].partyName,
      jobNumbers: ['29'], challanNumbers: ['POPL/345/26-27', 'POPL/395/26-27'], physicalQuantity: 1019, physicalQuantityCandidate: 1019,
      physicalUnit: 'Nos', quantityVerification: 'source_verification_required', billingValueExcludingGst: '174728.85' };
    const session = client.startSession();
    try { await session.withTransaction(async () => {
      for (const [index, row] of rows.entries()) {
        const changed = await db.collection('dispatch_lines').updateOne({ _id: row._id, version: row.version, processingState: row.processingState, attemptId: { $in: [null] } }, {
          $set: { quantityRole: index === 0 ? 'physical_item' : 'charge_only', invoiceContext: context, ...(index === 0 ? { invoiceBilling: billing } : { billingIncludedInLineId: rows[0]._id }),
            processingState: 'REVIEW_REQUIRED', proposedPayloads: [], automaticMatch: null, reportOnly: true, updatedAt: at,
            flags: [{ code: 'invoice_billing_only', severity: 'visibility', reason: index === 0 ? 'Customer approved billing value including packing; existing delivery quantities must not be added again.' : 'Packing charge included in the primary invoice billing value; no physical dispatch.' }] },
          $unset: { reviewHold: '' }, $inc: { version: 1 }, $push: { events: { at, actor, state: 'REVIEW_REQUIRED', message: 'Customer-approved bill 812 mapping: one billing allocation, packing retained as charge context, GST excluded.' } },
        }, { session });
        if (changed.matchedCount !== 1) throw Error('Invoice changed during preparation');
      }
      const changed = await db.collection('dispatch_documents').updateOne({ _id: document._id, updatedAt: document.updatedAt }, { $set: {
        invoiceContext: context, invoiceBilling: billing, lines: document.lines.map((line, index) => ({ ...line, quantityRole: index === 0 ? 'physical_item' : 'charge_only', ...(index === 0 ? { invoiceBilling: billing } : {}) })), updatedAt: at,
      } }, { session });
      if (changed.matchedCount !== 1) throw Error('Document changed during preparation');
    }); } finally { await session.endSession(); }
    console.log(JSON.stringify({ prepared: true, invoice: '812/2026-27', physicalQuantityAlreadyDelivered: 1019, additionalPhysicalQuantity: 0, jobValue: billing.jobValue, packingChargeRows: 2 }));
  }
  if (mode === 'push') {
    const key = 'customer-approved-invoice812-20261119';
    let run = await startReceivedPush(db, actor, { key, scope: { companyKey, voucherGuid: rows[0].voucherGuid } });
    while (run.status === 'RUNNING') run = await stepReceivedPush(db, run.runId, key);
    await writeFile(`${dir}/push-result.json`, JSON.stringify(run, null, 2)); console.log(JSON.stringify(run));
  }
  if (mode === 'verify') {
    const transactions = (await listDispatchTransactions({ invoiceNo: '812/2026-27' })).filter(tx => tx.invoiceNo === '812/2026-27' && Number(tx.jobCardNo) === 29);
    const billing = transactions.filter(tx => tx.dispatchType === 'Only for Invoice');
    const result = { order: { id: order.id, dispatchQty: order.dispatchQty, pendingQty: order.pendingQty }, transactions: transactions.map(tx => ({ id: tx.id, challanNo: tx.challanNo, type: tx.dispatchType, quantity: tx.dispatchQty, effectiveQty: tx.effectiveQty, jobValue: tx.jobValue })),
      billingVerified: billing.length === 1 && Number(billing[0].jobValue) === 174728.85 && Number(billing[0].effectiveQty) === 0 && Number(order.dispatchQty) === 1019,
      sourceStates: rows.map(row => ({ id: String(row._id), item: row.itemName, role: row.quantityRole, state: row.processingState, transactionId: row.erpTransactionId, flags: row.flags })) };
    await writeFile(`${dir}/verification.json`, JSON.stringify(result, null, 2)); console.log(JSON.stringify(result));
  }
} finally { await client.close(); }
