import { createHash } from 'node:crypto';
import { invoiceHeaderDetails, xmlValues } from '../../bridge/invoice-details.mjs';
import { dispatchReferences } from '../../bridge/dispatch-references.mjs';

// Normalize the raw export on the server too, so installed bridges can keep
// sending the complete XML without an installer update for every tag alias.
export function normalizeTallySource(document) {
  if (!document.source?.tallyXml) return document;
  const parsed = invoiceHeaderDetails(document.source.tallyXml);
  const received = Object.fromEntries(Object.entries(parsed).filter(([, value]) => Array.isArray(value) ? value.length : value !== ''));
  const headerEvidence = ['REFERENCE', 'NARRATION', 'BASICORDERTERMS', 'BASICORDERREF'].flatMap(tag => xmlValues(document.source.tallyXml, tag)).join('\n');
  const headerRefs = dispatchReferences(headerEvidence);
  const lines = document.lines.map(line => {
    const itemEvidence = [line.itemName, line.description, ...['BASICUSERDESCRIPTION', 'NARRATION'].flatMap(tag => xmlValues(line.source?.tallyXml, tag))].filter(Boolean).join('\n');
    const itemRefs = dispatchReferences(itemEvidence);
    const refs = dispatchReferences(`${itemEvidence}\n${headerEvidence}`);
    return { ...line, jobReference: line.jobReference || refs.jobReference,
      serialReference: line.serialReference || refs.serialReference,
      linkedDnNos: line.linkedDnNos || itemRefs.linkedDnNos || document.linkedDnNos || headerRefs.linkedDnNos };
  });
  return { ...document, lines, linkedDnNos: document.linkedDnNos || headerRefs.linkedDnNos,
    source: { ...document.source, invoice: { ...document.source.invoice, ...received } } };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}

// Compare Tally source, never ERP matches, user overrides or review state.
// Same ALTERID can still need refreshing after a bridge parser improvement.
export function dispatchSourceFingerprint(document, line) {
  const header = Object.fromEntries(['voucherGuid', 'voucherTypeName', 'voucherNumber', 'date', 'partyName', 'reference', 'challanNo', 'linkedDnNos']
    .map(key => [key, document[key] || (key === 'date' ? document.voucherDate : '') || '']));
  header.isCancelled = Boolean(document.isCancelled);
  header.isOptional = Boolean(document.isOptional);
  header.source = document.source || {};
  return createHash('sha256').update(JSON.stringify(canonical({ header, line }))).digest('hex');
}

export function dispatchLineSourceChanged(existing, incoming, line, prior) {
  if (!prior) return false;
  if (Number(prior.sourceAlterId) !== incoming.alterId || prior.sourcePresent === false) return true;
  if (prior.sourceFingerprint) return prior.sourceFingerprint !== dispatchSourceFingerprint(incoming, line);
  // Legacy rows have no durable per-row fingerprint. Check their own snapshot
  // as well as the document, since a previous upload can fail after saving the
  // document but before updating all of its item rows.
  if (prior.sourceOriginal) {
    for (const [key, value] of Object.entries(line)) {
      if (JSON.stringify(canonical(prior.sourceOriginal[key])) !== JSON.stringify(canonical(value))) return true;
    }
  }
  const oldLine = existing?.lines?.find(item => item.lineIdentity === line.lineIdentity);
  return !oldLine || dispatchSourceFingerprint(existing, oldLine) !== dispatchSourceFingerprint(incoming, line);
}
