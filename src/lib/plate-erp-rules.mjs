import { tokenJobScore } from './job-card-match.mjs';

export function plateDate(value) {
  // Pasted/OCR dates may contain typographic separators or invisible marks.
  // Keep the date order explicit; never guess with the locale-dependent Date parser.
  const text = String(value || '').normalize('NFKC')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u2044\u2215]/g, '/')
    .replace(/\s*([-\/])\s*/g, '$1').trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  const local = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text)
    || /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(text);
  if (!iso && !local) throw new Error('Confirm register date as DD-MM-YYYY, DD/MM/YYYY or YYYY-MM-DD.');
  const year = Number(iso?.[1] || local[3]), month = Number(iso?.[2] || local[2]), day = Number(iso?.[3] || local[1]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 2000 || year > 2100 || date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) throw new Error('Register date is not a valid calendar date.');
  return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
}
export function exactPlateItems(body, cardId, row) {
  if (Number(body?.jobCardId) !== Number(cardId) || !Array.isArray(body.jobNames)) throw new Error('ERP exact job-name response does not match the selected card.');
  const items = body.jobNames.map(item => {
    if (typeof item.name !== 'string' || !item.name.trim()) throw new Error('ERP returned an invalid exact job name.');
    return { key: item.fmsEntryId ? `fms:${item.fmsEntryId}` : `name:${item.name}`, name: item.name, itemId: item.fmsEntryId || null, fmsEntryId: item.fmsEntryId || null, jobNumber: String(item.jobNo || ''), sentToPrinting: item.sentToPrinting || '', sentToPrintingDate: item.sentToPrintingDate || '', score: tokenJobScore(row.jobDescription, item.name) };
  });
  if (new Set(items.map(item => item.key)).size !== items.length) throw new Error('ERP returned ambiguous duplicate job items.');
  return items.sort((a, b) => b.score - a.score);
}
export function plateSaveQuantity(row) {
  const count = row.writtenPlates ?? (row.sets * row.colours);
  if (!Number.isSafeInteger(count) || count <= 0) throw new Error('Plate quantity must be a positive integer.');
  return count;
}
export function plateWritePlan(record, row, candidate) {
  if (row.action === 'cancelled') return null;
  if (!['made', 'remade'].includes(row.action)) throw new Error('Confirm plate entry type before ERP submission.');
  const item = candidate.items.find(item => item.key === row.itemKey);
  if (!item) throw new Error('Exact ERP item was not verified.');
  const jobCardId = Number(candidate.cardId);
  if (!Number.isSafeInteger(jobCardId) || jobCardId <= 0) throw new Error('ERP internal Job Card ID is missing.');
  const date = plateDate(row.workDate), platesCount = plateSaveQuantity(row);
  const marker = `[plate-register:${record.contentHash}:${row.rowId}]`;
  const notes = [marker, row.component, row.action, row.size, row.specifications, row.reviewNote].filter(Boolean).join(' | ');
  const duplicateName = candidate.items.filter(other => other.name === item.name).length > 1;
  if (duplicateName && !item.fmsEntryId) throw new Error('Duplicate ERP job names need a verified FMS entry ID.');
  return { key: `${record.contentHash}:${row.rowId}`, rowId: row.rowId, marker, fmsEntryId: item.fmsEntryId,
    path: duplicateName ? '/api/plate-additions' : '/api/plate-additions/from-job-card',
    payload: duplicateName ? { fmsEntryId: item.fmsEntryId, date, platesCount, notes } : { jobCardId, jobName: item.name, date, platesCount, notes } };
}
export function matchingPlateBatch(batch, plan) {
  return Number.isSafeInteger(Number(batch?.id)) && Number(batch.id) > 0
    && (plan.fmsEntryId ? Number(batch.fmsEntryId) === Number(plan.fmsEntryId)
      : Number(batch.jobCardId) === Number(plan.payload.jobCardId) && batch.jobName === plan.payload.jobName)
    && batch.date === plan.payload.date && Number(batch.platesCount) === plan.payload.platesCount
    && String(batch.notes || '').includes(plan.marker);
}
export function tallyPlateDay(additions, date) {
  const normalized = plateDate(date);
  return additions.filter(row => row.date === normalized).reduce((sum, row) => {
    const count = Number(row.platesCount);
    if (!Number.isSafeInteger(count) || count <= 0) throw new Error('ERP daily total contains an invalid plate quantity.');
    return sum + count;
  }, 0);
}
