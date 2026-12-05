// Explicit repair of existing, approved transactions. Never creates a dispatch.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { mkdir, writeFile } from 'node:fs/promises';
const api = await import('../src/lib/dispatch-erp-client.js');
const apply = process.argv.includes('--apply');
const service = process.argv.includes('--service');
const activate = process.argv.includes('--activate-mapping');
const id = Number(process.argv.find(arg => arg.startsWith('--id='))?.slice(5) || 4286);
const targets = { 4286: { job: 1709, serial: 3228, dn: 'POPL/1510/26-27', quantity: 24584 },
  3915: { job: 1636, serial: 3120, dn: 'POPL/1434/26-27', quantity: 30 },
  3872: { job: 1636, serial: 3120, dn: 'POPL/1439/26-27', quantity: 25041 },
  4222: { job: 1636, serial: 3120, invoice: '2699/2026-27', quantity: 25071 } };
const selected = targets[id]; if (!selected) throw Error('Transaction is outside the approved repair scope');
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 1, serverSelectionTimeoutMS: 10000 });
try {
  await client.connect(); const db = client.db(process.env.MONGODB_DB);
  const operations = db.collection('dispatch_manual_link_repairs');
  const operationId = `${activate ? 'manual-activate-mapping' : service ? 'manual-service-link' : 'manual-item-link'}-20261205:${id}`;
  const old = await operations.findOne({ _id: operationId });
  const transaction = await api.getDispatchTransactionById(id);
  if (!transaction || Number(transaction.jobCardNo) !== selected.job || Number(transaction.dispatchQty) !== selected.quantity
    || (selected.dn && transaction.dnNo !== selected.dn) || (selected.invoice && transaction.invoiceNo !== selected.invoice)) throw Error('Transaction identity changed');
  const entries = await api.findFmsEntries({ jobNo: String(selected.job), serialNumber: String(selected.serial), voucherDate: transaction.dispatchDate });
  const matched = entries.filter(entry => Number(entry.jobNo) === selected.job && Number(entry.serialNumber) === selected.serial);
  if (matched.length !== 1 || !matched[0].jobCardId || matched[0].partyName !== transaction.partyName) throw Error('ERP target is ambiguous or belongs to another buyer');
  const target = matched[0];
  const source = await db.collection('dispatch_lines').findOne({ erpTransactionId: id });
  if (source?.manualSubmission?.status !== 'POSTED' || Number(source.overrides?.values?.jobCardNo) !== selected.job) throw Error('Existing reviewer approval could not be verified');
  const { tokenJobScore } = await import('../src/lib/job-card-match.mjs');
  if (tokenJobScore(target.itemName, `${source.itemName} ${source.description}`) < 0.8) throw Error('Source product differs from target');
  if (activate && (!service || Number(transaction.jobCardId) !== Number(target.jobCardId))) throw Error('Only a verified existing JOB link can be activated');
  const patch = activate ? { isAdhoc: false } : service ? { jobCardId: Number(target.jobCardId), jobCardNo: selected.job }
    : { jobCardId: Number(target.jobCardId), jobCardNo: selected.job, itemName: target.itemName, isAdhoc: false };
  if (service && transaction.itemName !== target.itemName) throw Error('Service identity repair requires an exact existing product title');
  const baseline = old?.baseline || transaction;
  const beforeBalance = old?.beforeBalance ?? (await api.readDispatchItemBalance(target)).dispatchedQty;
  const expectedQty = old?.expectedQty ?? beforeBalance + Number(transaction.effectiveQty);
  const report = { operationId, transactionId: id, patch, beforeBalance, expectedQty, apply, noNewDispatch: true };
  await mkdir('output/dispatch-screen-20261205', { recursive: true });
  await writeFile(`output/dispatch-screen-20261205/repair-${id}-plan.json`, JSON.stringify({ ...report, baseline }, null, 2));
  if (!apply) { console.log(JSON.stringify(report)); }
  else {
    if (!api.dispatchWritesEnabled()) throw Error('Dispatch writes disabled');
    if (!old) {
      await operations.insertOne({ _id: operationId, baseline, beforeBalance, expectedQty, patch, sourceLineId: source._id,
        originalReviewer: source.manualSubmission.approvedBy, authorizedAction: 'Repair missing JOB/item mapping as requested by user', status: 'INTENT', at: new Date() });
      const base = process.env.ERP_DISPATCH_BASE_URL || process.env.ERP_BASE_URL;
      let response, body;
      try {
        response = await fetch(new URL(service ? `/api/dispatch-service/transactions/${id}` : `/api/dispatch/transaction/${id}`, base), { method: 'PATCH', redirect: 'manual',
          headers: { 'x-service-key': process.env.ERP_AUTH_SERVICE_KEY, 'Content-Type': 'application/json', 'Idempotency-Key': operationId },
          body: JSON.stringify(patch), signal: AbortSignal.timeout(25000) });
        body = (await response.text()).slice(0, 4000);
      } catch { /* Intent is durable; only GET verification is permitted now. */ }
      await operations.updateOne({ _id: operationId }, { $set: { responseStatus: response?.status || null, responseBody: body || '', status: response && response.status >= 400 && response.status < 500 ? 'REJECTED' : 'VERIFYING' } });
    }
    const after = await api.getDispatchTransactionById(id);
    const balance = await api.readDispatchItemBalance(target);
    const protectedFields = ['id','challanNo','dispatchDate','dispatchQty','effectiveQty','invoiceNo','dnNo','linkedDnNos','rate','jobValue','partyName','dispatchType'];
    const preserved = protectedFields.every(field => String(after[field] ?? '') === String(baseline[field] ?? ''));
    const mapped = Object.entries(patch).every(([field, value]) => after[field] === value);
    const verified = preserved && mapped && balance.dispatchedQty === expectedQty;
    const operation = await operations.findOne({ _id: operationId });
    const rejected = operation.responseStatus >= 400 && operation.responseStatus < 500;
    await operations.updateOne({ _id: operationId }, { $set: { status: verified ? 'VERIFIED' : rejected ? 'REJECTED' : 'VERIFICATION_REQUIRED', after, balance, protectedFieldsPreserved: preserved, checkedAt: new Date() } });
    console.log(JSON.stringify({ ...report, verified, responseStatus: operation.responseStatus, responseBody: operation.responseBody,
      protectedFieldsPreserved: preserved, mapped, after, balance }));
    if (!verified) process.exitCode = 1;
  }
} finally { await client.close(); }
