export async function conflictingVoucherNumber(db, line) {
  if (!line.voucherNumber || !line.voucherTypeName || !/^\d{4}-\d{2}-\d{2}$/.test(line.voucherDate || '')) return null;
  const year = Number(line.voucherDate.slice(0, 4)) - (Number(line.voucherDate.slice(5, 7)) < 4 ? 1 : 0);
  // A replacement GUID is not permission to create another ERP entry.
  return db.collection('dispatch_documents').findOne({ companyKey: line.companyKey, voucherGuid: { $ne: line.voucherGuid },
    voucherTypeName: line.voucherTypeName, voucherNumber: String(line.voucherNumber).trim(),
    voucherDate: { $gte: `${year}-04-01`, $lt: `${year + 1}-04-01` } },
  { projection: { voucherGuid: 1, voucherNumber: 1 }, collation: { locale: 'en', strength: 2 } });
}
