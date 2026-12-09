import test from 'node:test';
import assert from 'node:assert/strict';
import { SHEET_TABLES, tableRecords, readSheetState, changedSheetKeys, sheetBundle, planSheetVoucher, sourceId } from '../src/lib/tally-sheet-sync.mjs';
import { readTallySheet } from '../src/lib/tally-sheet-reader.mjs';

const key = JSON.stringify(['company-1','voucher-1']);
const hash = 'a'.repeat(64);
const state = { Key: key, SHA256: hash, ALTERID: '10', RawXML: 'local: data/xml/test.xml', CompletedAt: '2026-11-21T00:00:00.000Z' };
function fixture() {
  const voucher = Object.fromEntries(SHEET_TABLES.Vouchers.map(field => [field, '']));
  Object.assign(voucher, { Key: key, Company: 'PARAS', CompanyGUID: 'company-1', VoucherGUID: 'voucher-1', ALTERID: '10', MasterID: '1', Type: 'GST SALE', Number: '1/26', Date: '20261023', Party: 'Party', Buyer: 'Buyer', SHA256: hash, ItemAmountSum: '100', Cancelled: 'No', Optional: 'No' });
  const item = Object.fromEntries(SHEET_TABLES.Items.map(field => [field, '']));
  Object.assign(item, { Key: key, VoucherNumber: '1/26', Line: '1', Item: 'BOX', Description: 'Printed box\nJOB: 123 S.No 456', ActualQty: '10 Nos', BilledQty: '10 Nos', Amount: '100', Rate: '10/Nos', Discount: '0', JOBReferences: '123', SerialReferences: '456' });
  const tables = { Vouchers: [voucher], Items: [item], Ledgers: [], Batches: [], Orders: [] };
  return { tables, bundle: sheetBundle(key, tables, state) };
}
function stored(bundle) {
  return { documents: [{ _id: 'doc', companyKey: 'paras', voucherGuid: 'excel:old-id', voucherNumber: '1/26', voucherTypeName: 'GST SALE', voucherDate: '2026-10-23' }],
    rows: [{ _id: 'row', companyKey: 'paras', voucherGuid: 'excel:old-id', lineIdentity: 'excel-item-1', sourceLineIndex: 0, sourcePresent: true, processingState: 'REVIEW_REQUIRED', ...bundle.lines[0].fields }] };
}
test('headers, completion identities, duplicate keys and ALTERID rollback fail explicitly', () => {
  assert.throws(() => tableRecords('Items', ['Wrong'], []), /headers/);
  assert.throws(() => readSheetState([state, state]), /Duplicate/);
  assert.throws(() => readSheetState([{ ...state, CompletedAt: '' }]), /completion/);
  assert.throws(() => changedSheetKeys(readSheetState([state]), new Map([[key, { sha256: hash, alterId: 11 }]])), /backwards/);
});
test('unchanged sources skip details; hash changes at the same version still refresh', () => {
  const states = readSheetState([state]);
  assert.deepEqual(changedSheetKeys(states, new Map([[key, { sha256: hash, alterId: 10 }]])), []);
  assert.deepEqual(changedSheetKeys(states, new Map([[key, { sha256: 'b'.repeat(64), alterId: 10 }]])), [key]);
  assert.notEqual(sourceId('sheet1', key), sourceId('sheet2', key));
});
test('source mapper preserves leading zero IDs, allocations, separate buyers and multiple references', () => {
  const { tables } = fixture();
  tables.Items[0].JOBReferences = '00123\n00124';
  tables.Items[0].Description = 'Printed box';
  tables.Items[0].SerialReferences = '000456';
  tables.Batches = [{ Key: key, VoucherNumber: '1/26', ItemLine: '1', Allocation: '1', OrderNo: '00042', Batch: '001', TrackingNumber: 'Not Applicable' }];
  const bundle = sheetBundle(key, tables, state);
  assert.equal(bundle.voucher.Buyer, 'Buyer'); assert.equal(bundle.voucher.Party, 'Party');
  assert.equal(bundle.lines[0].fields.jobReference, '');
  assert.equal(bundle.lines[0].fields.serialReference, '000456');
  assert.equal(bundle.lines[0].references.allocationRequired, true);
  assert.equal(bundle.lines[0].allocations.Batches[0].OrderNo, '00042');
  assert.equal(bundle.lines[0].fields.challanNo, '');
});

