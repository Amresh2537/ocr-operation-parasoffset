import test from 'node:test';
import assert from 'node:assert/strict';
import { requestJson } from '../src/lib/client-request.mjs';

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
