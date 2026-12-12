import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

function credentials(t) {
  const values = { ERP_DISPATCH_API_KEY: 'test-bearer', ERP_AUTH_SERVICE_KEY: 'test-service',
    DISPATCH_WRITE_ENABLED: 'true', ERP_DISPATCH_WRITE_MODE: 'service' };
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  t.after(() => { for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } });
}

test('an explicit bearer GET 401 can use the already authorized service read credential', async t => {
  credentials(t);
  const { listDispatchOrders } = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, headers: options.headers });
    return options.headers.Authorization ? Response.json({ message: 'Unauthorized' }, { status: 401 })
      : Response.json({ data: [{ id: 2125, orderQty: '3000', pendingQty: '2064' }], total: 1 });
  });
  assert.equal((await listDispatchOrders({ jobCardNo: 1279 }))[0].id, 2125);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].headers.Authorization, 'Bearer test-bearer');
  assert.equal(requests[1].headers.Authorization, undefined);
  assert.equal(requests[1].headers['x-service-key'], 'test-service');
  assert.equal(requests[0].url, requests[1].url);
});

test('forbidden reads and failed service fallback are reported without further retries', async t => {
  credentials(t);
  const { listDispatchOrders } = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  let status = 403, calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ message: 'Rejected' }, { status }); });
  await assert.rejects(listDispatchOrders(), error => error.status === 403);
  assert.equal(calls, 1);
  status = 401; calls = 0;
  await assert.rejects(listDispatchOrders(), error => error.status === 401);
  assert.equal(calls, 2);
});

test('alias reads and dispatch writes never change credentials or replay on a bearer rejection', async t => {
  credentials(t);
  const { getClientAliases, recordDispatchPayloads } = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    calls.push(options);
    return Response.json({ message: 'Unauthorized' }, { status: 401 });
  });
  await assert.rejects(getClientAliases('Client'), error => error.status === 401);
  assert.equal(calls.length, 1);
  await assert.rejects(recordDispatchPayloads([{ challanNo: 'DN/1', dispatchQty: '1', effectiveQty: '1' }]), error => error.status === 401);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].headers['x-service-key'], undefined);
});
