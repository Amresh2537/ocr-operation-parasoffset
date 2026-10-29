// Bound the entire response, including JSON transfer, so a stalled connection
// cannot leave a workspace or an action permanently busy.
export async function requestJson(url, options = {}) {
  const { timeoutMs = (options.method || 'GET').toUpperCase() === 'GET' ? 30_000 : 310_000, ...fetchOptions } = options;
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const signal = fetchOptions.signal ? AbortSignal.any([fetchOptions.signal, controller.signal]) : controller.signal;
  try {
    const response = await fetch(url, { cache: 'no-store', ...fetchOptions, signal });
    const body = await response.json();
    if (!response.ok) {
      throw Object.assign(new Error(body.error || 'Request failed.'), {
        status: response.status, details: body, issues: body.issues,
      });
    }
    return body;
  } catch (error) {
    if (controller.signal.aborted && !fetchOptions.signal?.aborted) {
      throw new Error('Request timed out. Refresh to check the latest status.');
    }
    throw error;
  } finally {
    globalThis.clearTimeout(timeout);
  }
}
