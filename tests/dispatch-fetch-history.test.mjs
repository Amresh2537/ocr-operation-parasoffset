import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { fetchRunLabel, fetchConnectionStatus, fetchHistoryQuery, fetchTime } from '../src/lib/dispatch-fetch-history.mjs';

test('fetch history distinguishes empty checks, real receipts, reconciliation and partial failures', () => {
  assert.equal(fetchRunLabel({ status: 'RECORDED', documentsRecorded: 0, linesRecorded: 0 }), 'No new data');
  assert.equal(fetchRunLabel({ status: 'RECORDED', documentsRecorded: 4, linesRecorded: 6 }), 'Data received');
  assert.equal(fetchRunLabel({ status: 'RECORDED', alreadyKnownDocuments: 20 }), 'Existing vouchers checked');
  assert.equal(fetchRunLabel({ status: 'FAILED', documentsRecorded: 4 }), 'Failed after partial receipt');
  assert.equal(fetchRunLabel({ status: 'FAILED' }), 'Fetch failed');
  assert.equal(fetchRunLabel({ status: 'RECEIVING' }), 'Receiving data');
});

test('connection freshness uses server contact rather than a historical successful sync', () => {
  const now = Date.parse('2026-10-30T12:00:00Z');
  assert.equal(fetchConnectionStatus({ updatedAt: '2026-10-30T11:59:00Z', lastSuccessfulSyncAt: '2026-10-25T12:00:00Z' }, now), 'Recently connected');
  assert.equal(fetchConnectionStatus({ updatedAt: '2026-10-25T12:00:00Z' }, now), 'Offline / no recent contact');
  assert.match(fetchTime('2026-10-30T11:00:00Z'), /4:30:00 pm/i);
});

test('history filters bound pages, validate batch IDs and search receipt events literally', () => {
  for (const query of ['page=0', 'page=1.2', 'view=unknown', 'syncId=invalid']) assert.throws(() => fetchHistoryQuery(new URLSearchParams(query)), error => error.status === 400);
  const query = fetchHistoryQuery(new URLSearchParams('view=items&bridgeId=new-pc&search=BOX%2B&page=3'));
  assert.equal(query.pageSize, 25);
  assert.equal(query.filter.ruleResult, 'tally_source_ingest');
  assert.equal(query.filter.bridgeId, 'new-pc');
  assert.equal(query.filter.$or[0].docNo.$regex, 'BOX\\+');
});

let permitted = true, admin = true, reads = 0, calls = [];
const services = {
  canAccessDispatch: async () => permitted,
  erpSession: async () => ({ user: { userId: 'admin' } }),
  isErpAdminSession: async () => admin,
  errorResponse: error => Response.json({ error: error.message }, { status: error.status || 500 }),
  database: async () => {
    reads++;
    return { collection(name) { return {
      find(filter, options) {
        const call = { name, filter, options }; calls.push(call);
        return { sort(sort) { call.sort = sort; return this; }, skip(skip) { call.skip = skip; return this; }, limit(limit) { call.limit = limit; return this; }, async toArray() { return name === 'dispatch_audit' ? [{ _id: 'receipt', docNo: '772/2026-27', timestamp: new Date('2026-10-25T13:28:54Z'), extractedFields: { itemName: 'PRINTED BOX' } }] : []; } };
      },
      async findOne(filter, options) { calls.push({ name, filter, options }); return name === 'dispatch_documents' ? { _id: 'source', voucherNumber: '772/2026-27', sourceUpdatedAt: new Date('2026-10-25T13:28:54Z') } : { _id: 'batch', status: 'RECORDED', documentsRecorded: 0, completedAt: new Date('2026-10-25T13:31:47Z') }; },
      async countDocuments(filter) { calls.push({ name, countFilter: filter }); return 51; },
    }; } };
  },
};
const { GET } = await applicationModule('src/app/api/dispatch/fetch-history/route.js', services, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/erp.js', 'src/lib/http.js']));

test('Manage history requires both dispatch and administrator access before reading data', async () => {
  reads = 0; permitted = false;
  assert.equal((await GET(new Request('http://local/api/dispatch/fetch-history'))).status, 403);
  permitted = true; admin = false;
  assert.equal((await GET(new Request('http://local/api/dispatch/fetch-history'))).status, 403);
  assert.equal(reads, 0); admin = true;
  assert.equal((await GET(new Request('http://local/api/dispatch/fetch-history?page=0'))).status, 400);
  assert.equal(reads, 0);
});

test('received item history is paged from immutable ingestion audits and keeps receipt time separate from checks', async () => {
  calls = [];
  const response = await GET(new Request('http://local/api/dispatch/fetch-history?view=items&bridgeId=new-pc&page=2'));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.pages, 3);
  assert.equal(body.rows[0].docNo, '772/2026-27');
  assert.notEqual(body.latestDocument.sourceUpdatedAt, body.latestCheck.completedAt);
  const itemRead = calls.find(call => call.name === 'dispatch_audit' && call.options);
  assert.deepEqual(itemRead.sort, { date: -1, docNo: 1, timestamp: -1, _id: -1 });
  assert.equal(itemRead.skip, 25); assert.equal(itemRead.limit, 25);
  assert.deepEqual(itemRead.filter, { bridgeId: 'new-pc', ruleResult: 'tally_source_ingest', date: { $gte: '2026-04-01' } });
  assert.equal(itemRead.options.projection['extractedFields.itemName'], 1);
  assert.ok(!('rawUsage' in itemRead.options.projection));
  const connectionRead = calls.find(call => call.name === 'dispatch_settings');
  assert.ok(!('token' in connectionRead.options.projection));
  assert.match(response.headers.get('cache-control'), /no-store/);
});
