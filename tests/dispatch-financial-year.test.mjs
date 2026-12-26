import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchEntryDateRange, dispatchFinancialYear, dispatchExportFilename } from '../src/lib/dispatch-financial-year.mjs';
import { dispatchListQuery } from '../src/lib/dispatch-entry-list.mjs';
import { dispatchRecordedFilter } from '../src/lib/dispatch-register-analytics.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

test('explicit financial years cover April 1 through March 31, and legacy callers retain their original scope', () => {
  assert.deepEqual(dispatchEntryDateRange(new URLSearchParams('fy=2025-26')), { $gte: '2025-04-01', $lte: '2026-03-31' });
  assert.deepEqual(dispatchEntryDateRange(new URLSearchParams('fy=2026-27')), { $gte: '2026-04-01', $lte: '2027-03-31' });
  assert.deepEqual(dispatchEntryDateRange(new URLSearchParams()), { $gte: '2026-04-01' });
  assert.equal(dispatchFinancialYear(new URLSearchParams()), null);
  for (const fy of ['2025-26', '2026-27']) {
    const params = new URLSearchParams({ fy, state: 'PENDING', showSuccessful: '0' });
    const expected = dispatchEntryDateRange(params);
    assert.deepEqual(dispatchListQuery(params).filter.$and.find(part => part.voucherDate).voucherDate, expected);
    assert.deepEqual(dispatchRecordedFilter(params).$and.find(part => part.voucherDate).voucherDate, expected);
    const dates = ['2025-03-31', '2025-04-01', '2026-03-31', '2026-04-01', '2027-03-31', '2027-04-01'];
    assert.deepEqual(dates.filter(date => date >= expected.$gte && date <= expected.$lte), fy === '2025-26' ? ['2025-04-01', '2026-03-31'] : ['2026-04-01', '2027-03-31']);
  }
});

test('date filters intersect the selected year without widening it; invalid years and dates fail', () => {
  assert.deepEqual(dispatchEntryDateRange(new URLSearchParams('fy=2025-26&from=2025-01-01&to=2026-12-31')), { $gte: '2025-04-01', $lte: '2026-03-31' });
  assert.deepEqual(dispatchEntryDateRange(new URLSearchParams('fy=2025-26&from=2025-12-01&to=2026-01-31')), { $gte: '2025-12-01', $lte: '2026-01-31' });
  const outside = dispatchEntryDateRange(new URLSearchParams('fy=2025-26&from=2026-12-01'));
  assert.ok(outside.$gte > outside.$lte, 'An entirely outside range must match no documents');
  for (const query of ['fy=2024-25', 'fy=2025', 'fy=2025-26&from=2025-02-30', 'fy=2025-26&from=2025-12-01&to=2025-11-01']) {
    assert.throws(() => dispatchListQuery(new URLSearchParams(query)), error => error.status === 400);
  }
});

test('download names identify the selected year without changing the nine CSV columns', () => {
  const date = new Date('2026-12-26T09:00:00Z');
  for (const format of ['csv', 'pdf']) assert.equal(dispatchExportFilename(new URLSearchParams('fy=2025-26'), format, date), `dispatch-entries-FY-2025-26-2026-12-26.${format}`);
  assert.equal(dispatchExportFilename(new URLSearchParams(), 'csv', date), 'dispatch-entries-2026-12-26.csv');
});

test('buyer lists use the same selected-year dates and retain legacy history support', async () => {
  const filters = [];
  const { GET } = await applicationModule('src/app/api/dispatch/parties/route.js', {
    canAccessDispatch: async () => true, scheduleMongoRead: async work => work(),
    database: async () => ({ collection: () => ({ distinct: async (_field, filter) => { filters.push(filter); return ['Historical Buyer']; } }) }),
  }, new Set(['src/lib/mode.js', 'src/lib/mongodb.js', 'src/lib/mongo-work.mjs']));
  for (const fy of ['2025-26', '2026-27']) {
    const response = await GET(new Request(`http://local/api/dispatch/parties?fy=${fy}`));
    assert.equal(response.status, 200);
    assert.deepEqual(filters.at(-1).voucherDate, dispatchEntryDateRange(new URLSearchParams({ fy })));
  }
  await GET(new Request('http://local/api/dispatch/parties?history=1'));
  assert.equal('voucherDate' in filters.at(-1), false);
  assert.equal((await GET(new Request('http://local/api/dispatch/parties?fy=invalid'))).status, 400);
  assert.equal(filters.length, 3);
});
