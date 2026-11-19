import { backgroundEligible, waitForOperation } from './background-operation-client.mjs';

export async function requestJson(url, options = {}) {
  const { isActive = () => true, ...requestOptions } = options;
  if (!isActive()) return;
  const headers = new Headers(options.headers);
  const background = backgroundEligible(url, options.method || 'GET');
  if (background) headers.set('x-background-operation', '1');
  const body = await requestOnce(url, { ...requestOptions, headers });
  if (!isActive()) return;
  return background && body.operation ? waitForOperation(body.operation, requestOnce, { signal: options.signal, isActive }) : body;
}

// Bound the entire response, including JSON transfer, so a stalled connection
// cannot leave a workspace or an action permanently busy.
async function requestOnce(url, options = {}) {
  const { timeoutMs = (options.method || 'GET').toUpperCase() === 'GET' ? 30_000 : 310_000, ...fetchOptions } = options;
  const controller = new AbortController();
  // Detach the caller after the body settles. A view's later cleanup must not
  // abort a completed fetch/body through a permanently linked composite signal.
  const callerSignal = fetchOptions.signal;
  const cancel = () => controller.abort(callerSignal.reason);
  if (callerSignal?.aborted) cancel();
  else callerSignal?.addEventListener('abort', cancel, { once: true });
  // A browser fetch can expose its abort reason through a separate body/read
  // promise, even when our awaited fetch is caught. Keep the UI deadline
  // separate from transport cancellation; accepted server writes may continue.
  let timedOut = false;
  const timeoutError = () => Object.assign(new Error('Request timed out. Refresh to check the latest status.'), { code: 'REQUEST_TIMEOUT' });
  let timeout;
  const deadline = new Promise((_resolve, reject) => {
    timeout = globalThis.setTimeout(() => { timedOut = true; reject(timeoutError()); }, timeoutMs);
  });
  const signal = controller.signal;
  async function readResponse() {
    for (let attempt = 0; ; attempt++) {
      if (timedOut) throw timeoutError();
      signal.throwIfAborted();
      const response = await fetch(url, { cache: 'no-store', ...fetchOptions, signal });
      if (timedOut) throw timeoutError();
      let body;
      try { body = await response.json(); }
      catch (error) {
        signal.throwIfAborted();
        if (error?.name !== 'SyntaxError') throw error;
        // Gateways and expired-session handlers can return HTML. Retain the
        // HTTP status so callers can redirect on 401 instead of losing it in
        // a JSON parsing exception. Never echo upstream HTML or replay a write.
        throw Object.assign(new Error(response.status === 401 ? 'Your session expired. Sign in again.'
          : 'Server response could not be read. Check the latest status before retrying.'), {
          status: response.status >= 400 ? response.status : 502, code: 'INVALID_RESPONSE',
        });
      }
      if (attempt === 0 && (fetchOptions.method || 'GET').toUpperCase() === 'GET'
        && response.status === 503 && body.retryable === true
        && ['database_busy', 'database_unavailable'].includes(body.reasonCode)) {
        await new Promise((resolve, reject) => {
          const cancel = () => { clearTimeout(timer); reject(signal.reason); };
          const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, 250);
          signal.addEventListener('abort', cancel, { once: true });
          if (signal.aborted) cancel();
        });
        continue;
      }
      if (!response.ok) {
        throw Object.assign(new Error(body.error || 'Request failed.'), {
          status: response.status, details: body, issues: body.issues,
        });
      }
      return body;
    }
  }
  try {
    return await Promise.race([readResponse(), deadline]);
  } catch (error) {
    if (timedOut && !callerSignal?.aborted) throw timeoutError();
    throw error;
  } finally {
    globalThis.clearTimeout(timeout);
    callerSignal?.removeEventListener('abort', cancel);
  }
}
