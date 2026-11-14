export function dispatchWorkerHealth(worker, companyKey, now = Date.now()) {
  if (!worker || worker.companyKey !== companyKey) return { active: false, status: 'NOT_STARTED', message: 'Background worker has not reported a heartbeat.' };
  const active = worker.status !== 'STOPPED' && now - new Date(worker.heartbeatAt).getTime() < 5 * 60_000;
  return { ...worker, active, status: active ? worker.status : 'OFFLINE',
    message: active ? worker.status === 'ERROR' ? 'Worker will retry after a connection error.' : 'Background matching and posting is running independently of this page.'
      : 'Worker heartbeat is stale. Start the background service; queued records remain saved.' };
}
