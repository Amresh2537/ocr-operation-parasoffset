import { createHash } from 'node:crypto';
import { invoiceHeaderDetails, invoiceItemDetails, xmlValues } from '../../bridge/invoice-details.mjs';
import { dispatchReferences } from '../../bridge/dispatch-references.mjs';
import { expandDispatchSources } from './dispatch-source-compression.mjs';
import { effectiveDispatchSource } from './dispatch-effective-source.mjs';

// Normalize the raw export on the server too, so installed bridges can keep
// sending the complete XML without an installer update for every tag alias.
export function normalizeTallySource(document) {
  document = expandDispatchSources(document);
  const header = effectiveDispatchSource({ ...document, overrides: undefined });
  if (header.dispatchDocumentNumber) document = { ...document, dispatchDocumentNumber: header.dispatchDocumentNumber,
    challanNo: document.challanNo || header.dispatchDocumentNumber };
  document = { ...document, lines: document.lines.map(line => {
    const number = effectiveDispatchSource({ ...line, overrides: undefined }).dispatchDocumentNumber || header.dispatchDocumentNumber;
    return number ? { ...line, dispatchDocumentNumber: number, challanNo: line.challanNo || number } : line;
  }) };
  if (!document.source?.tallyXml && !document.lines.some(line => line.source?.tallyXml)) return document;
  const parsed = invoiceHeaderDetails(document.source?.tallyXml);
  const received = Object.fromEntries(Object.entries(parsed).filter(([, value]) => Array.isArray(value) ? value.length : value !== ''));
  const headerEvidence = ['REFERENCE', 'NARRATION', 'BASICORDERTERMS', 'BASICORDERREF'].flatMap(tag => xmlValues(document.source?.tallyXml, tag)).join('\n');
  const headerRefs = dispatchReferences(headerEvidence);
  const challanNo = document.challanNo || parsed.dispatchDocumentNumber || headerRefs.challanNo || '';
  const lines = document.lines.map(line => {
    const descriptions = xmlValues(line.source?.tallyXml, 'BASICUSERDESCRIPTION');
    const fullDescription = descriptions.join('\n');
    // An older bridge kept only the first description block. Expand it from
    // this item's XML, never from another inventory row or a conflicting value.
    const description = fullDescription && (!line.description || fullDescription.startsWith(`${line.description}\n`)) ? fullDescription : line.description;
    const itemEvidence = [line.itemName, description, ...['BASICUSERDESCRIPTION', 'NARRATION'].flatMap(tag => xmlValues(line.source?.tallyXml, tag))].filter(Boolean).join('\n');
    const itemRefs = dispatchReferences(itemEvidence);
    const refs = dispatchReferences(`${itemEvidence}\n${headerEvidence}`);
    const itemChallan = ['BASICSHIPDOCUMENTNO', 'DISPATCHDOCNO', 'CHALLANNO'].flatMap(tag => xmlValues(line.source?.tallyXml, tag))[0];
    const details = invoiceItemDetails(line.source?.tallyXml, description);
    const receivedDetails = Object.fromEntries(Object.entries(details).filter(([, value]) => Array.isArray(value) ? value.length : value !== ''));
    return { ...line, ...(description !== line.description ? { description } : {}),
      source: { ...line.source, ...(description !== line.description ? { description } : {}), details: { ...line.source?.details, ...receivedDetails } },
      challanNo: line.challanNo || itemChallan || itemRefs.challanNo || challanNo,
      poNumber: line.poNumber || details.orderNumbers[0] || parsed.poNumber || '',
      jobReference: line.jobReference || refs.jobReference,
      serialReference: line.serialReference && line.serialReference !== '-' ? line.serialReference : refs.serialReference,
      linkedDnNos: line.linkedDnNos || itemRefs.linkedDnNos || document.linkedDnNos || headerRefs.linkedDnNos };
  });
  return { ...document, lines, challanNo, linkedDnNos: document.linkedDnNos || headerRefs.linkedDnNos,
    source: { ...document.source, invoice: { ...document.source?.invoice, ...received } } };
}

export function normalizeStoredDispatchLine(line) {
  return normalizeTallySource({ source: {}, challanNo: line.sourceOriginal?.voucherChallanNo || '',
    linkedDnNos: line.sourceOriginal?.voucherLinkedDnNos || '', lines: [line] }).lines[0];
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
  header.source = expandDispatchSources(document.source || {});
  return createHash('sha256').update(JSON.stringify(canonical({ header, line: expandDispatchSources(line) }))).digest('hex');
}

export function dispatchLineSourceChanged(existing, incoming, line, prior) {
  prior = expandDispatchSources(prior);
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
