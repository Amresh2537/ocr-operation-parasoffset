// Raw XML is retained on the source document/line. Audit keeps the extracted
// business fields and processing evidence, without repeating XML per event.
export function auditSourceSummary(value) {
  if (Array.isArray(value)) return value.map(auditSourceSummary);
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => key !== 'tallyXml')
    .map(([key, item]) => [key, auditSourceSummary(item)]));
}

export const auditXmlPaths = ['extractedFields.source.tallyXml', 'extractedFields.tallyXml'];
export function auditXmlRemoval(row) {
  const original = {};
  for (const path of auditXmlPaths) {
    const value = path.split('.').reduce((item, key) => item?.[key], row);
    if (typeof value === 'string') original[path] = value;
  }
  if (!Object.keys(original).length) return null;
  return { _id: row._id, original, filter: { _id: row._id, ...original },
    update: { $unset: Object.fromEntries(Object.keys(original).map(path => [path, ''])) } };
}

export function auditXmlRestore(record) {
  const entries = Object.entries(record.original || {});
  if (!record._id || !entries.length || entries.some(([path, value]) => !auditXmlPaths.includes(path) || typeof value !== 'string')) {
    throw new Error('Invalid audit XML backup');
  }
  return { filter: { _id: record._id, ...Object.fromEntries(entries.map(([path]) => [path, { $exists: false }])) },
    update: { $set: record.original } };
}