test('historical dispatch document numbers map to challan on both delivery notes and invoices', () => {
  for (const type of ['GST SALE', 'Delivery Challan']) {
    const { tables } = fixture();
    tables.Vouchers[0].Type = type;
    tables.Vouchers[0].DispatchDocNo = '1971';
    const bundle = sheetBundle(key, tables, state);
    assert.equal(bundle.lines[0].fields.challanNo, '1971');
    assert.equal(bundle.lines[0].fields.dispatchDocumentNumber, '1971');
  }
});
test('changed header versions, item gaps, orphan allocations and nonreconciling amounts cannot import', () => {
  for (const [change, pattern] of [
    [t => { t.Vouchers[0].ALTERID = '11'; }, /version/],
    [t => { t.Items[0].Line = '2'; }, /item line/],
    [t => { t.Batches = [{ Key: key, VoucherNumber: '1/26', ItemLine: '2', Allocation: '1' }]; }, /allocation/],
    [t => { t.Vouchers[0].ItemAmountSum = '999'; }, /reconcile/],
  ]) { const { tables } = fixture(); change(tables); assert.throws(() => sheetBundle(key, tables, state), pattern); }
});

test('a reviewed retained challan does not become a new conflict when Sheet exports a blank', () => {
  const { bundle } = fixture(), state = stored(bundle), row = state.rows[0];
  row.processingState = 'POSTED'; row.erpTransactionId = 44;
  row.challanNo = '2131, 2132'; row.invoiceContext = { dispatchDocumentNumber: row.challanNo };
  row.overrides = { values: { challanNo: row.challanNo }, note: 'Verified original invoice', by: { userId: 'reviewer' } };
  assert.equal(planSheetVoucher(bundle, state.documents, state.rows).lines[0].conflicts.length, 0);
  bundle.lines[0].fields.challanNo = '2133';
  assert.ok(planSheetVoucher(bundle, state.documents, state.rows).lines[0].conflicts.some(item => item.field === 'challanNo'));
});

test('repeated stock lines retain a reviewed JOB correction when fresh printed references agree', () => {
  const { bundle } = fixture(), state = stored(bundle), row = state.rows[0];
  row.processingState = 'POSTED'; row.erpTransactionId = 44; row.jobReference = '999';
  row.overrides = { values: { jobCardNo: '123' }, note: 'Corrected from verified FMS', by: { userId: 'reviewer' } };
  const nextLine = structuredClone(bundle.lines[0]);
  nextLine.index = 1; nextLine.fields.serialReference = '457'; nextLine.fields.description = 'Printed box\nJOB: 123 S.No 457';
  bundle.lines.push(nextLine);
  state.rows.push({ ...structuredClone(state.rows[0]), _id: 'second', sourceLineIndex: 1,
    ...nextLine.fields, overrides: undefined });
  const plan = planSheetVoucher(bundle, state.documents, state.rows);
  assert.equal(plan.status, 'MATCHED');
  assert.deepEqual(plan.lines[0].conflicts, []);
  assert.equal(row.jobReference, '999', 'original stored reference is retained in history');
  bundle.lines[0].fields.jobReference = '124';
  assert.equal(planSheetVoucher(bundle, state.documents, state.rows).status, 'ITEM_REVIEW');
});

function versionedFixture() {
  const { tables } = fixture();
  const current = { ...state, RawXML: `local: data/xml/${hash}.xml` };
  const oldHash = 'b'.repeat(64), oldXML = `local: data/xml/${oldHash}.xml`;
  tables.Vouchers[0].RawXML = current.RawXML;
  tables.Items[0].RawXML = current.RawXML;
  return { tables, current, oldHash, oldXML };
}

