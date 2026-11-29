import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
const client = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());

test('1411 lookup falls back when ERP search omits the exact job and accepts jobNo aliases', async t => {
  const previous = process.env.ERP_AUTH_SERVICE_KEY;
  process.env.ERP_AUTH_SERVICE_KEY = 'test';
  t.after(() => { if (previous === undefined) delete process.env.ERP_AUTH_SERVICE_KEY; else process.env.ERP_AUTH_SERVICE_KEY = previous; });
  const paths = [];
  t.mock.method(globalThis, 'fetch', async url => {
    paths.push(new URL(url).pathname + new URL(url).search);
    return Response.json(paths.length === 1 ? [{ id: 'wrong', jobCardNumber: 14110 }] : [{ id: 'correct', jobNo: '001411', partyName: 'Buyer', jobNames: [{ name: 'Correct item' }] }]);
  });
  const cards = await client.findErpJobCards('1411');
  assert.deepEqual(paths, ['/api/job-cards?search=1411', '/api/job-cards']);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].jobCardNumber, 1411);
  assert.equal(cards[0].clientName, 'Buyer');
});

test('dispatch order pagination continues when ERP omits total', async t => {
  const previous = process.env.ERP_DISPATCH_API_KEY;
  process.env.ERP_DISPATCH_API_KEY = 'test';
  t.after(() => { if (previous === undefined) delete process.env.ERP_DISPATCH_API_KEY; else process.env.ERP_DISPATCH_API_KEY = previous; });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: ++calls === 1 ? [{ id: 1 }, { id: 2 }] : [{ id: 3 }] }));
  assert.equal((await client.listDispatchOrders({ jobCardNo: 1411, pageSize: 2 })).length, 3);
  assert.equal(calls, 2);
});

let queries = [];

const { GET } = await applicationModule('src/app/api/dispatch/job-lookup/route.js', {
  canAccessDispatch: async () => true,
  findErpJobCards: async job => { queries.push(job); return [{ id: 1, jobCardNumber: '900', clientName: 'Client' }]; },
  listDispatchOrders: async ({ jobCardNo }) => { queries.push(jobCardNo); return [{ id: 7, jobCardNo: 900, itemName: 'Book', pendingQty: 100 }]; },
}, new Set(['src/lib/mode.js', 'src/lib/dispatch-erp-client.js']));
test('leading zeros in a typed job number do not hide an existing job or dispatch order', async () => {
  queries = [];
  const result = await (await GET(new Request('http://local/api/dispatch/job-lookup?jobNo=000900'))).json();
  assert.equal(result.confirmed, true);
  assert.equal(result.orders[0].id, 7);
  assert.deepEqual(queries, ['900', '900']);
});

test('job lookup recovers immutable-ID orders and rejects unrelated rows from an ignored ERP filter', async () => {
  const reads = [];
  const route = await applicationModule('src/app/api/dispatch/job-lookup/route.js', {
    canAccessDispatch: async () => true,
    findErpJobCards: async () => [{ id: 1653, jobCardNumber: 1552 }],
    listDispatchOrders: async (filter, options) => {
      reads.push({ filter, options });
      return filter.jobCardNo ? [] : [
        { id: 1, jobCardId: 1714, jobCardNo: 1613, itemName: 'Wrong job' },
        { id: 2, jobCardId: 1653, jobCardNo: null, itemName: 'Alphabet' },
      ];
    },
  }, new Set(['src/lib/mode.js', 'src/lib/dispatch-erp-client.js']));
  const controller = new AbortController();
  const body = await (await route.GET(new Request('http://local/api/dispatch/job-lookup?jobNo=1552', { signal: controller.signal }))).json();
  assert.deepEqual(reads.map(read => read.filter), [{ jobCardNo: '1552' }, { jobCardId: 1653 }]);
  assert.deepEqual(body.orders.map(order => order.id), [2]);
  assert.equal(body.orderStatus, 'found');
  assert.ok(reads.every(read => read.options.signal === reads[0].options.signal));
  controller.abort();
  assert.equal(reads[0].options.signal.aborted, true);
});

test('a confirmed job with no matching dispatch orders reports missing instead of offering unrelated orders', async () => {
  const route = await applicationModule('src/app/api/dispatch/job-lookup/route.js', {
    canAccessDispatch: async () => true,
    findErpJobCards: async () => [{ id: 1653, jobCardNumber: 1552 }],
    listDispatchOrders: async () => [{ id: 1, jobCardId: 1714, jobCardNo: 1613 }],
  }, new Set(['src/lib/mode.js', 'src/lib/dispatch-erp-client.js']));
  const body = await (await route.GET(new Request('http://local/api/dispatch/job-lookup?jobNo=1552'))).json();
  assert.equal(body.confirmed, true);
  assert.equal(body.orderStatus, 'missing');
  assert.deepEqual(body.orders, []);
});
