import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyFreshMissingRows, freshMissingReportChecks } from '../src/lib/dispatch-missing-report-live.mjs';
import { buildMissingReport, missingReportCsv } from '../src/lib/dispatch-missing-report.mjs';
import { staticDispatchPartyKey } from '../src/lib/dispatch-party-name.mjs';

const checkedAt = '2026-12-26T09:00:00.000Z';
const source = (changes = {}) => ({ _id: 'line-1', companyKey: 'paras', voucherGuid: 'invoice-1', partyName: 'Example Publisher',
  voucherTypeName: 'Sales', voucherNumber: '123/2026-27', voucherDate: '2026-12-01', itemName: 'History Reader 5', itemCode: 'HR5',
  quantity: 10, unit: 'Nos', amount: 100, processingState: 'UNPROCESSED', sourcePresent: true, jobReference: '', serialReference: '', ...changes });
const tx = (changes = {}) => ({ id: 1, invoiceNo: '123/2026-27', dnNo: 'DN/2025-26', challanNo: '456', dispatchDate: '2025-12-01',
  dispatchType: 'Invoice', partyName: 'Example Publisher', itemName: 'History Reader 5', itemCode: 'HR5', dispatchQty: '10', effectiveQty: '10',
  unit: 'Nos', jobValue: '100', jobCardNo: 123, jobCardId: 20, serialNumber: 456, ...changes });
const options = { type: 'both' };
function classify(rows, transactions, names = ['Example Publisher']) {
  const ledger = { transactions, partyKeys: new Set(names.map(staticDispatchPartyKey)) };
  return classifyFreshMissingRows(rows, new Map(rows.map(row => [row.partyName, ledger])), checkedAt);
}

test('an invoice without JC/S.No is found on its older delivery and old JC through the exact invoice reference', () => {
  const rows = [source()], checks = classify(rows, [tx()]);
  assert.equal(checks.get('line-1').state, 'Entered');
  assert.equal(checks.get('line-1').mappedJob, 123);
  assert.equal(checks.get('line-1').mappedSerial, 456);
  assert.deepEqual(buildMissingReport(rows, options, checks), []);
});

test('a last-year invoice can match last-year data, independently of current-year JC reuse', () => {
  const rows = [source({ voucherNumber: '123/2025-26', voucherDate: '2025-12-01' })];
  const checks = classify(rows, [tx({ invoiceNo: '123/2025-26' }), tx({ id: 2, invoiceNo: '123/2026-27', jobCardNo: 123, jobCardId: 30 })]);
  assert.equal(checks.get('line-1').state, 'Entered');
  assert.equal(checks.get('line-1').matchedIds, '1');
});

test('plain source invoice numbers and equivalent short/long FY formats match the exact ERP invoice year', () => {
  assert.equal(classify([source({ voucherNumber: '123' })], [tx()]).get('line-1').state, 'Entered');
  assert.equal(classify([source({ voucherNumber: '123/26-27' })], [tx()]).get('line-1').state, 'Entered');
  assert.equal(classify([source()], [tx({ invoiceNo: '123/26-27' })]).get('line-1').state, 'Entered');
  assert.equal(classify([source({ voucherNumber: '123', voucherDate: '2025-12-01' })], [tx({ invoiceNo: '123/2025-26' })]).get('line-1').state, 'Entered');
});

test('missing JC and S.No never exclude an absent source invoice from the pending report', () => {
  const rows = [source({ processingState: 'ERROR', lastTechnicalError: 'Old connection failure' })];
  const checks = classify(rows, []), report = buildMissingReport(rows, options, checks);
  assert.equal(report.length, 1);
  assert.equal(report[0].status, 'Not entered');
  assert.equal(report[0].checkedAt, checkedAt);
  assert.equal(report[0].missingReferences, true);
  assert.equal(report[0].lines[0].sourceJob, '');
  assert.equal(report[0].lines[0].sourceSerial, '');
});

