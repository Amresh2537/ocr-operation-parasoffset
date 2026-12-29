import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { missingReferencesInput, missingReferencesFilter, missingReferenceItem } from '../src/lib/dispatch-missing-references-api.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { NextRequest } from 'next/server.js';
import { createWorkspaceProxy } from '../src/lib/workspace-proxy.mjs';

const input = query => missingReferencesInput(new URLSearchParams(query));

test('proxy allows only the report GET with its dedicated key and keeps neighboring endpoints protected', async () => {
  const previous = process.env.DISPATCH_REPORT_API_KEY;
  try {
    const key = process.env.DISPATCH_REPORT_API_KEY = 'test-key-'.repeat(8);
    const proxy = createWorkspaceProxy(async () => assert.fail('No browser session should be required for an authenticated report pull'));
    const request = (path, method = 'GET', authorization = `Bearer ${key}`) => new NextRequest(`https://test${path}`, { method, headers: { authorization } });
    const path = '/api/erp/dispatch/missing-references';
    assert.equal((await proxy(request(path))).headers.get('x-middleware-next'), '1');
    assert.equal((await proxy(request(path, 'GET', 'Bearer wrong'))).status, 401);
    assert.equal((await proxy(request(path, 'POST'))).status, 401);
    for (const neighbor of ['/api/erp/job-cards', '/api/dispatch/entries', path + '/other']) {
      assert.equal((await proxy(request(neighbor))).status, 401);
    }
    delete process.env.DISPATCH_REPORT_API_KEY;
    assert.equal((await proxy(request(path))).status, 503);
  } finally {
    if (previous === undefined) delete process.env.DISPATCH_REPORT_API_KEY;
    else process.env.DISPATCH_REPORT_API_KEY = previous;
  }
});

test('ERP report accepts date range, customer alone, and combined filters without a financial-year floor', () => {
  assert.equal(input('customer=Buyer').from, '');
  const options = input('from=2024-01-01&to=2024-01-31&customer=A%2BB+(P)+Ltd.&missing=both&type=delivery');
  const filter = missingReferencesFilter(options);
  assert.deepEqual(filter.voucherDate, { $gte: '2024-01-01', $lte: '2024-01-31' });
  assert.equal(filter.partyName.$regex, '^A\\+B \\(P\\) Ltd\\.$');
  assert.equal(new RegExp(filter.partyName.$regex, 'i').test('a+b (p) ltd.'), true);
  assert.equal(new RegExp(filter.partyName.$regex, 'i').test('AAAB (P) LtdX'), false);
  assert.ok(filter.$expr.$and[0].$and, 'Main-item classification must run in the database before pagination');
  assert.ok(filter.$expr.$and[1].$and);
  assert.ok(filter.$or);
  assert.equal(filter.sourcePresent.$ne, false);
  assert.ok(filter.processingState.$nin.includes('SOURCE_CANCELLED'));
  assert.ok(missingReferencesFilter(input('customer=Buyer')).$expr.$and[1].$or);
});

test('invalid and ambiguous filters fail before a database query', () => {
  for (const query of ['', 'from=2026-01-01', 'from=2026-02-30&to=2026-03-01',
    'from=2026-02-01&to=2026-01-01', 'customer=Buyer&limit=1001', 'customer=Buyer&limit=0',
    'customer=Buyer&limit=1.5', 'customer=Buyer&cursor=bad', 'customer=Buyer&type=anything',
    'customer=Buyer&missing=all', 'customer=Buyer&customer=Other', 'customer=Buyer&unknown=1']) {
    assert.throws(() => input(query), { status: 400 }, query);
  }
});

