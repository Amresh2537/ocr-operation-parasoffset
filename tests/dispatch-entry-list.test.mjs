import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { compareDispatchEntries, dispatchEntryGroups, dispatchJobMatches, dispatchJobs, dispatchListQuery, dispatchPendingReason } from '../src/lib/dispatch-entry-list.mjs';

const row = (id, voucherNumber, sourceLineIndex, extra = {}) => ({ id, companyKey: 'paras', voucherTypeName: 'Sales', voucherGuid: voucherNumber, voucherNumber, sourceLineIndex, voucherDate: '2026-10-29', ...extra });
test('register uses voucher date, natural invoice numbers and original bill item order', () => {
  const rows = [row('c', '10/2026-27', 0), row('b', '2/2026-27', 1), row('a', '2/2026-27', 0), row('old', '1/2026-27', 0, { voucherDate: '2026-10-28' })];
  assert.deepEqual([...rows].sort(compareDispatchEntries).map(item => item.id), ['a', 'b', 'c', 'old']);
  assert.deepEqual([...rows].sort((a, b) => compareDispatchEntries(a, b, { direction: 'asc' })).map(item => item.id), ['old', 'a', 'b', 'c']);
  assert.deepEqual([...rows].reverse().sort(compareDispatchEntries).map(item => item.id), ['a', 'b', 'c', 'old']);
});

test('job grouping uses confirmed jobs and ERP splits without presenting suggestions as confirmed', () => {
  assert.deepEqual(dispatchJobs({ jobReference: '100', overrides: { values: { jobCardNo: '200' } } }), ['200']);
  assert.deepEqual(dispatchJobs({ proposedPayloads: [{ jobCardNo: 200 }, { jobCardNo: 201 }, { jobCardNo: 200 }] }), ['200', '201']);
  assert.deepEqual(dispatchJobs({ suggestedMatch: { jobCardNo: 999 } }), []);
  const rows = [row('a', '1', 0, { jobReference: '10' }), row('b', '2', 0, { jobReference: '2' }), row('c', '3', 0)];
  const sorted = [...rows].sort((a, b) => compareDispatchEntries(a, b, { group: 'job' }));
  assert.deepEqual(dispatchEntryGroups(sorted, 'job').map(group => group.title), ['Job 2', 'Job 10', 'Job number missing']);
  assert.equal(dispatchEntryGroups([rows[0], { ...rows[0], id: 'different-company', companyKey: 'other' }]).length, 2);
});

test('pending reason distinguishes ready, report-only, uncertain writes and review flags', () => {
  assert.match(dispatchPendingReason({ processingState: 'READY_TO_POST', syncMode: 'LIVE' }), /Ready for ERP/);
  assert.match(dispatchPendingReason({ processingState: 'READY_TO_POST', reportOnly: true }), /Report only/);
  assert.match(dispatchPendingReason({ processingState: 'VERIFICATION_REQUIRED' }), /Verify previous/);
  assert.equal(dispatchPendingReason({ processingState: 'REVIEW_REQUIRED', flags: [{ severity: 'block', reason: 'Missing challan' }] }), 'Missing challan');
  assert.equal(dispatchPendingReason({ processingState: 'ERROR', lastTechnicalError: 'ERP unavailable' }), 'ERP unavailable');
});

test('server filters validate date ranges and pagination and escape literal searches', () => {
  for (const query of ['page=0', 'page=1.5', 'state=made-up', 'from=2026-02-30', 'from=2026-10-30&to=2026-10-29', 'view=admin', 'direction=invalid', `search=${'a'.repeat(151)}`]) {
    assert.throws(() => dispatchListQuery(new URLSearchParams(query)), error => error.status === 400);
  }
  const query = dispatchListQuery(new URLSearchParams('page=4&client=A%2BB&search=%5Bbox%5D&from=2026-10-01&to=2026-10-30&state=PENDING'));
  assert.equal(query.page, 4);
  assert.equal(query.pageSize, 50);
  assert.equal(query.filter.$and.find(part => part.partyName).partyName.$regex, 'A\\+B');
  const states = query.filter.$and.find(part => part.processingState).processingState.$in;
  assert.ok(states.includes('ERROR') && states.includes('VERIFICATION_REQUIRED') && states.includes('SOURCE_CHANGED_AFTER_POST'));
  assert.ok(!states.includes('POSTED') && !states.includes('REJECTED'));
});

test('job lookup searches whole numeric references including split payloads and leading zeros', () => {
  const { filter } = dispatchListQuery(new URLSearchParams('job=JOB%2000900'));
  const expression = filter.$and[0].$expr.$anyElementTrue[0].$map;
  const regex = new RegExp(expression.in.$regexMatch.regex, 'i');
  for (const value of ['900', '00900', 'JOB: 900']) assert.ok(regex.test(value));
  for (const value of ['1900', '9001']) assert.ok(!regex.test(value));
  assert.deepEqual(expression.input.$concatArrays[1].$map.input, { $ifNull: ['$proposedPayloads', []] });
});

