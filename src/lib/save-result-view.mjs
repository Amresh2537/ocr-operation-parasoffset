// Snapshots contain attempt history, ordered newest first. A row's durable
// queue pointer wins even when job timestamps tie or an old result appears first.
export function latestSaveResults(results = [], entries = []) {
  const currentJobs = new Map(entries.map(entry => [entry.id, entry.saveQueue?.jobId]));
  const latest = new Map();
  for (const result of results) {
    if (!result?.id) continue;
    const currentJob = currentJobs.get(result.id);
    if (currentJob && result.jobId && result.jobId !== currentJob) continue;
    if (!latest.has(result.id)) latest.set(result.id, result);
  }
  return [...latest.values()];
}

export function saveQueueMessage(results) {
  const latest = latestSaveResults(results);
  const waiting = latest.filter(row => row.status === 'CONFIRMATION_REQUIRED').length;
  const saving = latest.filter(row => ['PREPARING', 'QUEUED', 'RUNNING'].includes(row.status)).length;
  if (waiting) return `Save queue: ${waiting} row(s) ready to save. Click Save to ERP.${saving ? ` ${saving} row(s) Saving...` : ''}`;
  if (saving) return `Save queue: ${saving} row(s) queued. Saving...`;
  const saved = latest.filter(row => row.status === 'SAVED').length;
  const uncertain = latest.filter(row => row.status === 'VERIFICATION_REQUIRED').length;
  return `Save queue: ${saved}/${latest.length} row(s) Saved.${uncertain ? ` ${uncertain} row(s) Needs Verify.` : ''}${latest.length - saved - uncertain ? ' Check individual row results.' : ''}`;
}