test('flags describe imported source references, including partial omissions, regardless of ERP matches', () => {
  const row = { _id: new ObjectId(), voucherNumber: 'INV/1', voucherTypeName: 'GST SALE', voucherDate: '2026-12-01',
    itemName: 'Printed boxes', quantity: '1,200', rate: 0,
    automaticMatch: { jobCardNo: 123, serialNumber: 456 }, overrides: { values: { jobCardNo: '123', serialReference: '456' } } };
  const before = structuredClone(row);
  assert.deepEqual(missingReferenceItem(row), {
    id: String(row._id), company_key: '', customer_name: '', document_number: 'INV/1', document_type: 'invoice',
    document_date: '2026-12-01', item_description: 'Printed boxes', item_quantity: 1200, item_rate: 0,
    item_unit: '', job_card_number_specified: 'no', serial_number_specified: 'no',
  });
  assert.equal(missingReferenceItem({ ...row, jobReference: 'JC 123' }).job_card_number_specified, 'yes');
  assert.equal(missingReferenceItem({ ...row, serialReference: 'AB/123' }).serial_number_specified, 'yes');
  for (const value of [null, '', '  ', '-', '0', '000', 'N/A', 'NULL']) {
    const item = missingReferenceItem({ ...row, jobReference: value, serialReference: value });
    assert.equal(item.job_card_number_specified, 'no');
    assert.equal(item.serial_number_specified, 'no');
  }
  const delivery = missingReferenceItem({ ...row, voucherTypeName: 'Delivery Note', deliveryNoteNo: 'DN/7', quantity: '', rate: 'invalid' });
  assert.equal(delivery.document_number, 'DN/7');
  assert.equal(delivery.document_type, 'delivery_note');
  assert.equal(delivery.item_quantity, null);
  assert.equal(delivery.item_rate, null);
  assert.deepEqual(structuredClone(row), before);
});

async function routeWithRows(rows) {
  const calls = [];
  const route = await applicationModule('src/app/api/erp/dispatch/missing-references/route.js', {
    database: async options => {
      calls.push({ database: options });
      return { collection: name => {
        assert.equal(name, 'dispatch_lines');
        return { find: (filter, options) => {
          calls.push({ filter, options });
          return { sort: sort => { calls.push({ sort }); return { limit: limit => {
            calls.push({ limit }); return { toArray: async () => rows };
          } }; } };
        } };
      } };
    },
  }, new Set(['src/lib/mongodb.js']));
  return { ...route, calls };
}

test('API denies missing and incorrect keys without accessing storage and fails closed when unconfigured', async () => {
  const previous = process.env.DISPATCH_REPORT_API_KEY;
  try {
    process.env.DISPATCH_REPORT_API_KEY = 'test-key-'.repeat(8);
    const { GET, calls } = await routeWithRows([]);
    for (const authorization of ['', 'Bearer wrong']) {
      const response = await GET(new Request('http://test/api?customer=Buyer', { headers: { authorization } }));
      assert.equal(response.status, 401);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
    }
    delete process.env.DISPATCH_REPORT_API_KEY;
    assert.equal((await GET(new Request('http://test/api?customer=Buyer'))).status, 503);
    assert.equal(calls.length, 0);
  } finally {
    if (previous === undefined) delete process.env.DISPATCH_REPORT_API_KEY;
    else process.env.DISPATCH_REPORT_API_KEY = previous;
  }
});

test('authenticated ERP pull paginates item lines with an immutable ID cursor and performs reads only', async () => {
  const previous = process.env.DISPATCH_REPORT_API_KEY;
  try {
    const key = process.env.DISPATCH_REPORT_API_KEY = 'test-key-'.repeat(8);
    const ids = [new ObjectId('000000000000000000000001'), new ObjectId('000000000000000000000002')];
    const { GET, calls } = await routeWithRows(ids.map(_id => ({ _id, voucherNumber: 'INV/1', itemName: 'Box' })));
    const response = await GET(new Request('http://test/api?customer=Buyer&limit=1', { headers: { authorization: `Bearer ${key}` } }));
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.count, 1);
    assert.equal(body.has_more, true);
    assert.equal(body.next_cursor, String(ids[0]));
    assert.equal(body.data[0].job_card_number_specified, 'no');
    assert.equal(calls.find(call => call.limit).limit, 2);
    assert.deepEqual(calls.find(call => call.sort).sort, { _id: 1 });
    assert.deepEqual(calls[0].database, { ensureIndexes: false, interactive: true });
    const next = await routeWithRows([ { _id: ids[1] } ]);
    const last = await next.GET(new Request(`http://test/api?customer=Buyer&limit=1&cursor=${body.next_cursor}`, { headers: { authorization: `Bearer ${key}` } }));
    assert.equal((await last.json()).next_cursor, null);
    assert.equal(String(next.calls.find(call => call.filter).filter._id.$gt), String(ids[0]));
    const invalid = await routeWithRows([]);
    assert.equal((await invalid.GET(new Request('http://test/api?from=invalid', { headers: { authorization: `Bearer ${key}` } }))).status, 400);
    assert.equal(invalid.calls.length, 0);
  } finally {
    if (previous === undefined) delete process.env.DISPATCH_REPORT_API_KEY;
    else process.env.DISPATCH_REPORT_API_KEY = previous;
  }
});
