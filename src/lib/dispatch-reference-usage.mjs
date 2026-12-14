const text = value => String(value ?? '').normalize('NFKC').trim();
const key = value => text(value).toUpperCase();
const tokens = value => text(value).split(/[,;\s]+/).filter(Boolean);

export function dispatchUsageReferences({ challanNo, dnNo, linkedDnNos } = {}) {
  return [...new Map([
    ...tokens(challanNo).map(value => ({ type: 'Challan', value })),
    ...tokens(dnNo).map(value => ({ type: 'D/N', value })),
    ...tokens(linkedDnNos).map(value => ({ type: 'D/N', value })),
  ].map(ref => [`${ref.type}:${key(ref.value)}`, ref])).values()];
}

// A reference match establishes usage only, never duplicate goods or permission
// to post. Preserve the recorded buyer/job so reuse elsewhere is visible.
export function dispatchReferenceUsage(references, transactions) {
  return references.map(reference => {
    const fields = reference.type === 'Challan' ? ['challanNo'] : ['dnNo', 'linkedDnNos'];
    const matches = transactions.filter(row => row.id != null && fields.some(field =>
      tokens(row[field]).some(value => key(value) === key(reference.value))));
    const unique = [...new Map(matches.map(row => [String(row.id), row])).values()];
    return { ...reference, count: unique.length, entries: unique.slice(0, 10).map(row => ({
      id: row.id, invoiceNo: row.invoiceNo, dnNo: row.dnNo, challanNo: row.challanNo,
      jobCardNo: row.jobCardNo, partyName: row.partyName, itemName: row.itemName,
      dispatchDate: row.dispatchDate,
    })) };
  });
}
