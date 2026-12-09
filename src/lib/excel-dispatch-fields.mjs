const unique = values => [...new Set(values)];
const captures = (text, expression) => unique([...text.matchAll(expression)].map(match => match[1]));

export function excelItemReferences(line) {
  const text = `${line.itemName || ''}\n${line.description || ''}`;
  const jobs = captures(text, /\b(?:JOB(?:\s*NO\.?)?|JC|JO(?=\s*[:#-]))\s*[:;#.\-]*\s*(\d+)/gi);
  const serials = captures(text, /\bS\.?\s*No\.?\s*[:;#.-]*\s*([A-Z0-9][A-Z0-9/-]*)/gi);
  const lots = captures(text, /\bLOT\s*(?:NO\.?)?\s*[:;#.-]*\s*([A-Z0-9][A-Z0-9/-]*)/gi);
  const pairs = [...text.matchAll(/\bS\.?\s*No\.?\s*[:;#.-]*\s*([A-Z0-9][A-Z0-9/-]*)\s*[,;]?\s*(?:JOB(?:\s*NO\.?)?|JC|JO(?=\s*[:#-]))\s*[:;#.\-]*\s*(\d+)/gi)]
    .map(match => ({ serial: match[1], job: match[2] }));
  return { jobs, serials, lots, pairs, allocationRequired: jobs.length > 1 || serials.length > 1 || lots.length > 1 };
}

export function excelDispatchFields(document, line) {
  const refs = excelItemReferences(line);
  const fields = {
    voucherNumber: document.voucherNumber, voucherTypeName: document.voucherTypeName,
    voucherDate: document.date, partyName: document.partyName,
    itemName: line.itemName, description: line.description || '', quantity: line.quantity,
    quantityText: line.quantityText || '', unit: line.unit || '', rate: line.rate ?? '', amount: line.amount ?? '',
    jobReference: refs.jobs.length === 1 ? refs.jobs[0] : '',
    serialReference: refs.serials.length === 1 ? refs.serials[0] : '',
    lotReference: refs.lots.length === 1 ? refs.lots[0] : '',
    poNumber: line.poNumber || document.poNumber || '',
    challanNo: line.challanNo || document.challanNo || '',
    linkedDnNos: line.linkedDnNos || document.linkedDnNos || '',
  };
  return { fields, refs };
}

export function missingExcelDispatchFields(fields, refs) {
  return Object.keys(fields).filter(key => {
    if (key === 'quantityText') return false;
    // A printed multi-value field is ambiguous, not absent.
    if (key === 'jobReference' && refs.jobs.length) return false;
    if (key === 'serialReference' && refs.serials.length) return false;
    if (key === 'lotReference' && refs.lots.length) return false;
    return fields[key] == null || String(fields[key]).trim() === '';
  });
}
