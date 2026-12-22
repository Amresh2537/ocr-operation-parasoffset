// Read saved source and fresh ERP evidence. Never evaluate, approve or post.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { writeFile } from 'node:fs/promises';
import { dispatchSourceReferences } from '../bridge/dispatch-references.mjs';
import { expandDispatchSources } from '../src/lib/dispatch-source-compression.mjs';

const { verifyLinkedNotes } = await import('../src/lib/dispatch-linked-notes.js');
const { listDispatchTransactions } = await import('../src/lib/dispatch-erp-client.js');
const vouchers = process.argv.slice(2);
if (!vouchers.length) throw Error('Provide invoice numbers to verify.');
const report = { checkedAt: new Date().toISOString(), readOnly: true, databaseWrites: 0, erpWrites: 0, results: [] };
const output = `reports/invoice-dn-verification-${Date.now()}.json`;
const deadline = setTimeout(() => {
  console.error('Verification exceeded its three-minute deadline.');
  process.exit(2);
}, 180000);
const client = new MongoClient(process.env.MONGODB_URI, {
  maxPoolSize: 4, serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000,
  socketTimeoutMS: 20000, timeoutMS: 25000,
});
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!companyKey || db.databaseName !== 'parasoffset') throw Error('Unexpected company/database.');
  const raw = await db.collection('dispatch_lines').find({ companyKey, sourcePresent: true,
    voucherNumber: { $in: vouchers } }, { maxTimeMS: 10000 }).limit(101).toArray();
  if (raw.length > 100) throw Error('Too many source lines for scoped verification.');
  const rows = raw.map(row => dispatchSourceReferences(expandDispatchSources(row)));
  console.log(JSON.stringify({ stage: 'source-loaded', invoices: vouchers, lines: rows.length }));
  report.results = await Promise.all(vouchers.map(async voucher => {
    const invoice = rows.filter(row => row.voucherNumber === voucher && row.quantityRole !== 'charge_only'
      && row.quantityRole !== 'accounting_only');
    const refs = [...new Set(invoice.flatMap(row => String(row.linkedDnNos || '').split(/[\s,]+/).filter(Boolean)))];
    const result = { invoice: voucher, references: refs, lines: invoice.map(row => ({
      id: String(row._id), job: row.jobReference, serial: row.serialReference, item: row.itemName,
      quantity: row.quantity, state: row.processingState, erpTransactionId: row.erpTransactionId,
      verifiedAt: row.verifiedAt, flags: row.flags,
    })) };
    if (!invoice.length || !refs.length) return { ...result, status: 'NO_LINKED_SOURCE_EVIDENCE' };
    try {
      const payloads = await verifyLinkedNotes(db, invoice);
      result.deliveryVerification = { status: 'VERIFIED', payloads: payloads.map(p => ({
        job: p.jobCardNo, item: p.itemName, quantity: p.dispatchQty, challan: p.challanNo,
      })) };
    } catch (error) {
      result.deliveryVerification = { status: 'HELD', code: error.code || error.name, reason: error.message };
    }
    try {
      const jobs = [...new Set(invoice.flatMap(row => [row.jobReference,
        ...(row.proposedPayloads || []).map(p => p.jobCardNo)]).map(String).filter(v => /^\d+$/.test(v)))];
      const transactions = (await Promise.all(jobs.map(jobCardNo => listDispatchTransactions({ jobCardNo },
        { signal: AbortSignal.timeout(30000) })))).flat();
      const unique = [...new Map(transactions.map(tx => [String(tx.id), tx])).values()];
      result.erpReadback = unique.filter(tx => String(tx.invoiceNo || '') === voucher || refs.includes(String(tx.dnNo || '')))
        .map(tx => ({ id: tx.id, job: tx.jobCardNo, item: tx.itemName, type: tx.dispatchType,
          invoice: tx.invoiceNo, dn: tx.dnNo, linkedDnNos: tx.linkedDnNos, quantity: tx.dispatchQty,
          effectiveQty: tx.effectiveQty, jobValue: tx.jobValue }));
      const posted = invoice.filter(row => ['POSTED', 'ALREADY_RECORDED'].includes(row.processingState));
      result.postedInvoiceReadback = posted.map(row => {
        const tx = unique.find(tx => String(tx.id) === String(row.erpTransactionId));
        return { sourceId: String(row._id), erpTransactionId: row.erpTransactionId,
          verifiedInvoiceOnly: Boolean(tx && String(tx.invoiceNo) === voucher
            && tx.dispatchType === 'Only for Invoice' && tx.effectiveQty != null && Number(tx.effectiveQty) === 0) };
      });
      result.status = result.deliveryVerification.status === 'VERIFIED'
        ? posted.length === invoice.length && result.postedInvoiceReadback.every(r => r.verifiedInvoiceOnly)
          ? 'VERIFIED_LINKED_AND_INVOICE_ONLY' : 'DN_VERIFIED_INVOICE_NOT_FULLY_CONFIRMED'
        : 'LINK_PRESENT_VERIFICATION_HELD';
    } catch (error) {
      result.erpError = { code: error.code || error.name, reason: error.message };
      result.status = 'ERP_READBACK_INCOMPLETE';
    }
    console.log(JSON.stringify({ stage: 'invoice-checked', invoice: voucher, status: result.status,
      reason: result.deliveryVerification.reason }));
    return result;
  }));
} catch (error) {
  report.error = { name: error.name, code: error.code, reason: error.message };
  process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  await writeFile(output, JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ output, ...report }, null, 2));
  await client.close();
  clearTimeout(deadline);
}
