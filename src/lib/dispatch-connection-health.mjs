// A successful source receipt is contact even if a delayed heartbeat still
// reports an older failed attempt. Invalid/missing timestamps are ignored.
export function dispatchLastContact(connection) {
  return Math.max(0, ...['updatedAt', 'lastAttemptAt', 'lastSuccessfulSyncAt'].map(key => Date.parse(connection[key] || '') || 0));
}
