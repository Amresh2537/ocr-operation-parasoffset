function fiscalStart(value) {
  const text = String(value || '').trim();
  let year, month;
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) { year = Number(text.slice(0, 4)); month = Number(text.slice(5, 7)); }
  else { const match = text.match(/^\d{1,2}[/-](\d{1,2})[/-](\d{4})$/); if (match) { year = Number(match[2]); month = Number(match[1]); } }
  return year > 2000 && month >= 1 && month <= 12 ? year - Number(month < 4) : null;
}
export function fmsEntriesForVoucherYear(entries, voucherDate) {
  const year = fiscalStart(voucherDate);
  if (!year) return entries;
  // Older installations omit entry dates. Preserve those records for the
  // remaining matching guards, but exclude positively identified other years.
  return entries.filter(entry => { const entryYear = fiscalStart(entry.date); return entryYear === null || entryYear === year; });
}