let allowed = true, databaseReads = 0, calls = [];
const services = {
  canAccessDispatch: async () => allowed,
  errorResponse: error => Response.json({ error: error.message }, { status: error.status || 500 }),
  database: async () => {
    databaseReads++;
    return { collection: () => ({
      find(filter, options) {
        calls.push({ filter, options });
        return { collation(value) { calls.push({ collation: value }); return this; }, sort(value) { calls.push({ sort: value }); return this; }, skip(value) { calls.push({ skip: value }); return this; }, limit(value) { calls.push({ limit: value }); return this; }, async toArray() { return [{ _id: 'old-entry-151', ...row('old-entry-151', '2', 0) }]; } };
      },
      aggregate(pipeline) { calls.push({ pipeline }); return { async toArray() { return [{ _id: 'READY_TO_POST', count: 151 }, { _id: 'ERROR', count: 2 }]; } }; },
    }) };
  },
};
const { GET } = await applicationModule('src/app/api/dispatch/entries/route.js', services, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/http.js']));

test('register endpoint authorizes before database access and validates before querying', async () => {
  databaseReads = 0; allowed = false;
  assert.equal((await GET(new Request('http://local/api/dispatch/entries'))).status, 403);
  assert.equal(databaseReads, 0);
  allowed = true;
  assert.equal((await GET(new Request('http://local/api/dispatch/entries?from=bad'))).status, 400);
  assert.equal(databaseReads, 0);
});

test('register paginates full database history and counts all filtered states independently of page', async () => {
  calls = []; allowed = true;
  const response = await GET(new Request('http://local/api/dispatch/entries?page=4&job=900&state=PENDING'));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.total, 153);
  assert.equal(body.pages, 4);
  assert.equal(body.rows[0].id, 'old-entry-151');
  assert.equal(body.states.ERROR, 2);
  assert.ok(calls.some(call => call.skip === 150));
  assert.ok(calls.some(call => call.limit === 50));
  assert.deepEqual(calls.find(call => call.pipeline).pipeline[0].$match, calls[0].filter);
  assert.deepEqual(calls.find(call => call.collation).collation, { locale: 'en', numericOrdering: true });
  assert.equal(calls[0].options.projection.sourceLineIndex, 1);
  assert.match(response.headers.get('cache-control'), /no-store/);
});


test('job filter finds automatic matches, suggestions, overrides and recorded split jobs consistently', () => {
  const rows = [
    { jobReference: 'JOB: 001411' },
    { automaticMatch: { jobCardNo: 1411 } },
    { suggestedMatch: { jobCardNo: 1411 } },
    { overrides: { values: { jobCardNo: '1411' } } },
    { existingDispatch: { jobCardNo: 1411 } },
    { proposedPayloads: [{ jobCardNo: 99 }, { jobCardNo: 1411 }] },
    { erpTransactions: [{ jobCardNo: 1411 }] },
  ];
  for (const query of ['1411', '001411', 'JC 1411', 'JC-1411', 'JOB: 001411']) {
    const expression = dispatchListQuery(new URLSearchParams({ job: query })).filter.$and[0].$expr.$anyElementTrue[0].$map;
    const regex = new RegExp(expression.in.$regexMatch.regex, 'i');
    for (const row of rows) {
      assert.equal(dispatchJobMatches(row, query), true, JSON.stringify({ row, query }));
      const values = expression.input.$concatArrays.flatMap(part => Array.isArray(part)
        ? part.map(path => path.slice(1).split('.').reduce((value, key) => value?.[key], row))
        : part.$map.input.$ifNull ? (row[part.$map.input.$ifNull[0].slice(1)] || []).map(item => item.jobCardNo) : []);
      assert.ok(values.some(value => value != null && regex.test(String(value))));
    }
    for (const jobReference of ['14110', '11411', '', null]) assert.equal(dispatchJobMatches({ jobReference }, query), false);
    assert.equal(dispatchJobMatches({ challanNo: '1411' }, query), false, 'A challan number is not a job number');
  }
  assert.deepEqual(dispatchJobs({ automaticMatch: { jobCardNo: 1411 } }), ['1411']);
  assert.deepEqual(dispatchJobs({ suggestedMatch: { jobCardNo: 1411 } }), []);
});

test('891 filter finds a printed JOB reference before the extracted job field is populated', () => {
  const expression = dispatchListQuery(new URLSearchParams('view=review&job=891')).filter.$and.find(part => part.$expr).$expr.$anyElementTrue[0].$map;
  const sourceExpressions = expression.input.$concatArrays.slice(3).map(part => part.$map);
  const matchesServerSource = row => sourceExpressions.some(map => {
    const extraction = map.input.$regexFindAll;
    const path = extraction.input.$convert.input.slice(1);
    const text = String(path.split('.').reduce((value, key) => value?.[key], row) || '');
    const matches = [...text.matchAll(new RegExp(extraction.regex, 'gi'))];
    return matches.some(match => new RegExp(expression.in.$regexMatch.regex, 'i').test(match[1]));
  });
  for (const row of [
    { jobReference: '', description: 'ARTWIZ FOR CLASS 2 S.NO:- 1903, JOB:- 891' },
    { source: { description: 'S.NO:- 1903, JOB:- 00891' } },
    { itemName: 'ARTWIZ JOB: 891' },
    { sourceOriginal: { description: 'JC 891' } },
    { description: 'JOB 773 and JOB 891' },
  ]) {
    assert.equal(dispatchJobMatches(row, '891'), true);
    assert.equal(matchesServerSource(row), true);
  }
  for (const description of ['Invoice 891/2026-27 S.NO:- 891 ISBN 891', 'JOB:- 1891', 'JOB:- 8910', 'JOB WORK 891']) {
    assert.equal(dispatchJobMatches({ description }, '891'), false, description);
    assert.equal(matchesServerSource({ description }), false, description);
  }
  assert.ok(dispatchListQuery(new URLSearchParams('view=review&job=891')).filter.$and.some(part => part.processingState), 'Review queue retains pending-only scope');
});
