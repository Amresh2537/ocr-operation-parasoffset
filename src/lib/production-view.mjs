export const suppliedProductionFiles = ['printing__1_.pdf', 'post_press__1_.pdf', 'binding__2_.pdf'];
import { rowLocationKey } from './row-identity.mjs';
export function productionRowTitle(entry) {
  const name = String(entry.jobName || '').trim();
  return [name || 'Job name missing', entry.jobNumber ? `PDF Job ${entry.jobNumber}` : 'PDF Job No. missing', entry.clientName].filter(Boolean).join(' · ');
}
export function sourcePdfOptions(files, entries) {
  return [...new Set([...files.map(file => file.name), ...entries.map(entry => entry.fileName)].filter(Boolean).map(String))]
    .sort((a,b) => a.localeCompare(b, undefined, { numeric: true }));
}
// A physical row is identified by page/shift/section/row, not its editable name.
export function importCoverage(document, loaded) {
  const countByLocation = rows => {
    const counts = new Map();
    for (const row of rows) { const key = rowLocationKey(row); counts.set(key, (counts.get(key) || 0) + 1); }
    return counts;
  };
  const expectedCounts = countByLocation(document.entries);
  const loadedCounts = countByLocation(loaded);
  const difference = (rows, other) => rows.filter(row => {
    const key = rowLocationKey(row); const count = other.get(key) || 0;
    if (count) { other.set(key, count - 1); return false; }
    return true;
  }).map(row => ({ page: row.page, sourceRow: row.sourceRow, jobName: row.jobName, quantity: row.quantity }));
  return { fileName: document.fileName, expected: document.entries.length, loaded: loaded.length,
    missing: difference(document.entries, loadedCounts), extra: difference(loaded, expectedCounts) };
}

export const suppliedSourceSpecs = [
  { document: 'printing__1_.pdf', target: 'printing (6).pdf', rows: 45, pages: 8 },
  { document: 'post_press__1_.pdf', target: 'post press (2).pdf', rows: 49, pages: 10 },
  { document: 'binding__2_.pdf', target: 'binding (4).pdf', rows: 41, pages: 7 },
];
export const jsonOnlySource = file => Boolean(file?.suppliedJsonOnly || suppliedSourceSpecs.some(spec => spec.target === file?.name));
