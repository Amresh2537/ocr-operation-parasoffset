function reference(text, pattern) {
  return String(text || '').match(pattern)?.[1]?.trim() || '';
}

// Shared by the standalone bridge and server-side rechecks of stored evidence.
export function dispatchReferences(text) {
  const value = String(text || '');
  const dn = value.match(/\b(?:AGAINST\s+)?(?:DELIVERY\s*NOTE|D\.?N\.?)\s*(?:(?:NO\.?|REF(?:ERENCE)?\.?)\s*)?[:,#-]*\s*((?=[A-Z0-9/-]*\d)[A-Z0-9][A-Z0-9/-]*(?:\s*[,;]\s*(?=[A-Z0-9/-]*\d)[A-Z0-9][A-Z0-9/-]*)*)/i);
  return {
    jobReference: reference(value, /\b(?:JOB(?:\s*NO\.?)?|JC)\s*[:#-]*\s*(\d+)/i),
    serialReference: reference(value, /\b(?:S\.?\s*NO\.?|SERIAL(?:\s*NO\.?)?)\s*[:#-]*\s*([A-Z0-9][A-Z0-9/-]*)/i),
    challanNo: reference(value, /(?:D[EI]SPATCH\s*(?:DOC(?:UMENT)?\.?|CHALLAN)\s*NO\.?|CHALLAN\s*NO\.?)\s*[:#-]*\s*([A-Z0-9][A-Z0-9/, -]{0,80})/i).split(/\s{2,}|\b(?:DATE|DT|BUYER|S\.?NO|JOB|DELIVERY\s+NOTE|MODE|DESPATCHED|DISPATCHED)\b/i)[0].trim(),
    linkedDnNos: dn ? dn[1].split(/\s*[,;]\s*/).join(', ') : '',
  };
}

export function dispatchSourceReferences(line) {
  const rawText = [line.itemName, line.description, line.source?.description, line.source?.stockItemName, line.source?.narration, line.source?.orderTerms].filter(Boolean).join(' ');
  const refs = dispatchReferences(rawText);
  return { ...line, rawText,
    ...Object.fromEntries(Object.entries(refs).map(([key, value]) => [key, String(line[key] || '').trim() === '-' ? value : line[key] || value])),
    ...(line.overrides?.values || {}),
  };
}