test('a linked old DN supplies unconfirmed JC/S.No for bulk review while the invoice remains pending', () => {
  const rows = [source({ linkedDnNos: 'DN/2025-26' })];
  const checks = classify(rows, [tx({ invoiceNo: '', dispatchType: 'Delivery Note', jobValue: '0' })]);
  const report = buildMissingReport(rows, options, checks);
  assert.equal(report[0].status, 'Not entered');
  assert.match(report[0].reason, /physical delivery is already recorded/);
  assert.equal(report[0].lines[0].suggestedJob, '123');
  assert.equal(report[0].lines[0].suggestedSerial, '456');
  assert.equal(report[0].lines[0].mappedJob, '');
  const csv = missingReportCsv(report, true);
  assert.match(csv, /Suggested S.No \(unconfirmed\)/);
  assert.match(csv, /"123"/);
  assert.match(csv, /"456"/);
});

test('an exact ISBN printed in the description identifies the product without a printed JC', () => {
  const rows = [source({ itemName: 'PRINTED BOOKS', itemCode: '', description: 'History Reader 5\nISBN: 9781234567890' })];
  assert.equal(classify(rows, [tx({ itemCode: '9781234567890' })]).get('line-1').state, 'Entered');
  assert.equal(classify(rows, [tx({ itemName: 'PRINTED BOOKS', itemCode: '9789999999999' })]).get('line-1').state, 'Check required');
});

test('linked old DNs may supply an aggregate quantity but conflicting invoice ownership cannot be treated as ready bulk work', () => {
  const rows = [source({ linkedDnNos: 'DN1/2025-26,DN2/2025-26' })];
  const deliveries = [tx({ id: 1, dnNo: 'DN1/2025-26', invoiceNo: '', dispatchType: 'Delivery Note', dispatchQty: '4', effectiveQty: '4' }),
    tx({ id: 2, dnNo: 'DN2/2025-26', invoiceNo: '', dispatchType: 'Delivery Note', dispatchQty: '6', effectiveQty: '6' })];
  const matched = classify(rows, deliveries).get('line-1');
  assert.equal(matched.state, 'Not entered');
  assert.equal(matched.suggestedJob, '123');
  assert.equal(classify(rows, deliveries.slice(0, 1)).get('line-1').state, 'Check required');
  const owned = classify(rows, [{ ...deliveries[0], invoiceNo: 'OTHER/2026-27' }, deliveries[1]]).get('line-1');
  assert.equal(owned.state, 'Check required');
  assert.equal(owned.suggestedJob, '');
});

test('an existing invoice with conflicting source DN links cannot hide a correction from the report', () => {
  const rows = [source({ linkedDnNos: 'OTHER-DN/2025-26' })];
  assert.equal(classify(rows, [tx()]).get('line-1').state, 'Check required');
});

test('numeric year ambiguity, wrong quantity, unit, value, client and explicit JC conflicts remain in review', () => {
  for (const changes of [{ dispatchQty: '11' }, { unit: 'Boxes' }, { jobValue: '101' }, { partyName: 'Other Publisher' }])
    assert.equal(classify([source()], [tx(changes)]).get('line-1').state, 'Check required');
  assert.equal(classify([source({ jobReference: '999' })], [tx()]).get('line-1').state, 'Check required');
  assert.equal(classify([source({ voucherNumber: '123' })], [tx({ invoiceNo: '123' })]).get('line-1').state, 'Check required');
  assert.equal(classify([source({ voucherNumber: '123' })], [tx({ invoiceNo: '123' }), tx({ id: 2, invoiceNo: '123', dispatchDate: '2026-11-01' })]).get('line-1').state, 'Check required');
  assert.equal(classify([source()], [tx({ invoiceNo: '123/2025-26' })]).get('line-1').state, 'Check required');
});

test('partial invoices include entered items as context in the detailed download', () => {
  const rows = [source(), source({ _id: 'line-2', itemName: 'Science Reader 5', itemCode: 'SR5' })];
  const report = buildMissingReport(rows, options, classify(rows, [tx()]));
  assert.equal(report[0].status, 'Partially entered');
  assert.equal(report[0].enteredItems, 1);
  assert.equal(report[0].pendingItems, 1);
  assert.equal(report[0].lines.length, 2);
  assert.match(missingReportCsv(report, true), /Science Reader 5/);
});

