export const syncHistoryCopy = {
  STALE: { title: 'Automatic sync is delayed', description: 'No recent sync heartbeat has been received.', label: 'Delayed' },
  ERROR: { title: 'Latest sync failed', description: 'The last sync attempt did not complete. Check the sync service.', label: 'Action required' },
  SOURCE_REVIEW: { title: 'Source data needs review', description: 'Valid documents have been received. Some source documents need repair.', label: 'Review required' },
  CONNECTED: { title: 'Automatic sync is connected', description: 'New and changed documents are checked automatically.', label: 'Connected' },
  SYNCING: { title: 'Sync in progress', description: 'The latest document updates are being received.', label: 'Syncing' },
  ATTENTION: { title: 'Latest sync needs attention', description: 'Automatic sync is delayed or a source update needs review.', label: 'Action required' },
  WAITING: { title: 'Waiting for automatic sync', description: 'Sync status will appear after the first connection.', label: 'Waiting' },
};
