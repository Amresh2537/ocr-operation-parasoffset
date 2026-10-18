import { isCompletedWork } from "./completed-work.mjs";
import { savedUserLabel } from "./saved-user-display.mjs";
export const entryStatusFilters = [['all', 'All'], ['pending', 'Pending'], ['saved', 'Saved'], ['needs_verify', 'Needs Verify'], ['rejected', 'Rejected'], ['ignored', 'Ignored']];
export function entryStatusBucket(entry) {
  if (isCompletedWork(entry)) return 'saved';
  if (entry.status === 'SAVED' || entry.status === 'ALREADY_SAVED') return 'needs_verify';
  if (['SENDING', 'VERIFICATION_REQUIRED'].includes(entry.status)) return 'needs_verify';
  if (['REJECTED', 'ERP_REJECTED'].includes(entry.status)) return 'rejected';
  if (entry.status === 'IGNORED') return 'ignored';
  if (entry.status === 'TRIAL_SAVED') return 'trial';
  if (!entry.status || ['PENDING_REVIEW', 'MATCHED'].includes(entry.status)) return 'pending';
  return 'other';
}
export const entryMatchesStatus = (entry, filter) => filter === 'all' || entryStatusBucket(entry) === filter;
export function savedHistory(entry) {
  const savedEvent = (entry.events || []).findLast(event => event.status === 'SAVED');
  return { completionId: entry.completionId || 'unverified', savedAt: entry.savedAt || savedEvent?.at || null, savedBy: savedUserLabel(entry) };
}
