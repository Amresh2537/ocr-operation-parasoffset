import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { compareDispatchEntries, dispatchEntryGroups, dispatchJobMatches, dispatchJobs, dispatchListQuery, dispatchPendingReason, dispatchStateMatches, dispatchTextMatches } from '../src/lib/dispatch-entry-list.mjs';
import { dispatchEntryPagePipeline } from '../src/lib/dispatch-entry-page.mjs';

const row = (id, voucherNumber, sourceLineIndex, extra = {}) => ({ id, companyKey: 'paras', voucherTypeName: 'Sales', voucherGuid: voucherNumber, voucherNumber, sourceLineIndex, voucherDate: '2026-10-29', ...extra });
test('service charges are excluded from the main entry list for every status', () => {
  const charge = row('charge', '2745/2026-27', 1, { processingState: 'REVIEW_REQUIRED', quantityRole: 'charge_only' });
  for (const state of ['PENDING', 'REVIEW_REQUIRED', 'NEEDS_VERIFICATION']) assert.equal(dispatchStateMatches(charge, state), false);
  assert.equal(dispatchStateMatches(charge, 'ALL'), false);
  assert.equal(dispatchStateMatches({ ...charge, quantityRole: 'physical_item' }, 'PENDING'), true);
  for (const query of ['view=review', 'state=PENDING', 'state=REVIEW_REQUIRED', 'state=NEEDS_VERIFICATION']) {
    const { filter } = dispatchListQuery(new URLSearchParams(query));
    assert.deepEqual(filter.$and.find(part => part.quantityRole), { quantityRole: { $ne: 'charge_only' } });
  }
  assert.deepEqual(dispatchListQuery(new URLSearchParams('view=entries&state=ALL')).filter.$and.find(part => part.quantityRole), { quantityRole: { $ne: 'charge_only' } });
});
test('multiple buyers use exact names in one OR selection, retaining date and status filters', () => {
  const params = new URLSearchParams({ state: 'POSTED', from: '2026-09-01', to: '2026-09-30' });
  params.append('party', 'VEE PEE CREATIONS PVT LTD');
  params.append('party', 'Buyer (A+B)');
  params.append('party', 'VEE PEE CREATIONS PVT LTD');
  const { filter } = dispatchListQuery(params);
  assert.deepEqual(filter.$and.find(clause => clause.partyName), { partyName: { $in: ['VEE PEE CREATIONS PVT LTD', 'Buyer (A+B)'] } });
  assert.deepEqual(filter.$and.find(clause => clause.processingState), { processingState: { $in: ['POSTED', 'FORCE_CLOSED'] } });
  assert.deepEqual(filter.$and.find(clause => clause.voucherDate).voucherDate, { $gte: '2026-09-01', $lte: '2026-09-30' });
  params.append('party', 'x'.repeat(301));
  assert.throws(() => dispatchListQuery(params), /Select up to 5000 buyers/);
});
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
  assert.match(dispatchPendingReason({ processingState: 'READY_TO_POST', reportOnly: true }), /automatic queue/);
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
  const expression = filter.$and.find(part => part.$expr).$expr.$anyElementTrue[0].$map;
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
      aggregate(pipeline, options) { calls.push({ pipeline, options }); return { async toArray() { return pipeline.length === 2 && pipeline[1].$group ? [{ _id: 'POSTED', count: 8 }, { _id: 'ALREADY_RECORDED', count: 642 }] : pipeline.some(stage => stage.$lookup) ? [{ _id: 'old-entry-151', ...row('old-entry-151', '2', 0) }] : [{ _id: 'READY_TO_POST', count: 151, tallyMissing: 20, erpHeld: 3, held: 25 }, { _id: 'ERROR', count: 2, tallyMissing: 0, erpHeld: 2, held: 2 }]; } }; },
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
  assert.deepEqual(body.recorded, { posted: 8, alreadyRecorded: 642 });
  assert.deepEqual(body.analytics, { total: 153, held: 27, tallyMissing: 20, erpHeld: 5, otherHeld: 2, completed: 0, remaining: 126 });
  const page = calls.find(call => call.pipeline?.some(stage => stage.$lookup));
  const counts = calls.find(call => call.pipeline?.some(stage => stage.$group));
  assert.ok(page.pipeline.some(stage => stage.$skip === 150));
  assert.ok(page.pipeline.some(stage => stage.$limit === 50));
  assert.deepEqual(counts.pipeline[0].$match, page.pipeline[0].$match);
  assert.deepEqual(page.options.collation, { locale: 'en', numericOrdering: true });
  assert.equal(page.pipeline.find(stage => stage.$lookup).$lookup.pipeline[0].$project.sourceLineIndex, 1);
  assert.equal(page.pipeline.find(stage => stage.$lookup).$lookup.pipeline[0].$project.attemptId, 1, 'List rows must retain closure eligibility');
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
    const expression = dispatchListQuery(new URLSearchParams({ job: query })).filter.$and.find(part => part.$expr).$expr.$anyElementTrue[0].$map;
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


