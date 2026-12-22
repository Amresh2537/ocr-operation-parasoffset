// Full active-company audit against one fresh ERP snapshot. No remote writes.
import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { writeFile } from 'node:fs/promises';
import { dispatchSourceReferences } from '../bridge/dispatch-references.mjs';
import { sameChallanInvoiceDelivery } from '../src/lib/dispatch-linked-family.mjs';
const { listDispatchTransactions } = await import('../src/lib/dispatch-erp-client.js');
const { verifyLinkedNotes } = await import('../src/lib/dispatch-linked-notes.js');

const startedAt = new Date().toISOString();
const output = `reports/all-invoice-dn-audit-${Date.now()}.json`;
const report = { startedAt, readOnly: true, databaseWrites: 0, erpWrites: 0, results: [] };
const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3,
  serverSelectionTimeoutMS: 10000, socketTimeoutMS: 30000, timeoutMS: 45000 });
const delivery = row => /delivery|^dn$/i.test(row.voucherTypeName || '');
const references = row => [...new Set(String(row.linkedDnNos || '').split(/[\s,]+/).filter(Boolean))];
const countBy = (rows, key) => rows.reduce((counts, row) => {
  const value = key(row); counts[value] = (counts[value] || 0) + 1; return counts;
}, {});
const indexBy = (rows, key) => {
  const index = new Map();
  for (const row of rows) { const k = String(key(row) ?? ''); if (!index.has(k)) index.set(k, []); index.get(k).push(row); }
  return index;
};
const text = value => String(value ?? '').trim();
const sameRefs = (a, b) => JSON.stringify([...new Set(a)].sort()) === JSON.stringify([...new Set(b)].sort());
try {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB);
  const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (db.databaseName !== 'parasoffset' || !companyKey) throw Error('Unexpected company/database.');
  const fields = ['companyKey','voucherGuid','voucherNumber','voucherTypeName','voucherDate','partyName',
    'itemName','description','quantity','unit','jobReference','serialReference','challanNo','linkedDnNos',
    'quantityRole','processingState','sourcePresent','sourceFingerprint','sourceAlterId','dispatchDocumentNumber',
    'invoiceContext.dispatchDocumentNumber','sourceOriginal.dispatchDocumentNumber',
    'source.description','source.stockItemName','source.narration','source.orderTerms','source.invoice.dispatchDocumentNumber',
    'overrides','linkedInvoiceMatch','proposedPayloads','erpTransactionId','verifiedAt','flags'];
  const [rawRows, documents, transactions] = await Promise.all([
    db.collection('dispatch_lines').find({ companyKey, sourcePresent: true }, {
      projection: Object.fromEntries(fields.map(key => [key, 1])), maxTimeMS: 20000 }).toArray(),
    db.collection('dispatch_documents').find({ companyKey }, { projection: {
      companyKey: 1, voucherGuid: 1, voucherNumber: 1, voucherTypeName: 1, voucherDate: 1,
      documentState: 1, challanNo: 1, isCancelled: 1 }, maxTimeMS: 20000 }).toArray(),
    listDispatchTransactions({}, { signal: AbortSignal.timeout(90000) }),
  ]);
  report.snapshotCompletedAt = new Date().toISOString();
  const sources = rawRows.map(dispatchSourceReferences);
  const invoices = sources.filter(row => !delivery(row));
  const notes = sources.filter(delivery);
  const groups = [...indexBy(invoices, row => row.voucherGuid).values()];
  const linesByGuid = indexBy(rawRows, row => row.voucherGuid);
  const docsByNumber = indexBy(documents, row => row.voucherNumber);
  const docsByChallan = indexBy(documents, row => row.challanNo);
  const notesByChallan = indexBy(notes, row => row.challanNo);
  const txByJob = indexBy(transactions, row => row.jobCardNo);
  const txByChallan = indexBy(transactions, row => row.challanNo);
  const txById = indexBy(transactions, row => row.id);
  const dnNumbersUsed = new Set();
  // This adapter deliberately exposes only the two read queries the verifier uses.
  const snapshotDb = { collection(name) { return { find(query) {
    if (query.companyKey !== companyKey) throw Error('Unexpected audit company query.');
    let found;
    if (name === 'dispatch_documents' && query.$or?.length === 2) {
      const ref = query.$or[0].voucherNumber;
      if (query.$or[1].challanNo !== ref) throw Error('Unexpected document reference query.');
      found = [...new Map([...(docsByNumber.get(String(ref)) || []), ...(docsByChallan.get(String(ref)) || [])]
        .map(row => [String(row._id), row])).values()];
    } else if (name === 'dispatch_lines' && query.sourcePresent === true && query.voucherGuid) {
      found = linesByGuid.get(String(query.voucherGuid)) || [];
    } else throw Error('Unexpected audit read query.');
    return { limit(n) { found = found.slice(0, n); return this; }, async toArray() { return found; } };
  } }; } };
  const readTransactions = async filter => {
    if (Object.keys(filter).length !== 1) throw Error('Unexpected transaction filter.');
    if (filter.jobCardNo != null) return txByJob.get(String(filter.jobCardNo)) || [];
    if (filter.challanNo != null) return txByChallan.get(String(filter.challanNo)) || [];
    throw Error('Unexpected transaction filter.');
  };
  report.scope = { companyKey, activeLines: rawRows.length, invoiceLines: invoices.length,
    invoiceDocuments: groups.length, dnLines: notes.length,
    dnDocuments: new Set(notes.map(row => row.voucherGuid)).size,
    erpTransactions: transactions.length,
    invoiceTypes: countBy(invoices, row => row.voucherTypeName),
    firstDate: sources.map(row => row.voucherDate).sort()[0],
    lastDate: sources.map(row => row.voucherDate).sort().at(-1) };
  console.log(JSON.stringify({ stage: 'full-snapshot-loaded', ...report.scope }));
  for (const rows of groups) {
    const physical = rows.filter(row => !['charge_only', 'accounting_only'].includes(row.quantityRole));
    const refs = [...new Set(physical.flatMap(references))];
    refs.forEach(ref => dnNumbersUsed.add(ref));
    const result = { invoice: rows[0].voucherNumber, voucherGuid: rows[0].voucherGuid,
      date: rows[0].voucherDate, party: rows[0].partyName, references: refs,
      states: countBy(rows, row => row.processingState), physicalLines: physical.length,
      savedBlockers: [...new Set(rows.flatMap(row => (row.flags || [])
        .filter(flag => ['block', 'technical'].includes(flag.severity)).map(flag => flag.code)))],
      sourceLines: physical.map(row => ({ id: String(row._id), job: row.jobReference,
        serial: row.serialReference, quantity: row.quantity, erpTransactionId: row.erpTransactionId })) };
    if (!physical.length) result.status = 'NO_PHYSICAL_LINES';
    else if (!refs.length) {
      const candidates = physical.flatMap(invoice => (notesByChallan.get(String(invoice.challanNo)) || [])
        .filter(note => sameChallanInvoiceDelivery(invoice, note))
        .map(note => ({ invoiceLine: String(invoice._id), dn: note.voucherNumber, dnLine: String(note._id) })));
      result.status = candidates.length ? 'MISSING_LINK_EXACT_SOURCE_CANDIDATE' : 'NO_DN_REFERENCE';
      if (candidates.length) result.candidates = candidates;
      // No reference does not prove this is a standalone invoice or a broken link.
    } else {
      const incomplete = physical.some(row => !references(row).length || !row.proposedPayloads?.length
        || !(Number(row.quantity) > 0)
        || Math.abs(row.proposedPayloads.reduce((sum, p) => sum + Number(p.dispatchQty), 0) - Number(row.quantity)) > 0.000001);
      try {
        await verifyLinkedNotes(snapshotDb, physical, { readTransactions });
        if (incomplete) {
          result.status = 'SOURCE_ALLOCATION_INCOMPLETE';
          result.reason = 'Every physical invoice line needs a DN reference and matching proposed product quantities.';
        } else {
          result.erpInvoiceReadback = physical.map(row => {
            const matches = txById.get(String(row.erpTransactionId)) || [];
            const tx = matches.length === 1 ? matches[0] : null;
            return { sourceId: String(row._id), erpId: row.erpTransactionId,
              verified: Boolean(tx && ['POSTED', 'ALREADY_RECORDED'].includes(row.processingState)
                && text(tx.invoiceNo) === text(row.voucherNumber) && tx.dispatchType === 'Only for Invoice'
                && tx.effectiveQty != null && Number(tx.effectiveQty) === 0
                && sameRefs(references(row), String(tx.linkedDnNos || '').split(/[\s,]+/).filter(Boolean))
                && Math.abs(Number(tx.dispatchQty) - Number(row.quantity)) < 0.000001) };
          });
          result.status = result.erpInvoiceReadback.every(row => row.verified)
            ? 'VERIFIED_POSTED_LINK' : 'DN_VERIFIED_INVOICE_NOT_FULLY_CONFIRMED';
        }
      } catch (error) {
        result.status = 'DN_VERIFICATION_HELD'; result.reason = error.message;
        result.code = error.code || error.name;
      }
    }
    report.results.push(result);
  }
  report.summary = countBy(report.results, row => row.status);
  report.holdReasons = countBy(report.results.filter(row => row.reason), row => row.reason
    .replace(/Delivery note [^ ]+/g, 'Delivery note [reference]'));
  report.dnReferenceCoverage = {
    referencedDnNumbers: dnNumbersUsed.size,
    dnDocumentsNotReferenced: new Set(notes.filter(row => !dnNumbersUsed.has(row.voucherNumber)).map(row => row.voucherGuid)).size,
    note: 'An unreferenced DN can legitimately await billing. No reference alone is not proof of an error.',
  };
  report.complete = report.results.length === groups.length;
} catch (error) {
  report.complete = false;
  report.error = { name: error.name, code: error.code, reason: error.message };
  process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  await writeFile(output, JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ output, complete: report.complete, scope: report.scope,
    summary: report.summary, holdReasons: report.holdReasons, dnReferenceCoverage: report.dnReferenceCoverage,
    error: report.error }, null, 2));
  await client.close();
}
