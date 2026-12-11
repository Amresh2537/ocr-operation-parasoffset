export function fiscalStart(value) {
  const text = String(value || '').trim();
  let year, month;
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) { year = Number(text.slice(0, 4)); month = Number(text.slice(5, 7)); }
  else { const match = text.match(/^\d{1,2}[/-](\d{1,2})[/-](\d{4})$/); if (match) { year = Number(match[2]); month = Number(match[1]); } }
  return year > 2000 && month >= 1 && month <= 12 ? year - Number(month < 4) : null;
}

// An explicit reviewer decision selects one immutable FMS item, never a whole year.
export function fmsEntriesForDispatchSource(entries, source) {
  const proof = source.overrides?.previousYearJob;
  if (!proof) return fmsEntriesForVoucherYear(entries, source.voucherDate);
  const same = (a, b) => String(a ?? '') === String(b ?? '');
  if (proof.by?.type !== 'user' || !proof.by.userId
    || !same(proof.lineId, source._id || source.id)
    || !same(proof.sourceFingerprint, source.sourceFingerprint)
    || !same(proof.voucherDate, source.voucherDate)
    || !same(proof.jobNo, source.jobReference || source.jobCardNo)
    || !same(proof.serialNumber, source.serialReference)) return [];
  return entries.filter(entry => Number(entry.id) === proof.entryId
    && (entry.jobCardId == null ? proof.jobCardId === null : Number(entry.jobCardId) === proof.jobCardId)
    && Number(entry.jobNo) === Number(proof.jobNo) && Number(entry.serialNumber) === Number(proof.serialNumber)
    && same(entry.date, proof.date) && same(entry.itemName, proof.itemName) && same(entry.partyName, proof.partyName)
    && same(entry.itemCode, proof.itemCode)
    && fiscalStart(entry.date) !== null && fiscalStart(entry.date) < fiscalStart(source.voucherDate));
}

export function previousYearJobProof(source, entries, entryId, actor, now = new Date()) {
  const targets = entries.filter(entry => Number(entry.id) === Number(entryId)
    && Number(entry.jobNo) === Number(source.jobReference || source.jobCardNo)
    && Number(entry.serialNumber) === Number(source.serialReference)
    && Number(entry.id) > 0 && (entry.jobCardId == null || Number(entry.jobCardId) > 0) && fiscalStart(entry.date) !== null
    && fiscalStart(entry.date) < fiscalStart(source.voucherDate));
  if (actor?.type !== 'user' || !actor.userId || targets.length !== 1)
    throw Object.assign(Error('Confirm one matching previous-year ERP job after checking its JC and S.No.'), { status: 409 });
  const entry = targets[0];
  return { entryId: Number(entry.id), jobCardId: entry.jobCardId == null ? null : Number(entry.jobCardId), jobNo: String(entry.jobNo),
    serialNumber: String(entry.serialNumber), date: entry.date, itemName: entry.itemName, partyName: entry.partyName,
    itemCode: entry.itemCode, lineId: String(source._id || source.id || ''), sourceFingerprint: source.sourceFingerprint,
    voucherDate: source.voucherDate, by: actor, at: now };
}
export function fmsEntriesForVoucherYear(entries, voucherDate) {
  const year = fiscalStart(voucherDate);
  if (!year) return entries;
  // Older installations omit entry dates. Preserve those records for the
  // remaining matching guards, but exclude positively identified other years.
  return entries.filter(entry => { const entryYear = fiscalStart(entry.date); return entryYear === null || entryYear === year; });
}
