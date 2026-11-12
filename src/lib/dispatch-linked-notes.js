import "server-only";
import { dispatchSourceReferences } from '../../bridge/dispatch-references.mjs';
import { transactionMatchesPayload } from './dispatch-rules.mjs';
import { listDispatchTransactions } from './dispatch-erp-client';
const DONE = ['POSTED', 'ALREADY_RECORDED'];
const delivery = value => /delivery|^dn$/i.test(value || '');
const reviewHold = message => Object.assign(new Error(message), { status: 409, code: 'DISPATCH_REVIEW_HOLD' });

// Require exact DN identity and verified quantity evidence before an invoice
// can use a previously received note. Invoice and DN dates can differ.
export async function verifyLinkedNotes(db, lines) {
  const verified = new Map();
  const notesByIdentity = new Map(), ledgerByChallan = new Map();
  const groups = [];
  for (const line of lines) {
    const source = dispatchSourceReferences(line);
    const refs = [...new Set(String(source.linkedDnNos || '').split(/[\s,]+/).filter(Boolean))];
    if (!refs.length) continue;
    const noteKeys = new Set();
    for (const reference of refs) {
      const documents = await db.collection('dispatch_documents').find({ companyKey: line.companyKey,
        $or: [{ voucherNumber: reference }, { challanNo: reference }],
      }).limit(101).toArray();
      const notes = documents.filter(document => delivery(document.voucherTypeName));
      const document = notes.length === 1 && documents.length <= 100 ? notes[0] : null;
      if (!document || document.documentState !== 'RECEIVED') throw reviewHold(`Delivery note ${reference} is missing, cancelled or not identifiable.`);
      const noteKey = JSON.stringify([line.companyKey, document.voucherGuid]);
      noteKeys.add(noteKey);
      if (!notesByIdentity.has(noteKey)) {
        const dnLines = await db.collection('dispatch_lines').find({ companyKey: line.companyKey, voucherGuid: document.voucherGuid, sourcePresent: true }).toArray();
        if (!dnLines.length || dnLines.some(row => !DONE.includes(row.processingState) || !row.proposedPayloads?.length)) throw reviewHold(`Delivery note ${reference} needs ERP verification before this invoice.`);
        const payloads = dnLines.flatMap(row => row.proposedPayloads), used = new Set();
        for (const payload of payloads) {
          if (!ledgerByChallan.has(payload.challanNo)) ledgerByChallan.set(payload.challanNo, await listDispatchTransactions({ challanNo: payload.challanNo }));
          const matches = ledgerByChallan.get(payload.challanNo).filter(tx => transactionMatchesPayload(tx, payload, { strictDocument: true }));
          if (matches.length !== 1 || matches[0].id == null || used.has(String(matches[0].id))) throw reviewHold(`Delivery note ${reference} has missing, ambiguous or repeated ERP identity.`);
          used.add(String(matches[0].id));
          verified.set(String(matches[0].id), payload);
        }
        notesByIdentity.set(noteKey, payloads);
      }
    }
    groups.push({ line, noteKeys, key: JSON.stringify([...noteKeys].sort()) });
  }
  for (const group of groups) {
    if (groups.some(other => other.key !== group.key && [...other.noteKeys].some(key => group.noteKeys.has(key)))) throw reviewHold('Overlapping DN reference groups require allocation review before pushing.');
    const available = [...group.noteKeys].flatMap(key => notesByIdentity.get(key));
    for (const payload of group.line.proposedPayloads || []) {
      const quantity = available.filter(dn => String(dn.jobCardNo) === String(payload.jobCardNo) && String(dn.itemName).trim().toLowerCase() === String(payload.itemName).trim().toLowerCase()).reduce((sum, dn) => sum + Number(dn.dispatchQty), 0);
      const matchingLines = groups.filter(other => other.key === group.key).map(other => other.line);
      const invoiced = matchingLines.flatMap(other => other.proposedPayloads || []).filter(other => String(other.jobCardNo) === String(payload.jobCardNo) && String(other.itemName).trim().toLowerCase() === String(payload.itemName).trim().toLowerCase()).reduce((sum, other) => sum + Number(other.dispatchQty), 0);
      if (!Number.isFinite(quantity) || !Number.isFinite(invoiced) || Math.abs(quantity - invoiced) > 0.000001) throw reviewHold('The linked DN item quantity does not match the invoice allocation. Review the allocation before pushing.');
    }
  }
  return [...verified.values()];
}