test('register always excludes pre-April documents even when an earlier filter is requested', () => {
  for (const query of ['', 'from=2026-02-01', 'from=2026-04-01']) {
    assert.equal(dispatchListQuery(new URLSearchParams(query)).filter.$and.find(part => part.voucherDate).voucherDate.$gte, '2026-04-01');
  }
  assert.equal(dispatchListQuery(new URLSearchParams('from=2026-05-01')).filter.$and.find(part => part.voucherDate).voucherDate.$gte, '2026-05-01');
  const rows = [row('later', '1', 0, { voucherDate: '2026-04-02', updatedAt: '2026-04-02' }), row('earlier', '2', 0, { voucherDate: '2026-04-01', updatedAt: '2026-11-10' })];
  assert.deepEqual(rows.sort((a, b) => compareDispatchEntries(a, b, { direction: 'asc' })).map(row => row.id), ['earlier', 'later']);
});

test('document search includes DN, challan, job and lot references with identical literal UI/server matching', () => {
  for (const field of ['voucherNumber', 'challanNo', 'linkedDnNos', 'partyName', 'itemName', 'description', 'jobReference', 'serialReference', 'poNumber', 'lotReference']) {
    const row = { [field]: 'Prefix A+B[12]. suffix' };
    const { filter } = dispatchListQuery(new URLSearchParams({ search: 'a+b[12].' }));
    const clauses = filter.$and.find(part => part.$or).$or;
    assert.equal(dispatchTextMatches(row, '  a+b[12].  '), true, field);
    assert.equal(clauses.some(clause => Object.entries(clause).some(([key, rule]) => new RegExp(rule.$regex, rule.$options).test(row[key] || ''))), true, field);
    assert.equal(dispatchTextMatches({ [field]: 'AAB12X' }, 'a+b[12].'), false, field);
  }
});

test('job number labels accept JOB CARD and JOB NO without partial numeric matches', () => {
  for (const query of ['900', '00900', 'JOB 900', 'JOB NO. 900', 'JOB CARD 900', 'JOB CARD NO.: 00900', 'JC#900']) {
    assert.equal(dispatchJobMatches({ jobReference: '900' }, query), true, query);
    assert.equal(dispatchJobMatches({ jobReference: '1900' }, query), false, query);
    assert.equal(dispatchJobMatches({ description: 'Printed box JOB CARD: 00900' }, query), true, query);
    const expression = dispatchListQuery(new URLSearchParams({ job: query })).filter.$and.find(part => part.$expr).$expr.$anyElementTrue[0].$map;
    assert.equal(new RegExp(expression.in.$regexMatch.regex, 'i').test('00900'), true, query);
  }
  for (const query of ['JOB', 'JC', 'JOB CARD NO.:']) assert.equal(dispatchJobMatches({ jobReference: '900' }, query), false, 'a label without a job number must not match every entry');
});

test('every displayed status option matches exactly its documented state set', () => {
  const states = ['UNPROCESSED', 'REVIEW_REQUIRED', 'ERROR', 'READY_TO_POST', 'VERIFICATION_REQUIRED', 'POSTED', 'ALREADY_RECORDED', 'REJECTED', 'SOURCE_CANCELLED', 'SOURCE_REMOVED', 'SOURCE_CHANGED_AFTER_POST', 'POSTING', 'SOURCE_OPTIONAL'];
  for (const state of states) for (const actual of states) assert.equal(dispatchStateMatches({ processingState: actual }, state), actual === state);
  assert.deepEqual(states.filter(processingState => dispatchStateMatches({ processingState }, 'COMPLETED')), ['POSTED', 'ALREADY_RECORDED']);
  assert.deepEqual(states.filter(processingState => dispatchStateMatches({ processingState }, 'NEEDS_VERIFICATION')), ['VERIFICATION_REQUIRED', 'POSTING']);
  assert.equal(states.filter(processingState => dispatchStateMatches({ processingState }, 'ALL')).length, states.length);
  assert.equal(dispatchStateMatches({ processingState: 'SOURCE_OPTIONAL' }, 'PENDING'), false);
});

