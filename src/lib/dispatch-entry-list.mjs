import { dispatchProgressFrom } from './dispatch-progress.mjs';
import { needsDispatchReview } from './dispatch-pipeline.mjs';
import { dispatchPostingStatus } from './dispatch-posting-status.mjs';
import { dispatchHoldExpression } from './dispatch-hold-reason.mjs';
import { dispatchMissingJobExpression } from './dispatch-missing-job.mjs';
import { automaticDispatchFilter } from './dispatch-automatic-posting.mjs';

export const dispatchPendingStates = ['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR', 'POSTING', 'VERIFICATION_REQUIRED', 'SOURCE_CHANGED_AFTER_POST', 'SOURCE_CANCELLED', 'SOURCE_REMOVED'];
export const dispatchCompletedStates = ['POSTED', 'ALREADY_RECORDED', 'FORCE_CLOSED'];
export function dispatchStateMatches(row, state) {
  if (row.quantityRole === 'charge_only') return false;
  if (state === 'ALL') return true;
  if (state === 'PENDING') return dispatchPendingStates.includes(row.processingState);
  if (state === 'COMPLETED') return dispatchCompletedStates.includes(row.processingState);
  if (state === 'NEEDS_VERIFICATION') return ['POSTING', 'VERIFICATION_REQUIRED'].includes(row.processingState);
  if (state === 'POSTED') return ['POSTED', 'FORCE_CLOSED'].includes(row.processingState);
  return row.processingState === state;
}
const natural = new Intl.Collator('en-IN', { numeric: true, sensitivity: 'base' });

export function dispatchItemTitle(row) {
  return String(row.description || '').split(/\r?\n/).map(value => value.trim()).find(Boolean)
    || row.itemName || (row.quantityRole === 'accounting_only' ? 'Item details not supplied' : 'Unnamed line');
}

export function dispatchJobs(row) {
  const confirmed = row.overrides?.values?.jobCardNo || row.automaticMatch?.jobCardNo;
  const values = confirmed ? [confirmed] : row.proposedPayloads?.length ? row.proposedPayloads.map(item => item.jobCardNo)
    : [row.existingDispatch?.jobCardNo || row.jobReference];
  return [...new Set(values.filter(value => value != null && String(value).trim()).map(value => String(value).trim()))].sort(natural.compare);
}

// Search every stored job reference, including unconfirmed ERP suggestions.
// Group labels still use dispatchJobs so a suggestion is not shown as confirmed.
const searchableJobFields = ['jobReference', 'overrides.values.jobCardNo', 'automaticMatch.jobCardNo', 'suggestedMatch.jobCardNo', 'existingDispatch.jobCardNo'];
const sourceJobTextFields = ['itemName', 'description', 'source.description', 'source.stockItemName', 'source.narration', 'source.orderTerms', 'sourceOriginal.description'];
// A job may still be present in imported text before extraction/review populates
// jobReference. Require a JOB/JC label so invoice, ISBN and serials cannot match.
const jobLabelPattern = '(?:JOB(?:\\s*CARD)?(?:\\s*NO\\.?)?|JC)';
const sourceJobPattern = `\\b${jobLabelPattern}\\s*[:#-]*\\s*(\\d+)\\b`;
const fieldValue = (row, path) => path.split('.').reduce((value, key) => value?.[key], row);
function jobSearchPattern(value) {
  const job = String(value || '').trim().replace(new RegExp(`^${jobLabelPattern}\\s*[:#-]*\\s*`, 'i'), '').trim();
  if (!job) return '(?!)';
  return /^\d+$/.test(job) ? `(?:^|\\D)0*${escaped(job.replace(/^0+(?=\d)/, ''))}(?:\\D|$)` : escaped(job);
}

export function dispatchJobMatches(row, query) {
  if (!String(query || '').trim()) return true;
  const pattern = new RegExp(jobSearchPattern(query), 'i');
  const values = [...searchableJobFields.map(path => fieldValue(row, path)),
    ...sourceJobTextFields.flatMap(path => [...String(fieldValue(row, path) || '').matchAll(new RegExp(sourceJobPattern, 'gi'))].map(match => match[1])),
    ...(row.proposedPayloads || []).map(item => item.jobCardNo),
    ...(row.erpTransactions || []).map(item => item.jobCardNo)];
  return values.some(value => value != null && pattern.test(String(value)));
}