test('completed content-addressed source selects current quantities and excludes stale rows across all tables', () => {
  const { tables, current, oldHash, oldXML } = versionedFixture();
  tables.Vouchers.push({ ...tables.Vouchers[0], ALTERID: '9', SHA256: oldHash, RawXML: oldXML });
  tables.Items.push({ ...tables.Items[0], ActualQty: '20 Nos', RawXML: oldXML });
  for (const name of ['Ledgers', 'Batches', 'Orders']) tables[name].push({ Key: key, RawXML: oldXML });
  const bundle = sheetBundle(key, tables, current);
  assert.equal(bundle.lines[0].fields.quantity, 10);
  assert.equal(bundle.excludedSourceRows, 5);
  assert.equal(bundle.tables.Items.length, 1);
  assert.equal(tables.Items.length, 2); // Source audit history remains intact.
});

test('orphan rows from an older XML do not duplicate the current item', () => {
  const { tables, current, oldXML } = versionedFixture();
  tables.Items.push({ ...tables.Items[0], RawXML: oldXML });
  assert.equal(sheetBundle(key, tables, current).lines.length, 1);
});

test('cancelled completion never inherits physical quantities from an older active export', () => {
  const { tables, current, oldHash, oldXML } = versionedFixture();
  tables.Vouchers.push({ ...tables.Vouchers[0], ALTERID: '9', SHA256: oldHash, RawXML: oldXML });
  tables.Items.push({ ...tables.Items[0], RawXML: oldXML });
  Object.assign(tables.Vouchers[0], { Cancelled: 'Yes', ItemAmountSum: '0' });
  Object.assign(tables.Items[0], { Item: '', Description: '', ActualQty: '', BilledQty: '', Amount: '' });
  const bundle = sheetBundle(key, tables, current);
  assert.equal(bundle.isCancelled, true);
  assert.equal(bundle.lines[0].fields.quantity, null);
  assert.equal(bundle.lines[0].quantityRole, 'accounting_only');
});

test('version selection still rejects duplicate current rows, missing current items and unverified source links', () => {
  for (const [change, pattern] of [
    [t => t.Vouchers.push({ ...t.Vouchers[0] }), /exactly one header/],
    [t => t.Items.push({ ...t.Items[0] }), /item line/],
    [t => { t.Items[0].RawXML = `local: data/xml/${'b'.repeat(64)}.xml`; }, /reconcile/],
    [t => { t.Items[0].RawXML = ''; }, /Unverifiable/],
    [t => { t.Vouchers[0].ALTERID = '11'; }, /version mismatch/],
    [t => { t.Vouchers[0].SHA256 = 'b'.repeat(64); }, /version mismatch/],
  ]) {
    const { tables, current } = versionedFixture(); change(tables);
    assert.throws(() => sheetBundle(key, tables, current), pattern);
  }
});
test('legacy voucher and item IDs are retained and ambiguous duplicate vouchers are held', () => {
  const { bundle } = fixture(), { documents, rows } = stored(bundle);
  const plan = planSheetVoucher(bundle, documents, rows);
  assert.equal(plan.status, 'MATCHED'); assert.equal(plan.document.voucherGuid, 'excel:old-id');
  assert.equal(plan.lines[0].row.lineIdentity, 'excel-item-1');
  assert.equal(planSheetVoucher(bundle, [...documents, { ...documents[0], _id: 'duplicate', voucherGuid: 'voucher-1' }], rows).status, 'IDENTITY_REVIEW');
});
test('date changes, item removal/reordering and active locks do not guess identities', () => {
  const { bundle } = fixture(), { documents, rows } = stored(bundle);
  assert.equal(planSheetVoucher(bundle, [{ ...documents[0], voucherDate: '2026-10-24' }], rows).status, 'IDENTITY_REVIEW');
  assert.equal(planSheetVoucher(bundle, documents, []).status, 'ITEM_REVIEW');
  assert.equal(planSheetVoucher(bundle, documents, [{ ...rows[0], itemName: 'OTHER' }]).status, 'ITEM_REVIEW');
  assert.equal(planSheetVoucher(bundle, [{ ...documents[0], writeLock: { expiresAt: new Date(Date.now() + 10000) } }], rows).status, 'BUSY');
});
test('initial conflicting facts are retained, numeric zero can fill a blank, and posted values remain protected', () => {
  const { bundle } = fixture(), { documents, rows } = stored(bundle);
  rows[0].quantity = 9; rows[0].rate = null;
  bundle.lines[0].fields.rate = 0;
  let plan = planSheetVoucher(bundle, documents, rows);
  assert.equal(plan.lines[0].set.quantity, undefined); assert.equal(plan.lines[0].set.rate, 0);
  assert.equal(plan.lines[0].conflicts[0].field, 'quantity');
  rows[0].processingState = 'POSTED'; rows[0].erpTransactionId = 'ERP-123';
  plan = planSheetVoucher(bundle, documents, rows);
  assert.deepEqual(plan.lines[0].set, {}); assert.equal(plan.lines[0].protected, true);
});
test('subsequent source edits can replace their own unposted values while preserving manual differences', () => {
  const { bundle } = fixture(), { documents, rows } = stored(bundle);
  documents[0].tallySheet = { sha256: 'old', alterId: 9 };
  rows[0].tallySheetSourceFields = { ...rows[0] };
  bundle.lines[0].fields.quantity = 12;
  let plan = planSheetVoucher(bundle, documents, rows);
  assert.equal(plan.lines[0].set.quantity, 12);
  rows[0].quantity = 11;
  plan = planSheetVoucher(bundle, documents, rows);
  assert.equal(plan.lines[0].set.quantity, undefined); assert.equal(plan.lines[0].conflicts[0].field, 'quantity');
});

