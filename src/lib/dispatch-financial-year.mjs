import { dispatchProgressFrom } from './dispatch-progress.mjs';

export const dispatchFinancialYears = [
  { value: '2025-26', from: '2025-04-01', to: '2026-03-31', label: '2025–26' },
  { value: '2026-27', from: '2026-04-01', to: '2027-03-31', label: '2026–27' },
];
export const defaultDispatchFinancialYear = '2026-27';

export function dispatchFinancialYear(params) {
  const value = String(params.get('fy') || '').trim();
  if (!value) return null; // Existing callers retain their original scope.
  const year = dispatchFinancialYears.find(year => year.value === value);
  if (!year) throw Object.assign(Error('Select financial year 2025–26 or 2026–27.'), { status: 400 });
  return year;
}

export function dispatchEntryDateRange(params) {
  const year = dispatchFinancialYear(params);
  const from = String(params.get('from') || '').trim(), to = String(params.get('to') || '').trim();
  for (const date of [from, to].filter(Boolean)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
      throw Object.assign(Error('Enter a valid date range.'), { status: 400 });
    }
  }
  if (from && to && from > to) throw Object.assign(Error('From date must be on or before To date.'), { status: 400 });
  const start = year?.from || dispatchProgressFrom;
  const end = year?.to;
  return { $gte: from && from > start ? from : start, ...((to || end) ? { $lte: to && (!end || to < end) ? to : end } : {}) };
}

export function dispatchExportFilename(params, format, generatedAt = new Date()) {
  const year = dispatchFinancialYear(params);
  return `dispatch-entries-${year ? `FY-${year.value}-` : ''}${generatedAt.toISOString().slice(0, 10)}.${format}`;
}
