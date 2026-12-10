// Fail closed: an automatic match, a background recheck, or finding an existing
// ERP transaction does not prove that this application posted it automatically.
const automaticActors = ['automatic-ai-review', 'maintenance', 'automatic-received', 'automatic-backfill'];
const automaticReviewActors = [...automaticActors, 'automatic-source-approval', 'automatic-invoice-billing'];
const queueActors = [...automaticActors, 'received-push'];
const attemptEvent = state => ({ $anyElementTrue: [{ $map: {
  input: { $ifNull: ['$events', []] }, as: 'event', in: { $and: [
    { $eq: ['$$event.state', state] }, { $eq: ['$$event.attemptId', '$attemptId'] },
    { $in: ['$$event.actor.type', queueActors] },
  ] },
} }] });

export function automaticDispatchFilter() {
  return {
    processingState: { $in: ['POSTED', 'ALREADY_RECORDED'] },
    attemptId: { $type: 'string', $ne: '' },
    verifiedAt: { $ne: null }, erpTransactionId: { $ne: null },
    events: { $elemMatch: { state: 'POSTING' } },
    $or: [
      { 'postingProvenance.attemptId': { $type: 'string', $ne: '' }, 'postingProvenance.at': { $ne: null },
        $expr: { $eq: ['$postingProvenance.attemptId', '$attemptId'] }, $or: [
          { 'postingProvenance.actorType': { $in: automaticActors } },
          { 'postingProvenance.actorType': 'received-push', 'postingProvenance.initiatedByType': { $in: ['automatic-received', 'automatic-backfill'] } },
        ] },
      // Older writers had no provenance/initiator fields. Require an actual
      // successful queue write, not just a match/recheck of an existing ERP row.
      { 'postingProvenance.actorType': { $in: [null, ...queueActors] },
        'postingProvenance.initiatedByType': { $in: [null, 'automatic-received', 'automatic-backfill'] },
        $expr: { $and: [attemptEvent('POSTING'), attemptEvent('POSTED')] } },
    ],
    $nor: [
      { events: { $elemMatch: { 'actor.type': { $in: ['user', 'mcp'] } } } },
      { manualSubmission: { $ne: null } },
      { entryEdit: { $ne: null } },
      { overrides: { $ne: null }, 'overrides.by.type': { $nin: automaticReviewActors } },
      { overrideHistory: { $elemMatch: { 'by.type': { $nin: automaticReviewActors } } } },
      { billingAllocationHistory: { $elemMatch: { 'actor.type': { $nin: automaticReviewActors } } } },
      { invoiceQuantityRole: { $ne: null }, 'invoiceQuantityRole.actor.type': { $nin: automaticReviewActors } },
      { invoiceBilling: { $ne: null }, 'invoiceBilling.actor.type': { $nin: automaticReviewActors } },
      { sourceReviewApproval: { $ne: null }, 'sourceReviewApproval.actor.type': { $nin: automaticReviewActors } },
      { postingApproval: { $ne: null }, 'postingApproval.actor.type': { $nin: automaticReviewActors } },
      { amendment: { $ne: null }, 'amendment.actor.type': { $nin: ['automatic-source-reconciliation'] } },
    ],
  };
}

// Legacy queue actors lost the initiating actor type. Use the retained run
// record where available to exclude manually started runs as well. This join
// must precede pagination AND counts; a page-only filter hides older results.
export function automaticDispatchHistoryStages(params) {
  if (params.get('posting') !== 'automatic') return [];
  return [
    { $lookup: {
      from: 'dispatch_push_runs', let: { runIds: { $map: {
        input: { $filter: { input: { $ifNull: ['$events', []] }, as: 'event', cond: { $and: [
          { $eq: ['$$event.state', 'POSTING'] }, { $eq: ['$$event.attemptId', '$attemptId'] },
        ] } } }, as: 'event', in: '$$event.actor.runId',
      } } }, pipeline: [
        { $match: { $expr: { $in: ['$runId', '$$runIds'] }, 'actor.type': { $nin: automaticActors } } },
        { $project: { _id: 0, actorType: '$actor.type' } },
      ], as: '_automaticPostingRuns',
    } },
    { $match: { '_automaticPostingRuns.0': { $exists: false } } },
    { $unset: '_automaticPostingRuns' },
  ];
}
