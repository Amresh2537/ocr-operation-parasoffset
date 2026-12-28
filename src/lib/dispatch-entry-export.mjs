import { effectiveDispatchSource } from './dispatch-effective-source.mjs';

export const dispatchExportColumns = ['Client name', 'Doc date', 'Doc number', 'Doc qty', 'Doc type', 'Item name', 'Description', 'Qty', 'Value', 'Job card number', 'Serial number'];
export const dispatchExportLimit = { pdf: 5000, csv: 50000 };
const present = value => value !== undefined && value !== null && String(value).trim() !== '';
const text = value => present(value) ? String(value) : '';
const reference = value => text(value).trim() === '-' ? '' : text(value).trim();
const quantity = (value, unit) => present(value) ? [text(value), text(unit)].filter(Boolean).join(' ') : '';

export function documentQuantity(row) {
  const groups = row.exportDocumentQuantities;
  if (!text(row.voucherGuid).trim() || row.sourcePresent === false || !Array.isArray(groups) || !groups.length
    || groups.some(group => Number(group.invalid || 0) > 0 || Number(group.versionConflict || 0) > 0)) return '';
  return [...groups].sort((a, b) => text(a._id).localeCompare(text(b._id)))
    .map(group => quantity(group.total, group._id)).join(' + ');
}

export function dispatchExportValues(row) {
  const effective = effectiveDispatchSource(row);
  return [text(row.partyName), text(row.voucherDate), text(row.voucherNumber), documentQuantity(row), text(row.voucherTypeName),
    text(effective.itemName), text(effective.description), present(effective.quantity) ? quantity(effective.quantity, effective.unit) : text(effective.quantityText),
    text(effective.amount), reference(effective.jobReference), reference(effective.serialReference)];
}

export function dispatchEntriesCsv(rows) {
  const cell = value => {
    const raw = text(value);
    const safe = /^[\s\uFEFF]*[=+@-]/u.test(raw) || /^[\t\r\n]/.test(raw) ? `'${raw}` : raw;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  return '\uFEFF' + [dispatchExportColumns, ...rows.map(dispatchExportValues)].map(values => values.map(cell).join(',')).join('\r\n') + '\r\n';
}

// Read totals separately with simple collation so the existing company/GUID
// index can serve exact document identities. A lookup under the register's
// natural-sort collation instead rescans the collection for every exported row.
export function documentQuantityPipeline(documents) {
  if (!documents.length) throw Error('Document identities are required for quantity totals.');
  return [
    { $match: { sourcePresent: { $ne: false }, quantityRole: { $nin: ['charge_only', 'accounting_only'] }, $or: documents } },
    { $project: { companyKey: 1, voucherGuid: 1, version: { $ifNull: ['$sourceAlterId', null] },
      unit: { $ifNull: ['$overrides.values.unit', { $ifNull: ['$unit', ''] }] },
      qty: { $convert: { input: { $ifNull: ['$overrides.values.quantity', '$quantity'] }, to: 'decimal', onNull: null, onError: null } } } },
    { $group: { _id: { companyKey: '$companyKey', voucherGuid: '$voucherGuid', unit: '$unit' },
      total: { $sum: { $ifNull: ['$qty', 0] } }, invalid: { $sum: { $cond: [{ $eq: ['$qty', null] }, 1, 0] } },
      versions: { $addToSet: '$version' } } },
  ];
}

const documentKey = row => JSON.stringify([row.companyKey, row.voucherGuid]);
export async function withDocumentQuantities(rows, readBatch, { signal } = {}) {
  const documents = new Map();
  for (const row of rows) if (text(row.companyKey).trim() && text(row.voucherGuid).trim() && row.sourcePresent !== false) {
    documents.set(documentKey(row), { companyKey: row.companyKey, voucherGuid: row.voucherGuid });
  }
  const identities = [...documents.values()], totals = new Map();
  for (let offset = 0; offset < identities.length; offset += 500) {
    signal?.throwIfAborted();
    const groups = await readBatch(documentQuantityPipeline(identities.slice(offset, offset + 500)));
    for (const group of groups) {
      const key = documentKey(group._id);
      if (!totals.has(key)) totals.set(key, []);
      totals.get(key).push(group);
    }
  }
  signal?.throwIfAborted();
  return rows.map(row => ({ ...row, exportDocumentQuantities: (totals.get(documentKey(row)) || []).map(group => ({
    _id: group._id.unit, total: group.total, invalid: group.invalid,
    versionConflict: !group.versions?.length || group.versions.some(version => JSON.stringify(version) !== JSON.stringify(row.sourceAlterId ?? null)) ? 1 : 0,
  })) }));
}
