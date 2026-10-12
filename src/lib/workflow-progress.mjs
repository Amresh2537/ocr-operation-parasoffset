export function workflowActivity(url) {
  if (url.endsWith('/drive/scan')) return 'Fetching new PDFs…';
  if (url.includes('/pre-extracted')) return 'Importing JSON…';
  if (url.endsWith('/bulk-save')) return 'Saving approved rows…';
  if (url.endsWith('/save')) return 'Saving and checking ERP readback…';
  if (url.endsWith('/verify')) return 'Verifying ERP completion…';
  if (url.endsWith('/extract')) return 'Processing PDF…';
  return 'Working…';
}
export function documentWorkflow(url) {
  return url.endsWith('/drive/scan') || url.endsWith('/extract');
}
export async function withWorkflowActivity(label, action, onActivity) {
  onActivity(label);
  try { return await action(); }
  finally { onActivity(''); }
}
export async function runBulkSaveBatches(ids, submit, onProgress, batchSize = 3) {
  const results = [];
  onProgress({ completed: 0, total: ids.length });
  for (let offset = 0; offset < ids.length; offset += batchSize) {
    const batch = ids.slice(offset, offset + batchSize);
    const response = await submit(batch);
    results.push(response);
    onProgress({ completed: Math.min(offset + batch.length, ids.length), total: ids.length, response });
  }
  return results;
}
