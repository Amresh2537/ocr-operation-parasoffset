import test from 'node:test';
import assert from 'node:assert/strict';
import { summaryMonthRange, previousSummaryMonth, monthlySummaryInput, monthlySummaryFilter, buildMonthlySummary, monthlySummaryCsv, monthlyCustomerText, monthlySummaryLimit } from '../src/lib/dispatch-monthly-summary.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const range = { from: '2026-11-01', to: '2026-11-30' };
const row = extra => ({ _id: 'line', companyKey: 'A', company: 'Example Printer', partyName: 'Customer One', voucherGuid: 'invoice',
  voucherNumber: 'INV/1', voucherTypeName: 'GST SALE', voucherDate: '2026-11-01', itemName: 'Printed book', sourcePresent: true, ...extra });

test('last month uses Indian calendar boundaries, including January rollover and leap years', () => {
  assert.equal(previousSummaryMonth(new Date('2027-01-01T00:00:00Z')), '2026-12');
  assert.equal(previousSummaryMonth(new Date('2026-11-30T19:00:00Z')), '2026-11');
  assert.deepEqual(summaryMonthRange('2024-02'), { from: '2024-02-01', to: '2024-02-29' });
  assert.deepEqual(monthlySummaryInput(new URLSearchParams(), new Date('2026-12-29T00:00:00Z')), range);
  for (const query of ['month=2026-13', 'from=2026-02-30&to=2026-03-01', 'from=2026-11-01', 'from=2026-12-01&to=2026-11-01', 'month=2026-11&month=2026-12', 'customer=Someone']) {
    assert.throws(() => monthlySummaryInput(new URLSearchParams(query)), { status: 400 });
  }
});

test('monthly list includes all references and posting states, collapses item and cost rows into one document', () => {
  const lines = [row({ jobReference: '100', serialReference: '200', processingState: 'POSTED' }),
    row({ _id: 'item2', itemName: 'Printed tray', processingState: 'UNPROCESSED' }),
    row({ _id: 'charge1', itemName: 'Plate rate' }), row({ _id: 'charge2', itemName: 'Binding charges', quantityRole: 'charge_only' }),
    row({ _id: 'duplicate-description' }),
    row({ _id: 'dn', voucherGuid: 'delivery', voucherTypeName: 'Delivery Note', voucherNumber: 'DN/1', voucherDate: '2026-11-30' }),
    row({ _id: 'cancelled', voucherGuid: 'cancelled', processingState: 'SOURCE_CANCELLED' }),
    row({ _id: 'removed', voucherGuid: 'removed', sourcePresent: false }),
    row({ _id: 'outside', voucherGuid: 'outside', voucherDate: '2026-12-01' })];
  const before = structuredClone(lines);
  const report = buildMonthlySummary(lines, range);
  assert.equal(report.customerCount, 1); assert.equal(report.documentCount, 2);
  assert.equal(report.invoiceCount, 1); assert.equal(report.deliveryCount, 1);
  assert.equal(report.clients[0].documents[0].description, 'Printed book; Printed tray');
  assert.equal(report.clients[0].documents[1].date, range.to);
  assert.deepEqual(lines, before);
  assert.deepEqual(monthlySummaryFilter(range).voucherDate, { $gte: range.from, $lte: range.to });
  assert.equal(monthlySummaryFilter(range).$expr, undefined, 'This report must not restrict rows to missing references or main items before grouping documents');
});

test('clients, companies and document types remain distinct and service-only bills are not lost', () => {
  const rows = [row(), row({ _id: 'other-client', partyName: 'Other Client' }), row({ _id: 'other-company', companyKey: 'B' }),
    row({ _id: 'service', voucherGuid: 'service', itemName: 'Binding charges', quantityRole: 'charge_only' }),
    row({ _id: 'same-number-dn', voucherTypeName: 'Delivery Note' })];
  const report = buildMonthlySummary(rows, range);
  assert.equal(report.customerCount, 3); assert.equal(report.documentCount, 5);
  const service = report.clients.flatMap(client => client.documents).find(document => document.description === 'Binding charges');
  assert.equal(service.type, 'Invoice');
  const client = report.clients.find(client => client.companyKey === 'A' && client.customer === 'Customer One');
  const message = monthlyCustomerText(client, report);
  assert.match(message, /Customer One/); assert.match(message, /INV\/1/); assert.match(message, /missing/);
  assert.doesNotMatch(message, /Other Client/);
});

test('CSV exports the complete selected customer summary and neutralizes spreadsheet formulas', () => {
  const report = buildMonthlySummary([row({ partyName: '=Unsafe', description: 'Title, "one"\nSecond line' })], range);
  const csv = monthlySummaryCsv(report.clients);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"\'=Unsafe"'));
  assert.ok(csv.includes('"Title, ""one""\nSecond line"'));
  assert.match(csv, /Document date.*Document number.*Total incl. GST.*Document description.*Document type/);
});

async function route(rows, allowed = true, headers = []) {
  const calls = [];
  const handlers = await applicationModule('src/app/api/dispatch/monthly-summary/route.js', {
    canAccessDispatch: async () => allowed,
    database: async options => { calls.push(options); return { collection: name => { assert.ok(['dispatch_lines', 'dispatch_documents'].includes(name)); return {
      find: (filter, options) => { calls.push({ collection: name, filter, options }); return { limit: limit => { calls.push({ limit }); return { toArray: async () => name === 'dispatch_lines' ? rows : headers }; } }; },
    }; } }; },
  }, new Set(['src/lib/mongodb.js', 'src/lib/mode.js']));
  return { ...handlers, calls };
}

test('monthly route is read-only, scoped to dispatch access and returns complete customer documents', async () => {
  const denied = await route([], false);
  assert.equal((await denied.GET(new Request('http://test/api?month=2026-11'))).status, 403);
  assert.equal(denied.calls.length, 0);
  const invalid = await route([]);
  assert.equal((await invalid.GET(new Request('http://test/api?month=bad'))).status, 400);
  assert.equal(invalid.calls.length, 0);
  const api = await route([row(), row({ itemName: 'Plate rate' })], true,
    [{ companyKey: 'A', voucherGuid: 'invoice', source: { invoice: { partyAmounts: ['-1180.00'] } } }]);
  const response = await api.GET(new Request('http://test/api?month=2026-11'));
  const body = await response.json();
  assert.equal(response.status, 200); assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(body.documentCount, 1); assert.equal(body.clients[0].documents[0].description, 'Printed book');
  assert.equal(body.clients[0].documents[0].totalInclusiveGst, '1180.00');
  assert.equal(body.clients[0].customerEmail, undefined);
  assert.deepEqual(api.calls.find(call => call.collection === 'dispatch_documents').filter,
    { $or: [{ companyKey: 'A', voucherGuid: { $in: ['invoice'] } }] });
  assert.deepEqual(api.calls[0], { ensureIndexes: false, interactive: true });
  assert.equal(api.calls.find(call => call.limit).limit, monthlySummaryLimit + 1);
  const huge = await route(Array.from({ length: monthlySummaryLimit + 1 }, () => row()));
  assert.equal((await huge.GET(new Request('http://test/api?month=2026-11'))).status, 422);
});
