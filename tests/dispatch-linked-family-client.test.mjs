import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

test('missing-JC lookup uses complete fiscal-year FMS data and matches the exact buyer and product, without writes', async t => {
  const original = globalThis.fetch, cache = globalThis.__dispatchFmsYearCache;
  const env = { ...process.env };
  t.after(() => { globalThis.fetch = original; globalThis.__dispatchFmsYearCache = cache; process.env = env; });
  process.env.ERP_DISPATCH_BASE_URL = 'https://erp.example.test'; process.env.ERP_DISPATCH_API_KEY = 'test-only';
  globalThis.__dispatchFmsYearCache = new Map();
  const partyName = 'ALL INDIA S S JAIN CONFERENCE', itemName = 'JAIN PRAKASH WEEKLY NEWS PAPER NOVEMBER 3RD ISSUE 2026';
  const rows = [{ id: 18238, jobNo: 1587, serialNumber: 3036, itemName, partyName },
    { id: 2, itemName, partyName: 'ANOTHER BUYER' }, { id: 3, partyName, itemName: itemName.replace('3RD', '4TH') }];
  let reads = 0;
  globalThis.fetch = async (url, options) => {
    assert.equal(options.method, 'GET');
    assert.equal(new URL(url).searchParams.get('fyStart'), '2026-04-01');
    assert.equal(new URL(url).searchParams.get('fyEnd'), '2027-03-31');
    reads++;
    return Response.json({ data: rows, total: rows.length, page: 1 });
  };
  const api = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  assert.deepEqual((await api.findFmsEntries({ itemName, partyName, voucherDate: '2026-11-17' })).map(row => row.id), [18238]);
  assert.deepEqual((await api.findFmsEntries({ serialNumber: '3036', voucherDate: '2026-11-17' })).map(row => row.id), [18238]);
  assert.equal(reads, 1, 'the complete fiscal-year cache is reused for exact serial and title lookups');
  assert.deepEqual(await api.findFmsEntries({ itemName, voucherDate: '2026-11-17' }), [], 'a generic title alone cannot trigger inference');
});
