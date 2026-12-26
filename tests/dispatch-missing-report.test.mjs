import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMissingReport, missingReportInput, missingReportFilter, missingReportCsv, missingReportLineState, missingReportLimit } from '../src/lib/dispatch-missing-report.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { lookupDispatchOrderForSerial } from '../src/lib/dispatch-order-lookup.mjs';
import { previousYearJobProof } from '../src/lib/dispatch-fiscal-year.mjs';

const filters = { from: '2025-04-01', to: '2026-03-31', parties: [], type: 'both' };
const line = (change = {}) => ({ _id: 'line-1', companyKey: 'paras', voucherGuid: 'invoice-1', partyName: 'Buyer',
  voucherTypeName: 'Sales', voucherNumber: '123/25-26', voucherDate: '2025-12-01', itemName: 'Book', quantity: 10,
  processingState: 'READY_TO_POST', evaluatedAt: '2025-12-02T10:00:00Z', sourcePresent: true, ...change });

test('report accepts historical periods and multiple clients without the register year cutoff', () => {
  const input = missingReportInput({ ...filters, parties: ['Buyer', 'Other', 'Buyer'] });
  assert.equal(input.details, false);
  assert.deepEqual(missingReportFilter(input), { voucherDate: { $gte: filters.from, $lte: filters.to },
    sourcePresent: { $ne: false }, processingState: { $nin: ['SOURCE_CANCELLED', 'SOURCE_REMOVED', 'SOURCE_OPTIONAL'] }, partyName: { $in: ['Buyer', 'Other'] } });
  for (const change of [{ from: '2025-02-30' }, { to: '2024-01-01' }, { parties: 'Buyer' }, { parties: [''] }, { details: 'true' }, { download: 1 }, { page: 0 }, { type: 'unknown' }]) {
    assert.throws(() => missingReportInput({ ...filters, ...change }), error => error.status === 400);
  }
});

test('groups all item lines before deciding missing versus partial and keeps charge context', () => {
  const report = buildMissingReport([line({ processingState: 'POSTED' }), line({ _id: 'line-2', itemName: 'Tray' }),
    line({ _id: 'charge', quantityRole: 'charge_only', itemName: 'Freight', amount: 75 }),
    line({ _id: 'done', voucherGuid: 'done', processingState: 'ALREADY_RECORDED' }),
    line({ _id: 'charge-only', voucherGuid: 'charge-only', quantityRole: 'charge_only' })], filters);
  assert.equal(report.length, 1);
  assert.equal(report[0].status, 'Partially entered');
  assert.equal(report[0].financialYear, '2025-26');
  assert.equal(report[0].totalItems, 2);
  assert.equal(report[0].pendingItems, 1);
  assert.equal(report[0].enteredItems, 1);
  assert.equal(report[0].reviewLineId, 'line-2');
  assert.equal(report[0].lines.length, 3);
});

test('uncertain writes, stale source, manual closures and possible matches never claim confirmed absence', () => {
  assert.equal(missingReportLineState(line()), 'Not entered');
  for (const change of [{ processingState: 'UNPROCESSED' }, { processingState: 'FORCE_CLOSED' }, { processingState: 'ERROR' },
    { evaluatedAt: null }, { lastTechnicalError: 'ERP offline' }, { erpTransactionId: 12 }, { existingDispatch: { id: 1 } },
    { erpTransactions: [{ id: 12 }] }, { attemptId: 'uncertain' }, { existingDocumentCandidates: [{ id: 12 }] },
    { processingState: 'SOURCE_CHANGED_AFTER_POST' }]) assert.equal(missingReportLineState(line(change)), 'Check required');
  for (const change of [{ processingState: 'POSTING' }, { processingState: 'VERIFICATION_REQUIRED' }, { manualSubmission: { status: 'SUBMITTING' } },
    { processingState: 'POSTED', entryEdit: { status: 'VERIFICATION_REQUIRED' } }]) assert.equal(missingReportLineState(line(change)), 'Verification pending');
});

test('same numbers across companies, years and document types stay separate; document filter is respected', () => {
  const rows = [line(), line({ _id: 'other', companyKey: 'other' }), line({ _id: 'old', voucherGuid: 'old', voucherDate: '2024-12-01' }),
    line({ _id: 'dn', voucherGuid: 'dn', voucherTypeName: 'Delivery Challan' })];
  assert.equal(buildMissingReport(rows, filters).length, 4);
  assert.equal(buildMissingReport(rows, { ...filters, type: 'delivery' }).length, 1);
  assert.equal(buildMissingReport(rows, { ...filters, type: 'invoice' }).length, 3);
});

test('a document with an unchecked pending item never presents another item check as full coverage', () => {
  const result = buildMissingReport([line(), line({ _id: 'unchecked', processingState: 'UNPROCESSED', evaluatedAt: null })], filters);
  assert.equal(result[0].checkedAt, '');
  assert.equal(result[0].status, 'Check required');
  assert.doesNotThrow(() => buildMissingReport([line({ evaluatedAt: 'invalid date' })], filters));
});

