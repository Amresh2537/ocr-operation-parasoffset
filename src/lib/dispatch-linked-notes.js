import "server-only";
import { dispatchSourceReferences } from '../../bridge/dispatch-references.mjs';
import { transactionMatchesPayload, normalizeDispatchText } from './dispatch-rules.mjs';
import { listDispatchTransactions } from './dispatch-erp-client';
const DONE = ['POSTED', 'ALREADY_RECORDED'];
const delivery = value => /delivery|^dn$/i.test(value || '');
const reviewHold = message => Object.assign(new Error(message), { status: 409, code: 'DISPATCH_REVIEW_HOLD' });

// Require exact DN identity and verified quantity evidence before an invoice
// can use a previously received note. Invoice and DN dates can differ.
export async function verifyLinkedNotes(db, lines, { attachTransactionIds = false, readTransactions = listDispatchTransactions } = {}) {
  const verified = new Map();
  const transactionForPayload = new Map();
  const notesByIdentity = new Map(), ledgerByChallan = new Map();
  const ledgerByJob = new Map();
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
        let payloads, evidencePayloads;
        if (dnLines.length && dnLines.every(row => DONE.includes(row.processingState) && row.proposedPayloads?.length)) {
          const targets = lines.filter(other => String(dispatchSourceReferences(other).linkedDnNos || '').split(/[\s,]+/).includes(reference))
            .flatMap(other => other.proposedPayloads || []);
          evidencePayloads = dnLines.flatMap(row => row.proposedPayloads);
          payloads = evidencePayloads.filter(dn => targets.some(target =>
            String(dn.jobCardNo) === String(target.jobCardNo)
            && normalizeDispatchText(dn.itemName) === normalizeDispatchText(target.itemName)
            && normalizeDispatchText(dn.partyName) === normalizeDispatchText(target.partyName)));
          if (!payloads.length) throw reviewHold(`Delivery note ${reference} has no matching invoice products.`);
        } else {
          // A local parser/matching failure does not erase a delivery already
          // recorded in ERP. Verify this invoice's exact product allocations
          // against fresh ERP evidence, independently of unrelated DN items.
          payloads = [];
          const targets = [...new Map(lines.filter(other => String(dispatchSourceReferences(other).linkedDnNos || '').split(/[\s,]+/).includes(reference))
            .flatMap(other => other.proposedPayloads || []).map(target => [JSON.stringify([target.jobCardNo, normalizeDispatchText(target.itemName)]), target])).values()];
          for (const target of targets) {
            const job = String(target.jobCardNo);
            if (!ledgerByJob.has(job)) ledgerByJob.set(job, await readTransactions({ jobCardNo: job }));
            const matches = ledgerByJob.get(job).filter(tx => tx.id != null && ['Delivery Note', 'Invoice'].includes(tx.dispatchType)
              && String(tx.dnNo).trim() === reference && String(tx.jobCardNo) === job
              && normalizeDispatchText(tx.itemName) === normalizeDispatchText(target.itemName)
              && normalizeDispatchText(tx.partyName) === normalizeDispatchText(target.partyName)
              && String(tx.dispatchDate).slice(0, 10) === document.voucherDate
              && document.voucherDate <= line.voucherDate
              && Number(tx.dispatchQty) > 0 && Number(tx.effectiveQty) === Number(tx.dispatchQty)
              && (!tx.invoiceNo || String(tx.invoiceNo).trim() === String(line.voucherNumber).trim())
              && (!tx.unit || !target.unit || normalizeDispatchText(tx.unit) === normalizeDispatchText(target.unit)));
            if (!matches.length) throw reviewHold(`Delivery note ${reference} needs exact ERP product/quantity verification before this invoice.`);
            payloads.push(...matches.map(tx => ({ ...tx, invoiceNo: '', dispatchType: 'Delivery Note' })));
          }
          if (!payloads.length) throw reviewHold(`Delivery note ${reference} has no verified invoice allocation.`);
        }
        const used = new Set();
        for (const payload of evidencePayloads || payloads) {
          if (!ledgerByChallan.has(payload.challanNo)) ledgerByChallan.set(payload.challanNo, await readTransactions({ challanNo: payload.challanNo }));
          const matches = ledgerByChallan.get(payload.challanNo).filter(tx => transactionMatchesPayload(tx, payload, { strictDocument: true }));
          if (matches.length !== 1 || matches[0].id == null || used.has(String(matches[0].id))) throw reviewHold(`Delivery note ${reference} has missing, ambiguous or repeated ERP identity.`);
          if (!Number.isSafeInteger(Number(matches[0].id)) || Number(matches[0].id) <= 0
            || payloads.includes(payload) && matches[0].invoiceNo && String(matches[0].invoiceNo).trim() !== String(line.voucherNumber).trim())
            throw reviewHold(`Delivery note ${reference} has an invalid transaction ID or belongs to another invoice.`);
          used.add(String(matches[0].id));
          transactionForPayload.set(payload, matches[0]);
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
  if (attachTransactionIds) {
    const assignments = [], owners = new Set();
    for (const group of groups) {
      const available = [...group.noteKeys].flatMap(key => notesByIdentity.get(key));
      for (const payload of group.line.proposedPayloads || []) {
        if (payload.dispatchType !== 'Only for Invoice' || !String(payload.invoiceNo || '').trim()
          || String(payload.invoiceNo).trim() !== String(group.line.voucherNumber).trim())
          throw reviewHold('Verified DN transaction links require this invoice number and zero physical invoice billing.');
        const matches = available.filter(dn => String(dn.jobCardNo) === String(payload.jobCardNo)
          && normalizeDispatchText(dn.itemName) === normalizeDispatchText(payload.itemName)
          && normalizeDispatchText(dn.partyName) === normalizeDispatchText(payload.partyName)
          && ['jobCardId', 'dispatchOrderId', 'serialNumber'].every(key => dn[key] == null || payload[key] == null || String(dn[key]) === String(payload[key])));
        const transactions = matches.map(dn => transactionForPayload.get(dn));
        const ids = transactions.map(tx => Number(tx?.id));
        const quantity = matches.reduce((sum, dn) => sum + Number(dn.dispatchQty), 0);
        if (!ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0 || owners.has(id))
          || new Set(ids).size !== ids.length
          || transactions.some(tx => tx?.invoiceNo && String(tx.invoiceNo).trim() !== String(payload.invoiceNo).trim())
          || !Number.isFinite(quantity) || !Number.isFinite(Number(payload.dispatchQty))
          || Math.abs(quantity - Number(payload.dispatchQty)) > 0.000001)
          throw reviewHold('DN transaction IDs cannot be uniquely allocated to this invoice item. Review the allocation before pushing.');
        ids.forEach(id => owners.add(id));
        assignments.push({ payload, ids });
      }
    }
    for (const { payload, ids } of assignments) payload.linkedDnIds = ids;
  }
  return [...verified.values()];
}

