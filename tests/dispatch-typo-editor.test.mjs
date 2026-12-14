import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
const previousYearCompiled = await transform(await readFile(new URL('../src/components/DispatchPreviousYearJob.js', import.meta.url), 'utf8'),
  { filename: 'DispatchPreviousYearJob.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const previousYearCode = previousYearCompiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const previousYearUrl = `data:text/javascript;base64,${Buffer.from(previousYearCode).toString('base64')}`;
let source = await readFile(new URL('../src/components/DispatchErpSaveDialog.js', import.meta.url), 'utf8');
source = source.replace("import { useEffect, useRef } from 'react';", 'const useEffect = () => {}; const useRef = () => ({ current: null });')
  .replace("import DispatchReferenceUsage from '@/components/DispatchReferenceUsage';", 'const DispatchReferenceUsage = () => null;')
  .replace("'@/components/DispatchPreviousYearJob'", JSON.stringify(previousYearUrl))
  .replace("'@/lib/dispatch-save-feedback.mjs'", JSON.stringify(new URL('../src/lib/dispatch-save-feedback.mjs', import.meta.url).href))
  .replace("'@/lib/dispatch-user-message.mjs'", JSON.stringify(new URL('../src/lib/dispatch-user-message.mjs', import.meta.url).href))
  .replace("'@/lib/dispatch-document-identity.mjs'", JSON.stringify(new URL('../src/lib/dispatch-document-identity.mjs', import.meta.url).href));
const compiled = await transform(source, { filename: 'DispatchErpSaveDialog.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Dialog = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];

test('previous-year confirmation shows the ERP year and binds the checkbox to the displayed item', async () => {
  const Component = (await import(previousYearUrl)).default;
  let fix = { jobCardNo: '1769', serialReference: '3436', previousYearEntryId: null, orderId: '454' };
  const props = { fix, setFix: update => { fix = update(fix); }, row: {}, lookup: { jobCardNo: '1769', serialNumber: '3436',
    previousYearCandidate: { id: 3709, jobNo: 1769, serialNumber: 3436, fiscalYear: '2025-26', itemName: 'DOT TO DOT', partyName: 'OM BOOKS INTERNATIONAL' } } };
  const tree = Component(props);
  assert.match(text(tree), /Confirm previous-year job \(2025-26\)/);
  nodes(tree).find(node => node.type === 'input').props.onChange({ target: { checked: true } });
  assert.equal(fix.previousYearEntryId, 3709);
  assert.equal(fix.orderId, '');
  nodes(Component({ ...props, fix })).find(node => node.type === 'input').props.onChange({ target: { checked: false } });
  assert.equal(fix.previousYearEntryId, null);
  const stale = Component({ ...props, fix, lookup: { ...props.lookup, serialNumber: 'wrong' } });
  assert.equal(nodes(stale).find(node => node.type === 'input').props.disabled, true);
  assert.match(text(stale), /Check ERP to find/);
});

test('previous-year option stays visible during missing, loading and failed lookups and offers an explicit retry', async () => {
  const Component = (await import(previousYearUrl)).default;
  const fix = { jobCardNo: '1769', serialReference: '3436', previousYearEntryId: null };
  let retries = 0;
  const props = { row: {}, fix, onCheck: () => { retries++; } };
  for (const lookup of [undefined, { jobCardNo: '1769', serialNumber: '3436', loading: true },
    { jobCardNo: '1769', serialNumber: '3436', error: 'ERP could not be reached.' },
    { jobCardNo: '1769', serialNumber: '3436', status: 'fms_item_not_found' }]) {
    const tree = Component({ ...props, lookup });
    assert.match(text(tree), /Confirm previous-year job/);
    assert.equal(nodes(tree).find(node => node.type === 'input').props.disabled, true);
  }
  const error = Component({ ...props, lookup: { jobCardNo: '1769', serialNumber: '3436', error: 'ERP could not be reached.' } });
  assert.match(text(error), /Could not check the previous-year job/);
  nodes(error).find(node => node.type === 'button').props.onClick();
  assert.equal(retries, 1);
});

test('Keebo delivery displays its captured number instead of asking for a prerequisite DN', () => {
  const row = { processingState: 'REVIEW_REQUIRED', voucherTypeName: 'Delivery Challan', voucherNumber: 'POPL/1442/26-27', quantity: 3043 };
  const tree = Dialog({ result: { row, canEdit: true, issues: [] }, fix: {}, orders: [] });
  const label = nodes(tree).find(node => node.type === 'label' && text(node).includes('Delivery note number'));
  const input = nodes(label).find(node => node.type === 'input');
  assert.equal(input.props.value, 'POPL/1442/26-27');
  assert.equal(input.props.readOnly, true);
  assert.ok(!nodes(tree).some(node => node.type === 'label' && text(node).includes('Linked DN references')));
});

test('invoice 2654 correction dialog exposes an explicit excess approval without reducing its quantity', () => {
  const row = { processingState: 'REVIEW_REQUIRED', voucherNumber: '2654/2026-27', quantity: 26400,
    flags: [{ code: 'qty_exceeds_pending', severity: 'block' }] };
  let fix = { quantity: '26400', confirmQuantityException: false };
  const tree = Dialog({ result: { row, canEdit: true, issues: [] }, fix, orders: [], setFix: update => { fix = update(fix); } });
  const label = nodes(tree).find(node => node.type === 'label' && text(node).includes('approve this dispatch quantity'));
  assert.ok(label);
  const checkbox = nodes(label).find(node => node.type === 'input');
  assert.equal(checkbox.props.checked, false);
  checkbox.props.onChange({ target: { checked: true } });
  assert.equal(fix.confirmQuantityException, true);
  assert.equal(fix.quantity, '26400');
  assert.equal(row.quantity, 26400);
});

test('the correction dialog shows the mismatch and changes the draft only when the ERP serial is explicitly confirmed', () => {
  const row = { processingState: 'REVIEW_REQUIRED', voucherNumber: '2657/2026-27', jobReference: '1501', serialReference: '2882', quantity: 3220 };
  let fix = { jobCardNo: '1501', serialReference: '2882', orderId: 'old-order' }, saves = 0;
  const tree = Dialog({ result: { row, canEdit: true, issues: [] }, fix, setFix: update => { fix = update(fix); }, orders: [],
    lookup: { status: 'serial_mismatch', serialNumber: '2882', suggestedFmsItems: [{ id: 1, jobNo: 1501, serialNumber: 2886, itemCode: '12004963', itemName: 'OUD RUHANI', partyName: 'KRIGLER' }] },
    onSave: () => { saves++; }, onRecheck: () => { saves++; } });
  assert.match(text(tree), /cannot be posted because its details do not match ERP/);
  assert.match(text(tree), /Received from Tally: JC 1501 \/ S.No 2882/);
  assert.match(text(tree), /ERP shows 2886/);
  assert.equal(fix.serialReference, '2882');
  const confirm = nodes(tree).find(node => node.type === 'button' && text(node) === 'Confirm ERP S.No 2886');
  confirm.props.onClick();
  assert.equal(fix.serialReference, '2886');
  assert.equal(fix.orderId, '');
  assert.equal(row.serialReference, '2882');
  assert.equal(saves, 0);
});

test('verified FMS can be saved with an empty optional order selection', () => {
  let saves = 0;
  const tree = Dialog({ result: { canEdit: true, row: { processingState: 'REVIEW_REQUIRED', jobReference: '1217', serialReference: '2511', quantity: 5600 }, issues: [] },
    fix: { jobCardNo: '1271', serialReference: '2511', orderId: '' }, orders: [],
    lookup: { status: 'order_not_found', confirmed: true, jobCardNo: '1271', serialNumber: '2511',
      fmsItem: { jobNo: 1271, serialNumber: 2511, itemName: 'ELEPHANT', orderQty: 12000 } }, onSave: () => { saves++; } });
  const select = nodes(tree).find(node => node.type === 'select');
  assert.equal(select.props.required, undefined);
  assert.equal(select.props.value, '');
  assert.match(text(tree), /Automatic from JC \/ S.No/);
  assert.match(text(tree), /You can leave the order selection blank/);
  const savesOnScreen = nodes(tree).filter(node => node.type === 'button' && text(node) === 'Save & check');
  assert.equal(savesOnScreen.length, 1);
  nodes(tree).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(saves, 1);
});

test('same-customer confirmation is explicit and identifies the ERP buyer before saving', () => {
  let confirmations = 0;
  const tree = Dialog({ result: { canEdit: true, row: { processingState: 'REVIEW_REQUIRED', quantity: 100 }, issues: [] },
    fix: { jobCardNo: '900', serialReference: '101', orderId: '1506' }, orders: [],
    buyerConfirmation: { orderId: 1506, partyName: 'PACXGEN INTERNATIONAL' }, onConfirmSameCustomer: () => { confirmations++; } });
  assert.match(text(tree), /Save using ERP customer: PACXGEN INTERNATIONAL/);
  assert.equal(confirmations, 0);
  const button = nodes(tree).find(node => node.type === 'button' && text(node) === 'Yes, same customer - save it');
  assert.equal(button.props.disabled, undefined);
  button.props.onClick();
  assert.equal(confirmations, 1);
});
