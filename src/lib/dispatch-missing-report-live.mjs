import { dispatchDocumentIdentity } from './dispatch-document-identity.mjs';
import { effectiveDispatchSource } from './dispatch-effective-source.mjs';
import { staticDispatchPartyKey } from './dispatch-party-name.mjs';
import { parseClientAliases } from './dispatch-client-aliases.mjs';
import { fiscalStart } from './dispatch-fiscal-year.mjs';
import { normalizeDispatchText } from './dispatch-rules.mjs';

const text = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase();
const number = value => value == null || String(value).trim() === '' ? NaN : Number(String(value).replaceAll(',', ''));
const id = row => String(row._id || row.id);
const refs = value => String(value || '').split(/[,;\s]+/).map(text).filter(Boolean);
const fail = message => Object.assign(Error(message), { status: 503, reasonCode: 'MISSING_REPORT_ERP_INCOMPLETE' });
const snapshotFields = ['id', 'invoiceNo', 'dnNo', 'challanNo', 'dispatchDate', 'dispatchType', 'partyName', 'itemName', 'itemCode',
  'jobCardNo', 'jobCardId', 'serialNumber', 'serialReference', 'dispatchQty', 'effectiveQty', 'unit', 'jobValue', 'companyKey'];
const snapshot = row => JSON.stringify(snapshotFields.map(field => row[field] ?? null));

