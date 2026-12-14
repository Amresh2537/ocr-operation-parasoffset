import test from 'node:test';
import assert from 'node:assert/strict';
import { requestJson } from '../src/lib/client-request.mjs';

test('superseded reference usage reads discard late bodies without aborting transport', async t => {
  let active = true, finish, started, networkSignal;
  const ready = new Promise(resolve => { started = resolve; });
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    networkSignal = signal;
    return { ok: true, json: () => new Promise(resolve => { finish = resolve; started(); }) };
  });
  const request = requestJson('/api/dispatch/reference-usage?challanNo=2329', { isActive: () => active });
  await ready;
  active = false;
  finish({ references: [{ value: '2329', count: 1 }] });
  assert.equal(await request, undefined);
  assert.equal(networkSignal.aborted, false);
});

test('HTML error responses retain session/HTTP status and never echo server content or replay a save', async t => {
  for (const status of [401, 403, 502, 503]) {
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      return new Response('<html>private upstream trace</html>', { status });
    });
    await assert.rejects(requestJson('/save', { method: 'POST' }), error => error.status === status
      && error.code === 'INVALID_RESPONSE' && !/private upstream/.test(error.message));
    assert.equal(calls, 1);
  }
  t.mock.method(globalThis, 'fetch', async () => new Response('broken JSON', { status: 200 }));
  await assert.rejects(requestJson('/workspace'), error => error.status === 502 && error.code === 'INVALID_RESPONSE');
});

test('transient database failures retry GET once, never replay saves or unrelated errors', async t => {
  for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      return Response.json({ error: 'Busy', reasonCode: 'database_busy', retryable: true }, { status: 503 });
    });
    await assert.rejects(requestJson('/workspace', { method }), error => error.status === 503);
    assert.equal(calls, method === 'GET' ? 2 : 1);
  }
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) return Response.json({ reasonCode: 'database_unavailable', retryable: true }, { status: 503 });
    return Response.json({ rows: ['latest'] });
  });
  assert.deepEqual(await requestJson('/workspace'), { rows: ['latest'] });
  assert.equal(calls, 2);
});

test('workspace requests time out during both connection and response-body transfer', async t => {
  for (const stage of ['connection', 'body']) {
    await t.test(stage, async t => {
      t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
        const stalled = () => new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
        return stage === 'connection' ? stalled() : { ok: true, json: stalled };
      });
      await assert.rejects(requestJson('/workspace', { timeoutMs: 10 }), /Request timed out/);
    });
  }
});

test('request deadlines do not inject a TimeoutError into native fetch or replay a late write', async t => {
  let signal, finish, calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    calls++; signal = options.signal;
    return new Promise(resolve => { finish = resolve; });
  });
  await assert.rejects(requestJson('/save', { method: 'POST', timeoutMs: 10 }), error => error.code === 'REQUEST_TIMEOUT' && error.name === 'Error');
  assert.equal(signal.aborted, false, 'UI deadline must not propagate a native TimeoutError');
  finish(Response.json({ saved: true }));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(calls, 1);
});

test('caller cancellation stays distinguishable and API error details survive', async t => {
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    signal.throwIfAborted();
    return Response.json({ error: 'Review required', issues: ['quantity'] }, { status: 409 });
  });
  controller.abort();
  await assert.rejects(requestJson('/workspace', { signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(requestJson('/workspace'), error => error.status === 409
    && error.message === 'Review required' && error.issues[0] === 'quantity');
});

test('database retry backoff honours the original deadline and caller cancellation', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return Response.json({ reasonCode: 'database_busy', retryable: true }, { status: 503 });
  });
  await assert.rejects(requestJson('/workspace', { timeoutMs: 15 }), /Request timed out/);
  assert.equal(calls, 1);
  const controller = new AbortController();
  const request = requestJson('/workspace', { signal: controller.signal });
  const rejected = assert.rejects(request, { name: 'AbortError' });
  await new Promise(resolve => setTimeout(resolve, 10));
  controller.abort();
  await rejected;
  assert.equal(calls, 2);
});

test('view cleanup cannot abort an already completed response or HTTP error', async t => {
  for (const status of [200, 409]) {
    const caller = new AbortController();
    let networkSignal;
    t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
      networkSignal = signal;
      return Response.json(status === 200 ? { rows: [] } : { error: 'Review required' }, { status });
    });
    const request = requestJson('/api/dispatch/entries', { signal: caller.signal });
    if (status === 200) await request;
    else await assert.rejects(request, error => error.status === 409);
    caller.abort();
    assert.equal(networkSignal.aborted, false, 'completed transport must be detached from view cleanup');
  }
});

test('view cleanup during connection/body transfer is caught and preserves its cancellation reason', async t => {
  for (const stage of ['connection', 'body']) {
    const caller = new AbortController();
    const reason = new DOMException('Dispatch entry request superseded or view closed.', 'AbortError');
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
      const pending = () => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        started();
      });
      return stage === 'connection' ? pending() : { ok: true, json: pending };
    });
    const request = requestJson('/api/dispatch/entries', { signal: caller.signal });
    const caught = assert.rejects(request, error => error === reason && error.name === 'AbortError');
    await ready;
    caller.abort(reason);
    await caught;
  }
});
