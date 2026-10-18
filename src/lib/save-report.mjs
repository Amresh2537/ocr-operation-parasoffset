import { isAlreadySaved } from "./completed-work.mjs";
import { resolutionLines } from './review-issues.mjs';
import { savedUserLabel } from "./saved-user-display.mjs";
export const reportStatuses = ['all', 'saved', 'trial_saved', 'pending', 'needs_verify', 'rejected', 'ignored', 'duplicate_blocked', 'operation_not_in_erp'];

export function reportStatus(entry) {
  if (entry.status === 'IGNORED') return 'ignored';
  if (entry.status === 'TRIAL_SAVED') return 'trial_saved';
  if (isAlreadySaved(entry)) return 'saved';
  if (entry.status === 'ALREADY_SAVED') return 'needs_verify';
  if (entry.status === 'SAVED') return entry.completionId ? 'saved' : 'needs_verify';
  if (['SENDING', 'VERIFICATION_REQUIRED'].includes(entry.status)) return 'needs_verify';
  if (['REJECTED', 'ERP_REJECTED'].includes(entry.status)) return 'rejected';
  if (entry.status === 'DUPLICATE' || entry.duplicateBlockedReason || /duplicate|already entered/i.test(entry.lastValidationError || '')) return 'duplicate_blocked';
  if (entry.lastValidationReasonCode === 'operation_not_in_erp' || entry.autoReadiness?.state === 'operation_not_in_erp') return 'operation_not_in_erp';
  return 'pending';
}

export function reportMode(entry) {
  if (entry.saveMode === 'trial' || entry.status === 'TRIAL_SAVED') return 'trial';
  if (entry.saveMode === 'live' || entry.status === 'SAVED' || isAlreadySaved(entry) || entry.attemptId) return 'live';
  return 'unverified';
}

export function reportRecords(entries) {
  return entries.flatMap(entry => {
    const { trialSaveHistory = [], ...current } = entry;
    const historical = trialSaveHistory.map((snapshot, index) => ({
      ...snapshot, id: `${entry.id || entry._id}:trial:${index}`, status: 'TRIAL_SAVED', saveMode: 'trial',
    }));
    return [...historical, current];
  });
}

export function liveReportRecords(entries) {
  return uniqueLiveRecords(entries.filter(entry => reportMode(entry) !== 'trial').map(entry => {
    const { trialSaveHistory, trialCompletionId, ...current } = entry;
    void trialSaveHistory; void trialCompletionId;
    return current;
  }));
}

// One ERP completion in the report, with every matching PDF source retained.
export function uniqueLiveRecords(entries) {
  const records = new Map();
  for (const [index, original] of entries.entries()) {
    const entry = isAlreadySaved(original) ? { ...original, completionId: original.existingCompletion.completionId,
      savedAt: original.existingCompletion.savedAt, savedBy: original.existingCompletion.savedBy,
      savedByDisplayName: original.existingCompletion.savedByDisplayName } : { ...original };
    const key = reportStatus(entry) === 'saved' ? JSON.stringify(['erp', entry.jobCardNumber || '', entry.selectedOperationId || '', entry.completionId]) : JSON.stringify(['row', entry.id || (entry._id ? String(entry._id) : index)]);
    const source = { id: entry.id || String(entry._id), fileName: entry.fileName, page: entry.page, sourceRow: entry.sourceRow };
    const previous = records.get(key);
    if (!previous) records.set(key, { ...entry, linkedSources: entry.linkedSources || [source] });
    else {
      const sources = [...previous.linkedSources, ...(entry.linkedSources || [source])];
      const unique = [...new Map(sources.map(row => [JSON.stringify([row.id, row.fileName, row.page, row.sourceRow]), row])).values()];
      records.set(key, { ...(entry.status === 'SAVED' ? entry : previous), linkedSources: unique });
    }
  }
  return [...records.values()];
}

export function reportSummary(entries) {
  const summary = { saved: 0, trial_saved: 0, pending: 0, needs_verify: 0, rejected: 0, ignored: 0, duplicate_blocked: 0, operation_not_in_erp: 0 };
  for (const entry of reportRecords(entries)) summary[reportStatus(entry)] += 1;
  return summary;
}

export function reportRows(entries, { file = '', status = 'all', mode = 'all', date = '' } = {}) {
  return reportRecords(entries).filter(entry => (!file || entry.fileName === file || entry.linkedSources?.some(source => source.fileName === file))
    && (status === 'all' || reportStatus(entry) === status)
    && (mode === 'all' || reportMode(entry) === mode)
    && (!date || reportDate(entry.savedAt || entry.updatedAt) === date));
}

export function orderedReportRows(entries) {
  const order = ['saved', 'needs_verify', 'trial_saved', 'operation_not_in_erp', 'pending', 'rejected', 'ignored', 'duplicate_blocked'];
  return [...entries].sort((left, right) => {
    const category = order.indexOf(reportStatus(left)) - order.indexOf(reportStatus(right));
    if (category) return category;
    if (['saved', 'trial_saved'].includes(reportStatus(left))) {
      const latest = (Date.parse(right.savedAt) || 0) - (Date.parse(left.savedAt) || 0);
      if (latest) return latest;
    }
    return String(left.fileName || '').localeCompare(String(right.fileName || ''), undefined, { numeric: true })
      || (Number(left.page) || 0) - (Number(right.page) || 0)
      || String(left.sourceRow || left.id || '').localeCompare(String(right.sourceRow || right.id || ''), undefined, { numeric: true });
  });
}

const csvCell = value => {
  const text = String(value ?? '');
  // Prevent spreadsheet formulas from running when PDF/ERP text is opened in Excel.
  const safe = /^[=+@\-\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
};

export function reportCsv(entries, { liveOnly = false } = {}) {
  const columns = ['File', 'Page', 'JC', 'Operation', 'Machine', 'Qty', 'Status', 'Mode', 'ERP completion ID', 'Trial ID', 'Saved at', 'Saved by', 'Over quantity override', 'ERP pending', 'Completed qty', 'Excess qty', 'ERP completed so far', 'Resolution history', 'Local Job No'];
  const rows = (liveOnly ? liveReportRecords(entries) : reportRecords(entries)).map(entry => [entry.fileName, entry.page, entry.jobCardNumber, entry.operationName || entry.processType, entry.machineName || entry.sourceMachineName, entry.quantity, reportStatus(entry), reportMode(entry), entry.completionId || 'unverified', entry.trialCompletionId || '', entry.savedAt || 'unverified', savedUserLabel(entry), entry.overQuantity?.override ?? 'unverified', entry.overQuantity?.pendingQty ?? 'unverified', entry.overQuantity?.completedQty ?? 'unverified', entry.overQuantity?.excessQty ?? 'unverified', entry.overQuantity?.erpCompletedQty ?? 'unverified', resolutionLines(entry).join(' | '), entry.localJobNumber ?? '']);
  return [columns, ...rows].map(row => (liveOnly ? row.filter((_, index) => index !== 9) : row).map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function reportDate(value) {
  const date = new Date(value || NaN);
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}