test('a source invoice and DN may share a physical ERP row; duplicate source items cannot claim it twice', () => {
  const rows = [source(), source({ _id: 'dn', voucherGuid: 'dn', voucherTypeName: 'Delivery Note', voucherNumber: 'DN/2025-26', voucherDate: '2025-12-01', amount: 0 })];
  assert.deepEqual([...classify(rows, [tx()]).values()].map(check => check.state), ['Entered', 'Entered']);
  const duplicate = [source(), source({ _id: 'duplicate' })];
  assert.deepEqual([...classify(duplicate, [tx()]).values()].map(check => check.state), ['Check required', 'Check required']);
});

test('uncertain writes and previously recorded but now absent rows cannot be treated as safe new entries', () => {
  for (const changes of [{ processingState: 'POSTING' }, { entryEdit: { status: 'VERIFICATION_REQUIRED' } }, { manualSubmission: { status: 'PENDING' } }])
    assert.equal(classify([source(changes)], [tx()]).get('line-1').state, 'Verification pending');
  assert.equal(classify([source({ processingState: 'POSTED', erpTransactionId: 1 })], []).get('line-1').state, 'Check required');
  assert.equal(classify([source({ processingState: 'FORCE_CLOSED' })], []).get('line-1').state, 'Check required');
});

test('multiple source companies cannot claim an ERP row whose company ownership is absent', () => {
  const rows = [source(), source({ _id: 'other', companyKey: 'other', voucherGuid: 'other' })];
  assert.deepEqual([...classify(rows, [tx()]).values()].map(check => check.state), ['Check required', 'Check required']);
});

test('fresh comparison loads verified client aliases and complete history without a date/FY restriction', async () => {
  const controller = new AbortController(), calls = [];
  const checks = await freshMissingReportChecks([source()], {
    signal: controller.signal,
    getAliases: async (name, opts) => { assert.equal(opts.signal, controller.signal); return { canonicalClientName: name, aliasNames: ['Publisher ERP Name'] }; },
    listTransactions: async (filter, opts) => { calls.push(filter); assert.equal(opts.signal, controller.signal); return filter.partyName === 'Publisher ERP Name' ? [tx({ partyName: 'Publisher ERP Name' })] : []; },
  });
  assert.equal(checks.get('line-1').state, 'Entered');
  assert.deepEqual(calls, [{ partyName: 'Example Publisher' }, { partyName: 'Publisher ERP Name' }]);
});

test('failed alias lookup, incomplete ERP reads and changing identities fail the entire comparison', async () => {
  const aliases = async name => ({ canonicalClientName: name, aliasNames: ['Alias'] });
  await assert.rejects(freshMissingReportChecks([source()], { getAliases: async () => { throw Object.assign(Error('Unavailable'), { code: 'DISPATCH_TIMEOUT' }); }, listTransactions: async () => [] }), /No partial/);
  await assert.rejects(freshMissingReportChecks([source()], { getAliases: aliases, listTransactions: async () => { throw Object.assign(Error('Incomplete'), { code: 'ERP_LIST_INCOMPLETE' }); } }), /No partial/);
  await assert.rejects(freshMissingReportChecks([source()], { getAliases: aliases, listTransactions: async ({ partyName }) => [tx({ dispatchQty: partyName === 'Alias' ? '11' : '10' })] }), /No partial/);
  await assert.rejects(freshMissingReportChecks([source()], { getAliases: aliases, listTransactions: async () => [tx({ id: null })] }), /No partial/);
});

test('each report request checks again and a cancelled request cannot complete', async () => {
  let reads = 0;
  const io = { getAliases: async name => ({ canonicalClientName: name, aliasNames: [] }), listTransactions: async () => { reads++; return []; } };
  await freshMissingReportChecks([source()], io);
  await freshMissingReportChecks([source()], io);
  assert.equal(reads, 2);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(freshMissingReportChecks([source()], { ...io, signal: controller.signal }));
  assert.equal(reads, 2);
});

test('all-client reports limit concurrent ERP client lookups to four', async () => {
  const rows = Array.from({ length: 9 }, (_, index) => source({ _id: `line-${index}`, partyName: `Publisher ${index}` }));
  let active = 0, maximum = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const checking = freshMissingReportChecks(rows, {
    getAliases: async name => { active++; maximum = Math.max(maximum, active); await gate; active--; return { canonicalClientName: name, aliasNames: [] }; },
    listTransactions: async () => [],
  });
  try { assert.equal(maximum, 4); } finally { release(); }
  assert.equal((await checking).size, 9);
  assert.equal(maximum, 4);
});