test('combined filters are ANDed, date bounds are inclusive document dates, and oldest/newest order is stable', () => {
  const { filter, sort } = dispatchListQuery(new URLSearchParams({ search: 'DN/12', client: 'A+B', job: '900', from: '2026-04-01', to: '2026-04-30', state: 'ALREADY_RECORDED', direction: 'asc' }));
  assert.equal(filter.$and.length, 6);
  assert.deepEqual(filter.$and.find(part => part.voucherDate), { voucherDate: { $gte: '2026-04-01', $lte: '2026-04-30' } });
  assert.equal(sort.voucherDate, 1);
  assert.equal(sort._id, 1);
  assert.equal('updatedAt' in sort, false);
  assert.equal(dispatchListQuery(new URLSearchParams('direction=desc')).sort.voucherDate, -1);
});

test('pagination clamps a removed final page to the last matching page', async () => {
  calls = []; allowed = true;
  const response = await GET(new Request('http://local/api/dispatch/entries?page=7&state=ALREADY_RECORDED'));
  const body = await response.json();
  assert.equal(body.page, 4);
  assert.equal(body.pages, 4);
  const pageReads = calls.filter(call => call.pipeline?.some(stage => stage.$lookup));
  assert.ok(pageReads.some(call => call.pipeline.some(stage => stage.$skip === 150)));
  assert.equal(pageReads.length, 2);
  assert.deepEqual(pageReads[0].pipeline[0].$match, pageReads[1].pipeline[0].$match);
});

test('page sorting discards bulky source and ERP fields before sorting and loads details only after the limit', () => {
  const query = dispatchListQuery(new URLSearchParams('direction=asc&page=40'));
  const pipeline = dispatchEntryPagePipeline({ ...query, projection: { itemName: 1, candidateOrders: 1 } });
  assert.deepEqual(Object.keys(pipeline[1].$replaceWith), Object.keys(query.sort));
  assert.equal('source' in pipeline[1].$replaceWith, false);
  assert.equal('candidateOrders' in pipeline[1].$replaceWith, false);
  const sort = pipeline.findIndex(stage => stage.$sort);
  const limit = pipeline.findIndex(stage => stage.$limit);
  const lookup = pipeline.findIndex(stage => stage.$lookup);
  assert.ok(sort > 1 && lookup > limit && limit > sort);
  assert.equal(pipeline.find(stage => stage.$skip).$skip, 1950);
  assert.equal(pipeline[lookup].$lookup.pipeline[0].$project.candidateOrders, 1, 'selected row ERP options are retained');
});

test('review history status replaces pending-only default instead of creating an impossible intersection', () => {
  for (const state of ['ALREADY_RECORDED', 'POSTED', 'REJECTED', 'SOURCE_OPTIONAL', 'COMPLETED']) {
    const { filter } = dispatchListQuery(new URLSearchParams({ view: 'review', state, client: 'School', from: '2026-04-01', to: '2026-06-08' }));
    const statusClauses = filter.$and.filter(part => part.processingState);
    assert.equal(statusClauses.length, 1, state);
    assert.deepEqual(statusClauses[0], state === 'COMPLETED' ? { processingState: { $in: ['POSTED', 'ALREADY_RECORDED', 'FORCE_CLOSED'] } } : state === 'POSTED' ? { processingState: { $in: ['POSTED', 'FORCE_CLOSED'] } } : { processingState: state });
    assert.ok(filter.$and.some(part => part.partyName), 'other filters remain active');
    assert.deepEqual(filter.$and.find(part => part.voucherDate), { voucherDate: { $gte: '2026-04-01', $lte: '2026-06-08' } });
  }
  const defaultScope = dispatchListQuery(new URLSearchParams('view=review')).filter.$and.find(part => part.processingState).processingState.$in;
  assert.ok(defaultScope.includes('REVIEW_REQUIRED'));
  assert.equal(defaultScope.includes('ALREADY_RECORDED'), false);
  assert.equal(defaultScope.includes('POSTED'), false);
});
