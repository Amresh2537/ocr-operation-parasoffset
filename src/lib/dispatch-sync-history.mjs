export function syncHistorySnapshot(worker, records, now = Date.now()) {
  const heartbeat = Date.parse(worker?.heartbeatAt);
  const stale = !Number.isFinite(heartbeat) || now - heartbeat > Math.max(300000, (Number(worker?.intervalMs) || 120000) * 3);
  const needsAttention = Boolean(worker && (stale || ['ERROR', 'SOURCE_REVIEW'].includes(worker.status)));
  return {
    syncHealth: {
      status: needsAttention ? 'ATTENTION' : worker?.status === 'SYNCING' ? 'SYNCING' : worker ? 'CONNECTED' : 'WAITING',
      lastCheckedAt: worker?.heartbeatAt || null,
      lastCompletedAt: worker?.lastCompletedAt || null,
      remaining: worker?.summary?.remaining ?? null,
    },
    runs: records.map(row => ({
      id: String(row._id), startedAt: row.at,
      status: ['IDENTITY_REVIEW', 'ITEM_REVIEW'].includes(row.status) || row.conflictRows > 0 ? 'REVIEW_REQUIRED' : 'COMPLETED',
      newRows: row.newRows ?? 0, changedRows: row.changedRows ?? 0, conflictRows: row.conflictRows ?? 0,
    })),
  };
}