test('invalid check dates cannot establish that an item is missing from ERP', () => {
  assert.equal(missingReportLineState(line({ evaluatedAt: 'invalid date' })), 'Check required');
  assert.equal(missingReportLineState(line({ quantityRole: 'physical_item', quantity: 0 })), 'Check required');
});

test('verification pending edits do not show a success reason or an old verification date', () => {
  const result = buildMissingReport([line({ processingState: 'POSTED', verifiedAt: '2025-12-01T00:00:00Z',
    evaluatedAt: '2025-12-02T00:00:00Z', entryEdit: { status: 'VERIFICATION_REQUIRED' } })], filters);
  assert.equal(result[0].status, 'Verification pending');
  assert.doesNotMatch(result[0].reason, /No duplicate will be sent|No action required/);
  assert.equal(result[0].checkedAt, '2025-12-02T00:00:00.000Z');
});

test('document type is filtered in the database before applying the source-line limit', () => {
  const delivery = missingReportFilter({ ...filters, type: 'delivery' });
  assert.ok(delivery.$or?.some(filter => filter.voucherTypeName?.$regex === 'delivery|^dn$'));
  const invoice = missingReportFilter({ ...filters, type: 'invoice' });
  assert.deepEqual(invoice.$nor, [{ $or: delivery.$or }]);
});

test('selected buyer labels retain exact stored spacing for the database equality filter', () => {
  const input = missingReportInput({ ...filters, parties: [' Buyer ', 'Buyer'] });
  assert.deepEqual(missingReportFilter(input).partyName.$in, [' Buyer ', 'Buyer']);
});

test('automatic matches export their actual serialNumber without mixing another job serial', () => {
  const result = buildMissingReport([line({ automaticMatch: { jobCardNo: 100, serialNumber: 200 } })], filters);
  assert.equal(result[0].lines[0].mappedSerial, 200);
  const changed = buildMissingReport([line({ overrides: { values: { jobCardNo: '999' } },
    existingDispatch: { id: 1, jobCardNo: '100', serialNumber: '200' } })], filters);
  assert.equal(changed[0].lines[0].mappedJob, '999');
  assert.equal(changed[0].lines[0].mappedSerial, '');
});

test('previous-year export only labels the year of a confirmation still bound to this source', () => {
  const source = line({ jobReference: '111', serialReference: '222', sourceFingerprint: 'v1' });
  const entry = { id: 7, jobCardId: 10, jobNo: 111, serialNumber: 222, date: '2024-12-01', itemName: 'Book', partyName: 'Buyer', itemCode: 'B1' };
  const proof = previousYearJobProof(source, [entry], 7, { type: 'user', userId: 'reviewer' });
  const row = { ...source, overrides: { previousYearJob: proof } };
  assert.equal(buildMissingReport([row], filters)[0].lines[0].mappedJobYear, '2024-25');
  assert.equal(buildMissingReport([{ ...row, sourceFingerprint: 'v2' }], filters)[0].lines[0].mappedJobYear, '');
});

test('detailed export preserves blanks, separate amounts, audit IDs and confirmed versus suggested jobs', () => {
  const source = line({ sourceFingerprint: 'v1', amount: 100, serialReference: '', suggestedMatch: { jobCardNo: 999 },
    overrides: { values: { jobCardNo: '111', serialReference: '222' } } });
  const proof = previousYearJobProof({ ...source, jobReference: '111', serialReference: '222' },
    [{ id: 7, jobCardId: 10, jobNo: 111, serialNumber: 222, date: '2024-12-01', itemName: 'Book', partyName: 'Buyer' }],
    7, { type: 'user', userId: 'reviewer' });
  const report = buildMissingReport([{ ...source, overrides: { ...source.overrides, previousYearJob: proof } },
  line({ _id: 'dn', voucherGuid: 'dn', voucherTypeName: 'Delivery Note', amount: 0 })], filters);
  const summary = missingReportCsv(report);
  assert.ok(!summary.includes('Description'));
  const detailed = missingReportCsv(report, true);
  assert.ok(detailed.startsWith('\uFEFF'));
  assert.match(detailed, /"Invoice amount","Delivery note amount"/);
  assert.match(detailed, /"100",""/);
  assert.match(detailed, /"","0"/);
  assert.match(detailed, /"111","222","2024-25","999"/);
  assert.match(detailed, /"line-1","","v1"/);
  assert.equal(report[0].lines[0].sourceJob, '');
});

test('CSV quotes commas, multiline descriptions, double quotes and spreadsheet formulas', () => {
  const report = buildMissingReport([line({ partyName: '=HYPERLINK("bad")', description: 'a,b\n"quoted"', itemName: '\t=1+1' })], filters);
  const csv = missingReportCsv(report, true);
  assert.ok(csv.includes('"\'=HYPERLINK(""bad"")"'));
  assert.ok(csv.includes('"\'\t=1+1"'));
  assert.ok(csv.includes('"a,b\n""quoted"""'));
});

