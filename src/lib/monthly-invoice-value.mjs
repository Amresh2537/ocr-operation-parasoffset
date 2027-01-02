// Read only printed document totals. Item amounts and taxable subtotals are
// deliberately excluded because they do not include the complete GST bill.
function cents(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const match = /^([+-]?)(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(value).trim().replaceAll(',', ''));
  if (!match) return null;
  const amount = BigInt(match[2]) * 100n + BigInt((match[3] || '').padEnd(2, '0'));
  return match[1] === '-' ? -amount : amount;
}
const currency = amount => `${amount / 100n}.${String(amount % 100n).padStart(2, '0')}`;

export function monthlyInvoiceValues(record) {
  if (!record) return [];
  const explicit = [record.invoiceContext?.invoiceTotal, record.invoiceTotal, record.source?.invoiceTotal,
    record.source?.invoice?.invoiceTotal].map(cents).filter(value => value != null && value >= 0n);
  if (explicit.length) return [...new Set(explicit.map(currency))];
  const amounts = record.source?.invoice?.partyAmounts;
  if (!Array.isArray(amounts) || !amounts.length) return [];
  const parsed = amounts.map(cents);
  if (parsed.some(value => value == null)) return [];
  const total = parsed.reduce((sum, value) => sum + value, 0n);
  // Tally sales party-ledger amounts carry a debit sign.
  return [currency(total < 0n ? -total : total)];
}

export const monthlyDocumentKey = row => JSON.stringify([row.companyKey || '', row.voucherGuid]);

export function monthlySummaryDocumentFilter(rows) {
  const companies = new Map();
  for (const row of rows) {
    if (!row.voucherGuid) continue;
    const company = row.companyKey || '';
    if (!companies.has(company)) companies.set(company, new Set());
    companies.get(company).add(row.voucherGuid);
  }
  return companies.size ? { $or: [...companies].map(([companyKey, guids]) => ({ companyKey, voucherGuid: { $in: [...guids] } })) } : null;
}

export const monthlySummaryDocumentProjection = Object.fromEntries(['companyKey', 'voucherGuid', 'invoiceContext.invoiceTotal',
  'invoiceTotal', 'source.invoiceTotal', 'source.invoice.invoiceTotal', 'source.invoice.partyAmounts'].map(key => [key, 1]));

export function monthlyInvoiceValueLabel(document) {
  return document.type !== 'Invoice' ? '—' : document.totalInclusiveGst ?? 'Not available';
}
