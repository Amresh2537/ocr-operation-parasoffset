export function backgroundEligible(url, method) {
  return method.toUpperCase() === 'POST' && /^\/api\/(?:imports\/[^/?]+\/extract|plates\/imports\/[^/?]+\/extract|plates\/(?:automation|match)|dispatch\/review)(?:\?|$)/.test(String(url));
}

export async function waitForOperation(operation, read, { signal, pause = delay, isActive = () => true } = {}) {
  if (!/^\/api\/operations\/[a-f0-9-]{36}$/i.test(operation?.statusUrl || '')) throw new Error('Invalid processing status response.');
  let failures = 0;
  let pollDelay = 1500;
  while (true) {
    if (!isActive()) return;
    signal?.throwIfAborted();
    let snapshot;
    try { snapshot = await read(operation.statusUrl, { signal, timeoutMs: 30_000 }); }
    catch (error) {
      if (!isActive()) return;
      signal?.throwIfAborted();
      const transient = error?.code === 'REQUEST_TIMEOUT' || error?.name === 'TypeError' || [408, 502, 503, 504].includes(error?.status);
      if (transient && ++failures < 3) { await pause(1500 * failures, signal); continue; }
      if (transient) throw Object.assign(new Error('Processing status is temporarily unavailable. Check the document or queue before starting it again.'), { status: 503, reasonCode: 'operation_status_unavailable' });
      throw error;
    }
    if (!isActive()) return;
    failures = 0;
    if (snapshot.status === 'FINISHED') {
      if (snapshot.httpStatus >= 400) throw Object.assign(new Error(snapshot.result?.error || 'Processing could not complete.'), {
        status: snapshot.httpStatus, details: snapshot.result, issues: snapshot.result?.issues,
      });
      return snapshot.result;
    }
    if (!['QUEUED', 'RUNNING'].includes(snapshot.status)) throw new Error('Processing status could not be confirmed. Check the queue before retrying.');
    // Read quickly for short jobs, then reduce status-only requests while the
    // accepted server operation continues independently of the browser.
    const hidden = typeof document !== 'undefined' && document.hidden;
    await pause(hidden ? Math.max(15000, pollDelay) : pollDelay, signal);
    pollDelay = Math.min(10000, pollDelay * 2);
  }
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    const cancel = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', cancel); resolve(); }, ms);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
  });
}