export function compareDispatchEntries(left, right, { direction = 'desc', group = 'voucher' } = {}) {
  const jobs = group === 'job' ? natural.compare(dispatchJobs(left)[0] || '\uffff', dispatchJobs(right)[0] || '\uffff') : 0;
  return jobs || (direction === 'asc' ? 1 : -1) * String(left.voucherDate || '').localeCompare(String(right.voucherDate || ''))
    || natural.compare(left.companyKey || '', right.companyKey || '')
    || natural.compare(left.voucherTypeName || '', right.voucherTypeName || '')
    || natural.compare(left.voucherNumber || '', right.voucherNumber || '')
    || natural.compare(left.voucherGuid || '', right.voucherGuid || '')
    || (Number(left.sourceLineIndex ?? Number.MAX_SAFE_INTEGER) - Number(right.sourceLineIndex ?? Number.MAX_SAFE_INTEGER))
    || natural.compare(left.lineIdentity || left.id || '', right.lineIdentity || right.id || '');
}

export function dispatchEntryGroups(rows, group = 'voucher') {
  const groups = new Map();
  for (const row of rows) {
    const jobs = dispatchJobs(row);
    const key = group === 'job' ? JSON.stringify(jobs) : JSON.stringify([row.companyKey, row.voucherGuid || row.voucherNumber, row.voucherTypeName]);
    if (!groups.has(key)) groups.set(key, { key, title: group === 'job' ? jobs.length ? `Job ${jobs.join(', ')}` : 'Job number missing'
      : `${row.voucherTypeName || 'Voucher'} ${row.voucherNumber || 'Number missing'}`, rows: [] });
    groups.get(key).rows.push(row);
  }
  return [...groups.values()];
}

export function dispatchPendingReason(row) {
  if (row.processingState === 'FORCE_CLOSED') return `Force closed: ${row.forceClosure?.comment || 'See entry log'}`;
  const status = dispatchPostingStatus(row);
  if (row.quantityRole || row.reviewHold || status.blockers.length) return status.blockers.length ? status.reason : status.title;
  if (dispatchCompletedStates.includes(row.processingState)) return row.processingState === 'POSTED' ? 'Verified in ERP' : 'Already recorded in ERP';
  if (!needsDispatchReview(row)) return row.processingState === 'REJECTED' ? 'Rejected by reviewer' : 'Optional / draft source';
  const reasons = { UNPROCESSED: 'Waiting for automatic ERP matching', READY_TO_POST: 'Ready for ERP posting — automatic queue rechecks before writing', POSTING: 'ERP write in progress', VERIFICATION_REQUIRED: 'Verify previous ERP write before continuing', SOURCE_CHANGED_AFTER_POST: 'Source changed — reconcile existing ERP entry', SOURCE_CANCELLED: 'Cancelled in Tally — review ERP entry', SOURCE_REMOVED: 'Removed from Tally — review ERP entry' };
  if (row.reviewHold) return row.flags?.find(flag => flag.severity === 'block')?.reason || 'Source details mapped — awaiting review and posting approval';
  return row.flags?.find(flag => flag.severity !== 'visibility')?.reason || row.lastTechnicalError || reasons[row.processingState] || 'Needs review';
}