async function routeWith(rows, { allowed = true, erpFailure = false } = {}) {
  const reads = [];
  const route = await applicationModule('src/app/api/dispatch/missing-report/route.js', {
    canAccessDispatch: async () => allowed,
    scheduleMongoRead: async work => work(),
    getClientAliases: async name => ({ canonicalClientName: name, aliasNames: [] }),
    listDispatchTransactions: async () => { if (erpFailure) throw Object.assign(Error('ERP ledger incomplete'), { code: 'ERP_LIST_INCOMPLETE' }); return []; },
    database: async () => ({ collection: name => {
      assert.equal(name, 'dispatch_lines');
      return { find: (filter, options) => { reads.push({ filter, options }); return { limit: limit => { reads.at(-1).limit = limit; return { toArray: async () => rows }; } }; } };
    } }),
  }, new Set(['src/lib/mode.js', 'src/lib/mongodb.js', 'src/lib/mongo-work.mjs', 'src/lib/dispatch-erp-client.js']));
  return { ...route, reads };
}
const request = body => new Request('http://local/api/dispatch/missing-report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('read-only route paginates preview and downloads every document, not just the requested page', async () => {
  const route = await routeWith(Array.from({ length: 63 }, (_, index) => line({ _id: `line-${index}`, voucherGuid: `doc-${index}`, voucherNumber: String(index) })));
  const response = await route.POST(request({ ...filters, page: 2 }));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.total, 63);
  assert.equal(result.comparison, 'fresh_erp');
  assert.equal(result.rows.length, 13);
  assert.equal(result.counts['Not entered'], 63);
  assert.equal(result.rows[0].lines, undefined);
  const download = await route.POST(request({ ...filters, page: 2, download: true }));
  assert.match(download.headers.get('Content-Disposition'), /2025-04-01-to-2026-03-31.csv/);
  assert.equal(download.headers.get('Cache-Control'), 'no-store');
  assert.equal((await download.text()).split('\r\n').length, 65);
  assert.equal(route.reads[0].filter.voucherDate.$gte, '2025-04-01');
  assert.equal(route.reads[0].limit, missingReportLimit + 1);
});

test('unauthorized and invalid report requests never read the database; oversized reports fail completely', async () => {
  const denied = await routeWith([], { allowed: false });
  assert.equal((await denied.POST(request(filters))).status, 403);
  assert.equal(denied.reads.length, 0);
  const invalid = await routeWith([]);
  assert.equal((await invalid.POST(request({ ...filters, from: 'bad' }))).status, 400);
  assert.equal(invalid.reads.length, 0);
  const large = await routeWith(new Array(missingReportLimit + 1));
  assert.equal((await large.POST(request({ ...filters, download: true }))).status, 422);
});

test('an incomplete live ERP comparison returns an error instead of a partial CSV download', async () => {
  const route = await routeWith([line()], { erpFailure: true });
  const response = await route.POST(request({ ...filters, download: true, details: true }));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('Content-Disposition'), null);
  assert.match((await response.json()).error, /No partial missing-entry download/);
});

test('last-year invoice looks up last-year JC while reused current-year JC stays excluded', async () => {
  const old = { id: 1, jobNo: 123, serialNumber: 456, date: '2025-12-01', jobCardId: 10, partyName: 'Buyer', itemName: 'Book' };
  const current = { ...old, id: 2, date: '2026-12-01', jobCardId: 20 };
  const result = await lookupDispatchOrderForSerial({ jobNo: '123', serialNumber: '456', date: '2025-12-15', partyName: 'Buyer', itemName: 'Book' },
    { findFmsEntries: async () => [old, current], listDispatchOrders: async () => [] });
  assert.equal(result.confirmed, true);
  assert.equal(result.fmsItem.id, 1);
  assert.equal(result.previousYearCandidate, null);
});

test('historical buyer selector includes old-only buyers while the existing default retains its cutoff', async () => {
  const reads = [];
  const route = await applicationModule('src/app/api/dispatch/parties/route.js', {
    canAccessDispatch: async () => true, scheduleMongoRead: async work => work(),
    database: async () => ({ collection: () => ({ distinct: async (field, filter) => { reads.push(filter); return ['Old buyer']; } }) }),
  }, new Set(['src/lib/mode.js', 'src/lib/mongodb.js', 'src/lib/mongo-work.mjs']));
  const historical = await route.GET(new Request('http://local/api/dispatch/parties?history=1'));
  assert.deepEqual((await historical.json()).parties, ['Old buyer']);
  assert.equal(reads[0].voucherDate, undefined);
  await route.GET(new Request('http://local/api/dispatch/parties'));
  assert.deepEqual(reads[1].voucherDate, { $gte: '2026-04-01' });
});
