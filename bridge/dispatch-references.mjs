// A reviewer confirmation belongs to one source line and one selected ERP
// allocation. Editing its identity retires the confirmation automatically.
export function confirmedDispatchBuyer(row) {
  const proof = row.overrides?.buyerConfirmation, values = row.overrides?.values || {};
  if (!proof?.by?.userId || proof.by.type !== 'user' || !proof.erpPartyName) return null;
  const same = (a, b) => String(a ?? '').trim() === String(b ?? '').trim();
  if (!same(proof.lineId, row._id || row.id) || !same(proof.companyKey, row.companyKey)
    || !same(proof.voucherGuid, row.voucherGuid) || !same(proof.sourceAlterId, row.sourceAlterId)
    || !same(proof.sourceFingerprint, row.sourceFingerprint) || !same(proof.sourcePartyName, row.partyName)
    || !same(proof.jobNo, values.jobCardNo ?? row.jobReference)
    || !same(proof.serialReference, values.serialReference ?? row.serialReference)
    || !same(proof.orderId, values.orderId)) return null;
  return proof.erpPartyName;
}

export function effectiveDispatchSource(row) {
  const match = row.linkedInvoiceMatch;
  if (match?.sourceFingerprint && match.sourceFingerprint === row.sourceFingerprint) row = { ...row,
    jobReference: row.jobReference || match.jobCardNo, serialReference: row.serialReference || match.serialReference,
    ...(!/delivery|^dn$/i.test(row.voucherTypeName || '') && match.inferredDnNo && !row.linkedDnNos
      ? { linkedDnNos: match.inferredDnNo } : {}),
    learnedProductName: match.itemName };
  const dispatchDocumentNumber = String(row.dispatchDocumentNumber || row.invoiceContext?.dispatchDocumentNumber
    || row.source?.invoice?.dispatchDocumentNumber || row.sourceOriginal?.dispatchDocumentNumber || '').trim();
  const values = row.overrides?.values || {};
  return { ...row, dispatchDocumentNumber, challanNo: row.challanNo || dispatchDocumentNumber, ...values,
    ...(confirmedDispatchBuyer(row) ? { partyName: confirmedDispatchBuyer(row) } : {}),
    ...(values.jobCardNo !== undefined ? { jobReference: String(values.jobCardNo) } : {}) };
}

function reference(text, pattern) {
  return String(text || '').match(pattern)?.[1]?.trim() || '';
}

// Shared by the standalone bridge and server-side rechecks of stored evidence.
export function dispatchReferences(text) {
  const value = String(text || '');
  const dn = value.match(/\b(?:AGAINST\s+)?(?:DELIVERY\s*(?:NOTE|CHALLAN)|D\s*[./]?\s*N\.?)\s*(?:(?:NO\.?|REF(?:ERENCE)?\.?)\s*)?[:,#-]*\s*((?=[A-Z0-9/-]*\d)[A-Z0-9][A-Z0-9/-]*)/i);
  const linked = dn ? [dn[1]] : [];
  if (dn) {
    const prefix = dn[1].match(/^[A-Z][A-Z0-9._-]*\//i)?.[0].toUpperCase();
    let remaining = value.slice(dn.index + dn[0].length);
    while (true) {
      const next = remaining.match(/^(\s*[,;]\s*|\s+)((?=[A-Z0-9/-]*\d)[A-Z0-9][A-Z0-9/-]*)/i);
      if (!next) break;
      // Wrapped lists retain their document prefix. Do not swallow the next
      // invoice number, PO reference, JOB or date after the delivery-note list.
      if (prefix ? !next[2].toUpperCase().startsWith(prefix) : !/[,;]/.test(next[1])) break;
      linked.push(next[2]);
      remaining = remaining.slice(next[0].length);
    }
  }
  return {
    jobReference: reference(value, /\b(?:JOB(?:\s*NO\.?)?|JC|JO(?=\s*[:#-]))\s*[:#-]*\s*(\d+)/i),
    serialReference: reference(value, /\b(?:S\.?\s*NO\.?|SERIAL(?:\s*NO\.?)?)\s*[:#-]*\s*([A-Z0-9][A-Z0-9/-]*)/i),
    challanNo: reference(value, /(?:D[EI]SPATCH\s*(?:DOC(?:UMENT)?\.?|CHALLAN)\s*NO\.?|CHALLAN\s*NO\.?)\s*[:#-]*\s*([A-Z0-9][A-Z0-9/, -]{0,80})/i).split(/\s{2,}|\b(?:DATE|DT|BUYER|S\.?NO|JOB|DELIVERY\s+NOTE|MODE|DESPATCHED|DISPATCHED)\b/i)[0].trim(),
    linkedDnNos: linked.join(', '),
  };
}

export function dispatchSourceReferences(line) {
  line = effectiveDispatchSource(line);
  const rawText = [line.itemName, line.description, line.source?.description, line.source?.stockItemName, line.source?.narration, line.source?.orderTerms].filter(Boolean).join(' ');
  const refs = dispatchReferences(rawText);
  return { ...line, rawText,
    ...Object.fromEntries(Object.entries(refs).map(([key, value]) => [key, String(line[key] || '').trim() === '-' ? value : line[key] || value])),
    ...(line.overrides?.values || {}),
  };
}