const escaped = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const documentSearchFields = ['forceClosure.comment', 'voucherNumber', 'challanNo', 'linkedDnNos', 'partyName', 'itemName', 'description', 'jobReference', 'serialReference', 'poNumber', 'lotReference'];
export function dispatchTextMatches(row, query) {
  const text = String(query || '').trim().toLowerCase();
  return !text || documentSearchFields.some(field => String(fieldValue(row, field) || '').toLowerCase().includes(text));
}
export function dispatchListQuery(params) {
  const get = key => String(params.get(key) || '').trim();
  const page = Number(get('page') || 1);
  const state = get('state') || 'ALL';
  const direction = get('direction') || 'desc';
  const view = get('view') || 'entries';
  const hold = get('hold') || 'ALL';
  const missingJob = get('missingJob') || '0';
  const showSuccessful = get('showSuccessful');
  const posting = get('posting');
  if (!['', 'automatic'].includes(posting)) throw Object.assign(new Error('Invalid posting method filter.'), { status: 400 });
  if (!['', '0', '1'].includes(showSuccessful)) throw Object.assign(new Error('Invalid successful entries filter.'), { status: 400 });
  if (!['0', '1'].includes(missingJob)) throw Object.assign(new Error('Invalid missing JOB filter.'), { status: 400 });
  if (!['ALL', 'TALLY_MISSING', 'ERP_HELD'].includes(hold)) throw Object.assign(new Error('Invalid hold reason filter.'), { status: 400 });
  const validStates = ['ALL', 'PENDING', 'COMPLETED', 'NEEDS_VERIFICATION', ...dispatchPendingStates, ...dispatchCompletedStates, 'REJECTED', 'SOURCE_OPTIONAL'];
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000 || !validStates.includes(state) || !['asc', 'desc'].includes(direction) || !['entries', 'review'].includes(view)) throw Object.assign(new Error('Invalid dispatch list filters.'), { status: 400 });
  const and = [];
  and.push({ quantityRole: { $ne: 'charge_only' } });
  if (posting === 'automatic') and.push(automaticDispatchFilter());
  if (showSuccessful === '1') and.push({ processingState: { $in: dispatchCompletedStates } });
  if (showSuccessful === '0') and.push({ processingState: { $nin: dispatchCompletedStates } });
  if (missingJob === '1') {
    and.push({ $expr: dispatchMissingJobExpression() });
    and.push({ quantityRole: { $ne: 'charge_only' } });
    if (state === 'ALL') and.push({ processingState: { $in: dispatchPendingStates } });
  }
  if (hold !== 'ALL') and.push({ $expr: dispatchHoldExpression(hold) });
  // Review defaults to pending work. An explicit history status must replace
  // that default scope, rather than intersecting with it and matching nothing.
  if (view === 'review' && state === 'ALL') and.push({ processingState: { $in: dispatchPendingStates } });
  const states = state === 'POSTED' ? ['POSTED', 'FORCE_CLOSED'] : state === 'PENDING' ? dispatchPendingStates : state === 'COMPLETED' ? dispatchCompletedStates : state === 'NEEDS_VERIFICATION' ? ['POSTING', 'VERIFICATION_REQUIRED'] : null;
  if (states) and.push({ processingState: { $in: states } });
  else if (state !== 'ALL') and.push({ processingState: state });
  const from = get('from'), to = get('to');
  for (const date of [from, to].filter(Boolean)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw Object.assign(new Error('Enter a valid date range.'), { status: 400 });
  }
  if (from && to && from > to) throw Object.assign(new Error('From date must be on or before To date.'), { status: 400 });
  and.push({ voucherDate: { $gte: from && from > dispatchProgressFrom ? from : dispatchProgressFrom, ...(to ? { $lte: to } : {}) } });
  for (const key of ['search', 'client', 'job']) if (get(key).length > 150) throw Object.assign(new Error('Search must be 150 characters or fewer.'), { status: 400 });
  if (get('client')) and.push({ partyName: { $regex: escaped(get('client')), $options: 'i' } });
  const parties = [...new Set(params.getAll('party').map(value => value.trim()).filter(Boolean))];
  if (parties.length > 5000 || parties.some(value => value.length > 300)) throw Object.assign(new Error('Select up to 5000 buyers, with names of 300 characters or fewer.'), { status: 400 });
  if (parties.length) and.push({ partyName: { $in: parties } });
  if (get('job')) {
    const pattern = jobSearchPattern(get('job'));
    and.push({ $expr: { $anyElementTrue: [{ $map: {
      input: { $concatArrays: [searchableJobFields.map(field => `$${field}`), { $map: { input: { $ifNull: ['$proposedPayloads', []] }, as: 'payload', in: '$$payload.jobCardNo' } }, { $map: { input: { $ifNull: ['$erpTransactions', []] }, as: 'transaction', in: '$$transaction.jobCardNo' } },
        ...sourceJobTextFields.map(field => ({ $map: {
          input: { $regexFindAll: { input: { $convert: { input: `$${field}`, to: 'string', onError: '', onNull: '' } }, regex: sourceJobPattern, options: 'i' } },
          as: 'reference', in: { $arrayElemAt: ['$$reference.captures', 0] },
        } })),
      ] },
      as: 'job', in: { $regexMatch: { input: { $convert: { input: '$$job', to: 'string', onError: '', onNull: '' } }, regex: pattern, options: 'i' } },
    } }] } });
  }
  if (get('search')) and.push({ $or: documentSearchFields.map(field => ({ [field]: { $regex: escaped(get('search')), $options: 'i' } })) });
  return { filter: and.length ? { $and: and } : {}, page, pageSize: 50, sort: posting === 'automatic'
    ? { verifiedAt: -1, _id: -1 }
    : { voucherDate: direction === 'asc' ? 1 : -1, companyKey: 1, voucherTypeName: 1, voucherNumber: 1, voucherGuid: 1, sourceLineIndex: 1, lineIdentity: 1, _id: 1 } };
}
