import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

test('dispatch deadlines cover stalled response bodies and preserve unknown write outcomes without retries', async t => {
  const { getDispatchOrder, recordDispatchPayloads } = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  const before = ['ERP_AUTH_SERVICE_KEY', 'DISPATCH_WRITE_ENABLED', 'ERP_DISPATCH_WRITE_MODE'].map(key => process.env[key]);
  process.env.ERP_AUTH_SERVICE_KEY = 'test-only-key';
  process.env.DISPATCH_WRITE_ENABLED = 'true';
  process.env.ERP_DISPATCH_WRITE_MODE = 'legacy-batch';
  const originalTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => originalTimeout(callback, ms === 25_000 ? 10 : ms, ...args));
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
    calls++;
    return { ok: true, text: () => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) };
  });
  try {
    await assert.rejects(getDispatchOrder(1), error => error.code === 'DISPATCH_TIMEOUT' && error.unknownOutcome === false && !/write outcome/.test(error.message));
    await assert.rejects(recordDispatchPayloads([{ orderId: 1, quantity: 1 }]), error => error.code === 'DISPATCH_TIMEOUT' && error.unknownOutcome === true);
    assert.equal(calls, 2, 'No ERP read/write was automatically replayed');
  } finally {
    ['ERP_AUTH_SERVICE_KEY', 'DISPATCH_WRITE_ENABLED', 'ERP_DISPATCH_WRITE_MODE'].forEach((key, index) => { if (before[index] === undefined) delete process.env[key]; else process.env[key] = before[index]; });
  }
});
