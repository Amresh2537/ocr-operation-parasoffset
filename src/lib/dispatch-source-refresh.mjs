import { createHash } from 'node:crypto';
import { invoiceHeaderDetails } from '../../bridge/invoice-details.mjs';

// Normalize the raw export on the server too, so installed bridges can keep
// sending the complete XML without an installer update for every tag alias.
export function normalizeTallySource(document) {
  if (!document.source?.tallyXml) return document;
  const parsed = invoiceHeaderDetails(document.source.tallyXml);
  const received = Object.fromEntries(Object.entries(parsed).filter(([, value]) => Array.isArray(value) ? value.length : value !== ''));
  return { ...document, source: { ...document.source, invoice: { ...document.source.invoice, ...received } } };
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
