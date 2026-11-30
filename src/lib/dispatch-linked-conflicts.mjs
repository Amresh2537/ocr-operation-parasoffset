import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { normalizeDispatchText } from './dispatch-rules.mjs';

export async function linkedDispatchConflicts(db, line, source, { listTransactions, getTransaction }) {
  const identity = dispatchDocumentIdentity(source);
  // A delivery's own number is its identity, never a prerequisite ERP delivery.
  const refs = [...new Set(String(source.linkedDnNos || '').split(/[\s,]+/).map(value => value.trim()).filter(value => value
    && !(identity.delivery && normalizeDispatchText(value) === normalizeDispatchText(identity.dnNo))))];
  const conflicts = [];
  for (const reference of refs.slice(0, 20)) {
    const localDn = await db.collection('dispatch_documents').findOne({ companyKey: line.companyKey, voucherNumber: reference }, { projection: { challanNo: 1 } });
    const localRows = await db.collection('dispatch_lines').find({ companyKey: line.companyKey, voucherNumber: reference, sourcePresent: true }, { projection: { voucherNumber: 1, voucherTypeName: 1, challanNo: 1, dispatchDocumentNumber: 1, invoiceContext: 1, jobReference: 1, serialReference: 1, proposedPayloads: 1 } }).toArray();
    const keys = [...new Set([localDn?.challanNo, ...localRows.flatMap(row => [dispatchDocumentIdentity(row).transactionKey, ...(row.proposedPayloads || []).map(payload => payload.challanNo)]), reference].filter(Boolean))];
    let transactions = [];
    const exactDn = tx => String(tx.dnNo || '').trim() === reference && ['Delivery Note', 'Invoice'].includes(tx.dispatchType)
      && Number(tx.effectiveQty ?? tx.dispatchQty) > 0;
    for (const challanNo of keys) {
      const found = await listTransactions({ challanNo });
      transactions.push(...found.filter(exactDn));
      if (!found.length) { const single = await getTransaction(challanNo); if (single && exactDn(single)) transactions.push(single); }
    }
    // ERP's challan key can differ from the business POPL number. Fall back to
    // a supported query, then filter the exact DN locally (dnNo is not a query).
    if (!transactions.length && (source.jobReference || source.partyName)) {
      const found = await listTransactions(source.jobReference ? { jobCardNo: source.jobReference } : { partyName: source.partyName });
      transactions.push(...found.filter(exactDn));
    }
    transactions = [...new Map(transactions.map(tx => [String(tx.id), tx])).values()];
    if (!transactions.length) { conflicts.push({ kind: localDn || localRows.length ? 'DN_PENDING' : 'DN_MISSING', reference }); continue; }
    if (refs.length === 1) {
      const matchingRows = localRows.filter(row => (!source.jobReference || Number(row.jobReference) === Number(source.jobReference)) && (!source.serialReference || String(row.serialReference) === String(source.serialReference)));
      const names = new Set(matchingRows.flatMap(row => (row.proposedPayloads || []).map(payload => normalizeDispatchText(payload.itemName))));
      const title = normalizeDispatchText(source.description);
      const matching = transactions.filter(tx => (!source.jobReference || Number(tx.jobCardNo) === Number(source.jobReference))
        && (names.has(normalizeDispatchText(tx.itemName)) || normalizeDispatchText(source.itemName) === normalizeDispatchText(tx.itemName)
          || normalizeDispatchText(tx.itemName) && title.includes(normalizeDispatchText(tx.itemName))));
      const quantity = matching.reduce((sum, tx) => sum + Number(tx.dispatchQty), 0);
      if (!matching.length || !Number.isFinite(quantity) || Math.abs(quantity - Number(source.quantity)) > 0.000001) conflicts.push({ kind: 'DN_QTY_MISMATCH', reference, dnQty: matching.length ? quantity : null, invoiceQty: source.quantity });
    }
  }
  if (refs.length > 20) conflicts.push({ kind: 'DN_PENDING', reference: 'More than 20 linked delivery notes require allocation review.' });
  return { conflicts, linkedChallans: refs };
}