test('a second real source GUID cannot silently reuse an already mapped legacy voucher', () => {
  const { bundle } = fixture(), { documents, rows } = stored(bundle);
  documents[0].tallySheetVoucherGuid = 'different-real-guid';
  assert.equal(planSheetVoucher(bundle, documents, rows).status, 'IDENTITY_REVIEW');
});

test('repeated stock names cannot be remapped by row position after an ambiguous edit', () => {
  const { bundle } = fixture(), { documents, rows } = stored(bundle);
  bundle.lines.push({ ...structuredClone(bundle.lines[0]), index: 1 });
  rows.push({ ...rows[0], _id: 'row2', sourceLineIndex: 1, lineIdentity: 'legacy2' });
  bundle.lines[0].fields.description = 'Different product title';
  assert.equal(planSheetVoucher(bundle, documents, rows).status, 'ITEM_REVIEW');
});

function sheetsDouble({ moved = false, changed = false, duplicate = false, removedTab = false, replacedTab = false } = {}) {
  const { tables } = fixture(); tables._SyncState = [state];
  if (duplicate) {
    const otherKey = JSON.stringify(['company-1', 'voucher-2']);
    tables.Vouchers.push({ ...tables.Vouchers[0] }, { ...tables.Vouchers[0], Key: otherKey, VoucherGUID: 'voucher-2', Number: '2/26' });
    tables.Items.push({ ...tables.Items[0], Key: otherKey, VoucherNumber: '2/26' });
    tables._SyncState.push({ ...state, Key: otherKey });
  }
  const requests = [], reads = new Map();
  const names = Object.keys(SHEET_TABLES);
  const cells = Object.fromEntries(names.map(name => [name, [SHEET_TABLES[name], ...tables[name].map(record => SHEET_TABLES[name].map(field => record[field] || ''))]]));
  const number = value => [...value].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  let metadataReads = 0;
  return { requests, spreadsheets: {
    get: async () => {
      metadataReads++;
      return { data: { sheets: names.filter(title => !(removedTab && metadataReads > 1 && title === 'Items'))
        .map((title, sheetId) => ({ properties: { title, sheetId: replacedTab && metadataReads > 1 && title === 'Items' ? 999 : sheetId,
          gridProperties: { rowCount: Math.max(2, cells[title].length) } } })) } };
    },
    values: { batchGet: async ({ ranges }) => ({ data: { valueRanges: ranges.map(range => {
      requests.push(range); reads.set(range, (reads.get(range) || 0) + 1);
      const [, name, fromCol, from, toCol, to] = /^'([^']+)'!([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(range);
      let rows = cells[name].slice(Number(from) - 1, Number(to)).map(row => row.slice(number(fromCol) - 1, number(toCol)));
      if (moved && name === 'Items' && fromCol === toCol && Number(from) === 2 && reads.get(range) > 1) rows = [['different-key']];
      if (changed && name === '_SyncState' && reads.get(range) > 1) rows = [rows[0], [key, 'b'.repeat(64), '11', '', state.CompletedAt]];
      return { range, values: rows };
    }) } }) },
  } };
}
test('live reader fetches detail only for changed keys and checks row positions and completion twice', async () => {
  const sheets = sheetsDouble();
  const read = await readTallySheet(sheets, 'sheet', new Map(), { limit: 1 });
  assert.equal(read.bundles.length, 1); assert.equal(read.detailRows, 2);
  assert.equal(sheets.requests.filter(range => range.startsWith("'_SyncState'")).length, 2);
  const unchanged = sheetsDouble();
  assert.equal((await readTallySheet(unchanged, 'sheet', new Map([[key, { sha256: hash, alterId: 10 }]]))).bundles.length, 0);
  assert.equal(unchanged.requests.length, 1);
});
test('live reader refuses shifted rows and in-progress voucher updates without acknowledging them', async () => {
  await assert.rejects(readTallySheet(sheetsDouble({ moved: true }), 'sheet'), /moved/);
  await assert.rejects(readTallySheet(sheetsDouble({ changed: true }), 'sheet'), /changed|incomplete/);
  await assert.rejects(readTallySheet(sheetsDouble({ removedTab: true }), 'sheet'), /removed/);
  await assert.rejects(readTallySheet(sheetsDouble({ replacedTab: true }), 'sheet'), /replaced/);
});

