const present = value => value !== undefined && value !== null && String(value).trim() !== '';
const number = value => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 20 }).format(Number(value));
export const sourceNumber = value => !present(value) ? '—' : Number.isFinite(Number(value)) ? number(value) : String(value);

export function sourceQuantity(line) {
  if (!line) return '—';
  const unit = line.unit || String(line.quantityText || '').replace(/^[+-]?[\d,.]+\s*/, '').trim();
  if (present(line.quantity) && Number.isFinite(Number(line.quantity))) return [number(line.quantity), unit].filter(Boolean).join(' ');
  return line.quantityText || '—';
}

export function dispatchSourceView(source) {
  const lines = source?.lines || [];
  const identityMatches = source?.selectedLineIdentity ? lines.flatMap((line, index) => line.lineIdentity === source.selectedLineIdentity ? [index] : []) : [];
  // Older vouchers can repeat Tally's "Not Applicable" identity. Their saved
  // row index is the only way to distinguish those items.
  const index = identityMatches.length === 1 ? identityMatches[0]
    : Number.isInteger(source?.selectedLineIndex) ? source.selectedLineIndex : identityMatches[0] ?? -1;
  const item = lines[index] || null;
  const evidence = item?.references || item?.detailedJsonEvidence || {};
  const refs = [
    ['Challan', item?.challanNo || source?.challanNo || source?.erpChallanNo],
    ['JOB', item?.jobReference || evidence.jobNumbers?.join(', ')],
    ['S.No.', item?.serialReference || evidence.serialNumbers?.join(', ')],
    ['PO', item?.poNumber], ['LOT', item?.lotReference || evidence.lotNumbers?.join(', ')],
    ['Against DN', item?.linkedDnNos || source?.linkedDnNos], ['Reference', source?.reference],
  ];
  return { index, item, quantity: sourceQuantity(item),
    received: refs.filter(([, value]) => present(value)).map(([label, value]) => ({ label, value })),
    missing: item ? refs.filter(([label, value]) => ['JOB', 'S.No.'].includes(label) && !present(value)).map(([label]) => label) : [],
    optionalMissing: refs.filter(([label, value]) => ['PO', 'LOT', 'Reference'].includes(label) && !present(value)).map(([label]) => label),
  };
}
