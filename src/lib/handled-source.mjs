// Local decisions are durable source history, independent of ERP completions.
export const excludedSourceStatuses = ['IGNORED', 'REJECTED', 'CANCELLED', 'SUPERSEDED', 'DUPLICATE'];
export const isExcludedSource = row => excludedSourceStatuses.includes(row.status);
export const canIgnoreEntry = row => ['PENDING_REVIEW', 'MATCHED'].includes(row?.status)
  && !row.attemptId && !row.completionId && !row.trialCompletionId
  && !['PREPARING', 'QUEUED', 'RUNNING'].includes(row.saveQueue?.status || row.queueStatus);

export const ignoreEntryFilter = {
  status: { $in: ['PENDING_REVIEW', 'MATCHED'] },
  attemptId: { $exists: false },
  $and: ['completionId', 'trialCompletionId'].map(field => ({ $or: [{ [field]: { $exists: false } }, { [field]: null }] })),
  'saveQueue.status': { $nin: ['PREPARING', 'QUEUED', 'RUNNING'] },
};

export function ignoreChanges(actor, now = new Date()) {
  return { $set: { status: 'IGNORED', ignoredAt: now, ignoredBy: String(actor.userId),
    ignoredByDisplayName: actor.displayName || actor.username || actor.name || String(actor.userId),
    ignoreReason: 'Ignored by reviewer; no ERP entry required.', updatedAt: now },
  $push: { events: { at: now, status: 'IGNORED', actor: String(actor.userId), message: 'Handled locally; no ERP write.' } } };
}