test('batch cursor lets valid vouchers progress past invalid keys and wraps for repairs', async () => {
  const options = { limit: 1, isolateInvalid: true };
  const first = await readTallySheet(sheetsDouble({ duplicate: true }), 'sheet', new Map(), options);
  assert.equal(first.bundleErrors.length, 1);
  assert.equal(first.cursorKey, key);
  const second = await readTallySheet(sheetsDouble({ duplicate: true }), 'sheet', new Map(), { ...options, afterKey: first.cursorKey });
  assert.equal(second.bundles[0].voucher.Number, '2/26');
  const third = await readTallySheet(sheetsDouble({ duplicate: true }), 'sheet', new Map(), { ...options, afterKey: second.cursorKey });
  assert.equal(third.bundleErrors[0].key, key);
  const unknownCursor = await readTallySheet(sheetsDouble({ duplicate: true }), 'sheet', new Map(), { ...options, afterKey: 'no-longer-changed' });
  assert.equal(unknownCursor.cursorKey, key);
});

test('invalid voucher isolation keeps duplicate headers unaccepted while allowing independent valid vouchers', async () => {
  await assert.rejects(readTallySheet(sheetsDouble({ duplicate: true }), 'sheet'), /exactly one header/);
  const read = await readTallySheet(sheetsDouble({ duplicate: true }), 'sheet', new Map(), { isolateInvalid: true });
  assert.equal(read.bundles.length, 1);
  assert.equal(read.bundles[0].voucher.Number, '2/26');
  assert.deepEqual(read.bundleErrors, [{ key, status: 'SOURCE_INVALID', reason: 'A completed Sheet voucher must have exactly one header', voucherNumbers: ['1/26'] }]);
  assert.equal(read.remaining, 0);
  // The failed key remains changed until its source is repaired; no checkpoint is invented.
  assert.deepEqual(changedSheetKeys(read.states, new Map([[read.bundles[0].key, { sha256: hash, alterId: 10 }]])), [key]);
  await assert.rejects(readTallySheet(sheetsDouble({ moved: true }), 'sheet', new Map(), { isolateInvalid: true }), /moved/);
  await assert.rejects(readTallySheet(sheetsDouble({ changed: true }), 'sheet', new Map(), { isolateInvalid: true }), /changed|incomplete/);
});
