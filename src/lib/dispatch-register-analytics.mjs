import { dispatchHoldExpression } from './dispatch-hold-reason.mjs';
import { dispatchListQuery } from './dispatch-entry-list.mjs';

export function dispatchRecordedFilter(params) {
  const scope = new URLSearchParams(params);
  scope.set('view', 'entries');
  scope.set('state', 'COMPLETED');
  scope.delete('hold');
  scope.delete('showSuccessful');
  return dispatchListQuery(scope).filter;
}

export function dispatchRecordedAnalytics(counts) {
  const count = state => counts.find(row => row._id === state)?.count || 0;
  return { posted: count('POSTED'), alreadyRecorded: count('ALREADY_RECORDED') };
}

export function dispatchRegisterCountsPipeline(filter, historyStages = []) {
  return [
    { $match: filter },
    ...historyStages,
    { $project: {
      processingState: 1, quantityRole: 1, reviewHold: 1,
      tallyMissing: dispatchHoldExpression('TALLY_MISSING'),
      erpHeld: dispatchHoldExpression('ERP_HELD'),
    } },
    { $group: {
      _id: '$processingState', count: { $sum: 1 },
      chargeCount: { $sum: { $cond: [{ $eq: ['$quantityRole', 'charge_only'] }, 1, 0] } },
      tallyMissing: { $sum: { $cond: ['$tallyMissing', 1, 0] } },
      erpHeld: { $sum: { $cond: ['$erpHeld', 1, 0] } },
      held: { $sum: { $cond: [{ $and: [
        { $ne: [{ $ifNull: ['$quantityRole', ''] }, 'charge_only'] },
        { $not: [{ $in: ['$processingState', ['POSTED', 'ALREADY_RECORDED', 'FORCE_CLOSED', 'REJECTED', 'SOURCE_OPTIONAL']] }] },
        { $or: ['$tallyMissing', '$erpHeld', { $ne: [{ $ifNull: ['$reviewHold', null] }, null] },
          { $in: ['$processingState', ['REVIEW_REQUIRED', 'SOURCE_CANCELLED', 'SOURCE_REMOVED']] }] },
      ] }, 1, 0] } },
    } },
  ];
}

export function dispatchRegisterAnalytics(counts) {
  const sum = key => counts.reduce((total, row) => total + (row[key] || 0), 0);
  const total = sum('count'), held = sum('held'), tallyMissing = sum('tallyMissing'), erpHeld = sum('erpHeld');
  const completed = counts.filter(row => ['POSTED', 'ALREADY_RECORDED', 'FORCE_CLOSED'].includes(row._id)).reduce((total, row) => total + row.count, 0);
  const chargeContext = counts.filter(row => !['POSTED', 'ALREADY_RECORDED', 'FORCE_CLOSED'].includes(row._id)).reduce((total, row) => total + (row.chargeCount || 0), 0);
  return { total, held, tallyMissing, erpHeld, completed, otherHeld: Math.max(0, held - tallyMissing - erpHeld), remaining: Math.max(0, total - held - completed - chargeContext) };
}
