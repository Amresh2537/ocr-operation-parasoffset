export function syncHistorySnapshot(worker, records, now = Date.now()) {
  const heartbeat = Date.parse(worker?.heartbeatAt);
  const stale = !Number.isFinite(heartbeat) || now - heartbeat > Math.max(300000, (Number(worker?.intervalMs) || 120000) * 3);
  const needsAttention = Boolean(worker && (stale || ['ERROR', 'SOURCE_REVIEW'].includes(worker.status)));
  return {
    syncHealth: {
      status: needsAttention ? 'ATTENTION' : worker?.status === 'SYNCING' ? 'SYNCING' : worker ? 'CONNECTED' : 'WAITING',
      reason: !worker ? null : stale ? 'STALE' : worker.status === 'ERROR' ? 'ERROR' : worker.status === 'SOURCE_REVIEW' ? 'SOURCE_REVIEW' : null,
      invalidDocuments: worker?.summary?.statuses?.SOURCE_INVALID || 0,
      lastCheckedAt: worker?.heartbeatAt || null,
      lastCompletedAt: worker?.lastCompletedAt || null,
      remaining: worker?.summary?.remaining ?? null,
    },
    runs: records.map(row => ({
      id: String(row._id), receivedDate: row._id,
      documentsReceived: row.documentsReceived, fromDate: row.fromDate || null, toDate: row.toDate || null,
      reviewCount: row.reviewCount || 0,
    })),
  };
}

// Count each source document once per received day, even if it was updated
// repeatedly. Join only date metadata so historical receipts work unchanged.
export function syncHistoryPipeline(sourceId) {
  return [
    { $match: { spreadsheetId: sourceId } },
    { $sort: { at: -1, _id: -1 } },
    { $group: {
      _id: { day: { $dateToString: { date: '$at', format: '%Y-%m-%d', timezone: 'Asia/Kolkata' } }, source: { $ifNull: ['$sourceId', '$_id'] } },
      voucherDate: { $first: '$voucherDate' },
      review: { $first: { $cond: [{ $or: [{ $in: ['$status', ['IDENTITY_REVIEW', 'ITEM_REVIEW']] }, { $gt: ['$conflictRows', 0] }] }, 1, 0] } },
    } },
    { $lookup: { from: 'tally_sheet_sources', localField: '_id.source', foreignField: '_id', pipeline: [{ $project: { _id: 0, voucherDate: 1 } }], as: 'source' } },
    { $set: { documentDate: { $ifNull: ['$voucherDate', { $arrayElemAt: ['$source.voucherDate', 0] }] } } },
    { $group: { _id: '$_id.day', documentsReceived: { $sum: 1 }, fromDate: { $min: '$documentDate' }, toDate: { $max: '$documentDate' }, reviewCount: { $sum: '$review' } } },
    { $sort: { _id: -1 } },
    { $limit: 30 },
  ];
}