// Index year variations as possible matches; never treat them as absent.
const referenceKey = value => text(value).replace(/[/-](?:20)?\d{2}[-/](?:20)?\d{2}$/, '');
function ledgerIndex(transactions) {
  const invoice = new Map(), delivery = new Map(), challan = new Map();
  const add = (index, key, tx) => { if (key) { if (!index.has(key)) index.set(key, []); index.get(key).push(tx); } };
  for (const tx of transactions) {
    add(invoice, referenceKey(tx.invoiceNo), tx); add(delivery, referenceKey(tx.dnNo), tx); add(challan, text(tx.challanNo), tx);
  }
  return { invoice, delivery, challan };
}
function printedYear(reference) {
  const match = text(reference).match(/[/-](\d{4}|\d{2})[-/](\d{4}|\d{2})$/);
  if (!match) return null;
  const start = Number(match[1]) + (match[1].length === 2 ? 2000 : 0);
  const end = Number(match[2]) + (match[2].length === 2 ? 2000 : 0);
  return end === start + 1 ? start : null;
}
function sameDocumentReference(source, identity, tx) {
  const saved = identity.delivery ? tx.dnNo : tx.invoiceNo;
  if (text(identity.documentNumber) === text(saved)) return true;
  if (referenceKey(identity.documentNumber) !== referenceKey(saved)) return false;
  const sourceYear = printedYear(identity.documentNumber), savedYear = printedYear(saved), year = fiscalStart(source.voucherDate);
  return (sourceYear === null || sourceYear === year) && (savedYear === null || savedYear === year)
    && (sourceYear !== null || savedYear !== null);
}
function dateCompatible(source, tx, delivery) {
  const date = String(tx.dispatchDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))) return false;
  if (delivery) return date === source.voucherDate;
  if (date > source.voucherDate) return false;
  const sourceYear = printedYear(dispatchDocumentIdentity(source).documentNumber), savedYear = printedYear(tx.invoiceNo);
  const year = fiscalStart(source.voucherDate);
  if (sourceYear !== null && sourceYear !== year) return false;
  // A year-qualified ERP invoice can bill an older physical delivery. An
  // unqualified ERP number cannot supply that year from the JC/dispatch date.
  return savedYear !== null ? savedYear === year : fiscalStart(date) === year;
}
function itemMatches(source, tx, { exactQuantity = true } = {}) {
  const code = text(source.itemCode), otherCode = text(tx.itemCode);
  if (code && otherCode && code !== otherCode) return false;
  const title = normalizeDispatchText(tx.itemName);
  const titles = [source.itemName, ...String(source.description || '').split(/\r?\n/)].map(normalizeDispatchText);
  const isbn = /^\d{10}(?:\d{3})?$/.test(otherCode) && String(source.description || '').match(/\bISBN(?:-1[03])?\s*[:#-]?\s*([\dX][\dX -]{8,20}[\dX])/i)?.[1]?.replace(/[ -]/g, '') === otherCode;
  if (!(code && otherCode && code === otherCode) && !isbn && (!title || !titles.includes(title))) return false;
  if (!code && !isbn && !source.jobReference && !source.serialReference && /^(?:printed (?:books?|sheets?|boxes|material)|printed matter)$/.test(title)) return false;
  if (!(number(source.quantity) > 0) || !(number(tx.dispatchQty) > 0) || exactQuantity && number(source.quantity) !== number(tx.dispatchQty)) return false;
  if (source.unit && (!tx.unit || text(source.unit) !== text(tx.unit))) return false;
  if (source.jobReference && number(source.jobReference) !== number(tx.jobCardNo)) return false;
  const serial = tx.serialNumber ?? tx.serialReference;
  if (source.serialReference && serial && text(source.serialReference) !== text(serial)) return false;
  return true;
}
function invoiceValueMatches(source, tx) {
  const expected = number(source.invoiceBilling?.jobValue ?? source.amount), saved = number(tx.jobValue);
  return !Number.isFinite(expected) || !Number.isFinite(saved) || Math.abs(expected - saved) <= .01;
}
function invoiceLinksMatch(source, tx) {
  const expected = refs(source.linkedDnNos);
  const saved = refs([tx.dnNo, tx.linkedDnNos, tx.challanNo].filter(Boolean).join(', '));
  return expected.every(ref => saved.includes(ref));
}
function unsettled(row) {
  return ['POSTING', 'VERIFICATION_REQUIRED'].includes(row.processingState)
    || ['PENDING', 'SUBMITTING'].includes(row.manualSubmission?.status)
    || [row.entryEdit?.status, row.amendment?.status].includes('VERIFICATION_REQUIRED');
}

// Pure, report-only classification. These results never authorize ERP posting.
export function classifyFreshMissingRows(rows, ledgers, checkedAt) {
  const checks = new Map(), claims = new Map(), owners = new Map();
  const indexes = new Map([...ledgers].map(([party, ledger]) => [party, ledgerIndex(ledger.transactions)]));
  for (const row of rows.filter(row => row.quantityRole !== 'charge_only')) {
    const source = effectiveDispatchSource(row), identity = dispatchDocumentIdentity(source);
    const key = JSON.stringify([staticDispatchPartyKey(source.partyName), identity.delivery, text(identity.documentNumber)]);
    if (!owners.has(key)) owners.set(key, new Set());
    owners.get(key).add(row.companyKey || '');
  }
  for (const row of rows) {
    if (row.quantityRole === 'charge_only') continue;
    const source = effectiveDispatchSource(row), identity = dispatchDocumentIdentity(source);
    const ledger = ledgers.get(row.partyName);
    if (!ledger) throw fail('A selected client was not checked in ERP. No partial missing-entry report was generated.');
    const sameClient = tx => ledger.partyKeys.has(staticDispatchPartyKey(tx.partyName));
    const sameCompany = tx => !tx.companyKey || String(tx.companyKey) === String(row.companyKey);
    const index = indexes.get(row.partyName);
    const candidates = (identity.delivery ? index.delivery : index.invoice).get(referenceKey(identity.documentNumber)) || [];
    const sameDocument = candidates.filter(tx => sameDocumentReference(source, identity, tx));
    const matched = sameDocument.filter(tx => sameClient(tx) && sameCompany(tx) && itemMatches(source, tx) && dateCompatible(source, tx, identity.delivery)
      && (identity.delivery ? ['Delivery Note', 'Invoice'].includes(tx.dispatchType) && number(tx.effectiveQty) > 0 && number(tx.effectiveQty) === number(tx.dispatchQty)
        : ['Invoice', 'Only for Invoice'].includes(tx.dispatchType) && invoiceValueMatches(source, tx) && invoiceLinksMatch(source, tx)));
    const linkedRefs = refs(source.linkedDnNos);
    const linkedPool = [...new Map([
      ...linkedRefs.flatMap(ref => [...(index.delivery.get(referenceKey(ref)) || []), ...(index.challan.get(ref) || [])]),
      ...(identity.explicitTransactionKey ? index.challan.get(text(identity.transactionKey)) || [] : []),
    ].map(tx => [String(tx.id), tx])).values()];
    const linked = identity.delivery ? [] : linkedPool.filter(tx => sameClient(tx) && sameCompany(tx)
      && (linkedRefs.some(ref => ref === text(tx.dnNo) || ref === text(tx.challanNo))
        || identity.explicitTransactionKey && text(tx.challanNo) === text(identity.transactionKey))
      && ['Invoice', 'Delivery Note'].includes(tx.dispatchType) && number(tx.effectiveQty) > 0 && number(tx.effectiveQty) === number(tx.dispatchQty)
      && itemMatches(source, tx, { exactQuantity: false })
      && /^\d{4}-\d{2}-\d{2}/.test(String(tx.dispatchDate || '')) && String(tx.dispatchDate).slice(0, 10) <= source.voucherDate);
    const key = JSON.stringify([staticDispatchPartyKey(source.partyName), identity.delivery, text(identity.documentNumber)]);
    const crossCompany = owners.get(key)?.size > 1 && [...matched, ...linked].some(tx => !tx.companyKey);
    const yearAmbiguity = !identity.delivery && printedYear(identity.documentNumber) === null
      && sameDocument.filter(tx => sameClient(tx) && sameCompany(tx) && itemMatches(source, tx)).length > 1;
    const linkedOwnershipConflict = linked.some(tx => tx.invoiceNo && text(tx.invoiceNo) !== text(identity.invoiceNo));
    const linkedAllocationConflict = linked.length > 0 && (Math.abs(linked.reduce((sum, tx) => sum + number(tx.dispatchQty), 0) - number(source.quantity)) > .000001
      || linkedRefs.some(ref => !linked.some(tx => ref === text(tx.dnNo) || ref === text(tx.challanNo))));
    let state = 'Not entered', reason = identity.delivery ? 'Fresh ERP check found no delivery note with this reference for the selected client.'
      : linked.length ? 'Invoice entry pending; a matching physical delivery is already recorded. Do not dispatch the quantity again.'
        : 'Fresh ERP check found no invoice with this reference for the selected client.';
    if (unsettled(row)) { state = 'Verification pending'; reason = 'A previous ERP write or edit is awaiting verification. This report does not resend it.'; }
    else if (!identity.documentNumber || !source.partyName || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(source.voucherDate || '')) {
      state = 'Check required'; reason = 'The source document number, client or date is missing.';
    } else if (crossCompany) { state = 'Check required'; reason = 'The same document reference occurs in multiple source companies; ERP company ownership must be verified.'; }
    else if (yearAmbiguity) { state = 'Check required'; reason = 'This invoice number is reused across ERP entries without a printed financial year. Confirm its exact invoice and JC year.'; }
    else if (linkedOwnershipConflict) { state = 'Check required'; reason = 'A linked physical delivery already belongs to another invoice. Reconcile its ownership before bulk entry.'; }
    else if (linkedAllocationConflict) { state = 'Check required'; reason = 'The linked physical deliveries do not uniquely cover the source references and quantity. Confirm the allocation before bulk entry.'; }
    else if (matched.length === 1) { state = 'Entered'; reason = 'Fresh ERP check matched this document, client, item and quantity.'; }
    else if (candidates.length) { state = 'Check required'; reason = 'ERP has this document reference or a year variation, but its year, client, item, quantity, value or allocation needs confirmation.'; }
    else if (row.erpTransactionId || ['POSTED', 'ALREADY_RECORDED', 'SOURCE_CHANGED_AFTER_POST'].includes(row.processingState)) {
      state = 'Check required'; reason = 'The app previously recorded this item, but the fresh ERP lookup did not confirm it. Review the existing entry before another save.';
    } else if (['FORCE_CLOSED', 'REJECTED'].includes(row.processingState)) {
      state = 'Check required'; reason = `ERP entry is not confirmed, but this item was ${row.processingState === 'FORCE_CLOSED' ? 'force closed' : 'rejected'}. Review its remarks before bulk entry.`;
    }
    const hintRows = crossCompany || yearAmbiguity || linkedOwnershipConflict || linkedAllocationConflict ? []
      : linked.length ? linked : sameDocument.filter(tx => sameClient(tx) && sameCompany(tx) && itemMatches(source, tx) && dateCompatible(source, tx, identity.delivery));
    const jobs = [...new Set(hintRows.map(tx => String(tx.jobCardNo || '')).filter(Boolean))];
    const serials = [...new Set(hintRows.map(tx => String(tx.serialNumber || tx.serialReference || '')).filter(Boolean))];
    const candidateIds = [...new Set([...candidates, ...linked].map(tx => String(tx.id)))].join(', ');
    checks.set(id(row), { state, reason, checkedAt: ledger.checkedAt || checkedAt, candidateIds,
      matchedIds: state === 'Entered' ? String(matched[0].id) : '',
      suggestedJob: jobs.length === 1 ? jobs[0] : '', suggestedSerial: jobs.length === 1 && serials.length === 1 ? serials[0] : '',
      mappedJob: state === 'Entered' ? matched[0].jobCardNo || '' : '',
      mappedSerial: state === 'Entered' ? matched[0].serialNumber || matched[0].serialReference || '' : '' });
    if (state === 'Entered') {
      const claim = `${identity.delivery ? 'DN' : 'INV'}:${matched[0].id}`;
      if (!claims.has(claim)) claims.set(claim, []);
      claims.get(claim).push(id(row));
    }
  }
  // A physical DN and its invoice may share a row. Two source invoice items
  // cannot independently claim the same ERP transaction as fully entered.
  for (const ids of claims.values()) if (ids.length > 1) for (const lineId of ids) {
    const check = checks.get(lineId);
    check.state = 'Check required'; check.reason = 'Multiple source items claim the same ERP transaction. Confirm the allocation before bulk entry.';
    check.matchedIds = ''; check.mappedJob = ''; check.mappedSerial = '';
  }
  return checks;
}

export async function freshMissingReportChecks(rows, { listTransactions, getAliases, signal }) {
  const parties = [...new Set(rows.filter(row => row.quantityRole !== 'charge_only').map(row => row.partyName))];
  const ledgers = new Map();
  let next = 0, failure, ledgerRows = 0;
  await Promise.all(Array.from({ length: Math.min(4, parties.length) }, async () => {
    while (!failure && next < parties.length) {
      const party = parties[next++];
      try {
        signal?.throwIfAborted();
        if (!party) throw fail('A source client name is missing. Correct it before requesting a complete fresh comparison.');
        const aliases = parseClientAliases(await getAliases(party, { signal }));
        const names = [...new Set([party, ...aliases])], transactions = new Map();
        for (const name of names) {
          signal?.throwIfAborted();
          // No FY/date restriction: a current invoice can bill an older DN/JC.
          const found = await listTransactions({ partyName: name }, { signal });
          if (!Array.isArray(found)) throw fail('ERP returned an invalid client ledger.');
          for (const tx of found) {
            if (!tx || !/^\d+$/.test(String(tx.id)) || !Number.isSafeInteger(Number(tx.id)) || Number(tx.id) <= 0)
              throw fail('ERP history contains an item without a valid immutable ID.');
            const previous = transactions.get(String(tx.id));
            if (previous && snapshot(previous) !== snapshot(tx)) throw fail('ERP history changed between alias lookups. Run the comparison again.');
            transactions.set(String(tx.id), tx);
            if (transactions.size > 50000) throw fail('This client history is too large for a complete comparison.');
          }
        }
        ledgerRows += transactions.size;
        if (ledgerRows > 100000) throw fail('Select fewer clients to compare complete ERP history.');
        ledgers.set(party, { transactions: [...transactions.values()], partyKeys: new Set(names.map(staticDispatchPartyKey)), checkedAt: new Date().toISOString() });
      } catch (error) { failure ||= error; }
    }
  }));
  if (failure) throw fail(`Fresh ERP comparison could not complete (${failure.code || failure.reasonCode || failure.name || 'ERP read failed'}). No partial missing-entry download was generated. Check the connection or reduce the client selection.`);
  signal?.throwIfAborted();
  return classifyFreshMissingRows(rows, ledgers, new Date().toISOString());
}
