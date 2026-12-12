import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
const source = await readFile(new URL('../src/components/DispatchErpPreview.js', import.meta.url), 'utf8');
const compiled = await transform(source, { filename: 'DispatchErpPreview.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href))
  .replaceAll('../lib/dispatch-party-name.mjs', new URL('../src/lib/dispatch-party-name.mjs', import.meta.url).href);
const Preview = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join(' ') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];

test('ERP preview excludes other customers and jobs while handling the legal buyer abbreviation', () => {
  const row = { jobReference: '757', partyName: 'Roli Books Private Limited', candidateOrders: [
    { id: 1, jobCardNo: 1545, partyName: 'VEE PEE CREATIONS PVT LTD', itemName: 'Unrelated VPKO' },
    { id: 2, jobCardNo: 757, partyName: 'Another Buyer', itemName: 'Wrong buyer item' },
    { id: 3, jobCardNo: 757, partyName: 'ROLI BOOKS (P)LTD.', itemName: 'INDIA FIVE SENSES' },
  ] };
  const result = text(Preview({ row }));
  assert.match(result, /INDIA FIVE SENSES/);
  assert.doesNotMatch(result, /Unrelated VPKO|Wrong buyer item/);
});

test('ERP preview retains server-verified alias matches but never treats failed evidence as a buyer grant', () => {
  const partyName = 'INNOVATIVE PRE-PRESS & PRINT PVT. LTD., DELHI';
  const alias = 'INNOVATIVE PRE-PRESS & PRINT PVT. LTD.';
  const row = { jobReference: '900', partyName, candidateOrders: [
    { id: 1, jobCardNo: 900, partyName: alias, itemName: 'Verified alias item' },
    { id: 2, jobCardNo: 900, partyName: 'Another client', itemName: 'Unrelated item' },
  ], clientAliasEvidence: { status: 'verified', query: partyName, aliases: [alias] } };
  assert.match(text(Preview({ row })), /Verified alias item/);
  assert.doesNotMatch(text(Preview({ row })), /Unrelated item/);
  assert.doesNotMatch(text(Preview({ row: { ...row, clientAliasEvidence: { ...row.clientAliasEvidence, status: 'unavailable' } } })), /Verified alias item/);
  const lookup = { jobCardNo: '900', orders: row.candidateOrders, clientAliasEvidence: { status: 'unavailable' } };
  assert.doesNotMatch(text(Preview({ row, lookup })), /Verified alias item/);
});

test('verified FMS item stays visible without an order while an existing invoice conflict holds posting', () => {
  const row = { jobReference: '757', serialReference: '1694', partyName: 'Roli Books Private Limited', processingState: 'REVIEW_REQUIRED',
    erpOrderEvidence: { fmsItem: { jobNo: 757, serialNumber: 1694, partyName: 'ROLI BOOKS (P)LTD.', itemName: 'INDIA FIVE SENSES', orderQty: 1500 } } };
  const result = text(Preview({ row }));
  assert.match(result, /Verified FMS: JC  757/);
  assert.match(result, /1500/);
  assert.match(result, /duplicate checks to pass/);
  assert.doesNotMatch(result, /No verified ERP item is stored/);
  assert.doesNotMatch(text(Preview({ row: { ...row, overrides: { values: { serialReference: '1695' } } } })), /Verified FMS/);
});

test('ERP step shows verified challan 110 from existing transactions even without proposed payloads', () => {
  const result = Preview({ row: { processingState: 'ALREADY_RECORDED', existingDispatch: { id: 44, invoiceNo: '772/2026-27', challanNo: '110', jobCardNo: 900, dispatchQty: 3120, itemName: 'KING QUEEN' } } });
  assert.match(text(result), /Already recorded in ERP/);
  assert.match(text(result), /110/);
  assert.match(text(result), /3120/);
  assert.ok(!text(result).includes('No validated write'));
});

test('ERP candidates stay distinct from confirmed dispatches and show a zero pending balance', () => {
  const result = Preview({ row: { processingState: 'REVIEW_REQUIRED', candidateOrders: [{ id: 10, jobCardNo: 900, itemName: 'Royal Carton', pendingQty: 0 }] } });
  assert.match(text(result), /These are ERP candidates/);
  const pending = nodes(result).find(node => node.type === 'div' && node.props?.children?.[0]?.props?.children === 'Pending quantity');
  assert.equal(pending.props.children[1].props.children, 0);
  assert.ok(!text(result).includes('Already recorded in ERP'));
});

test('manual job lookup replaces previous ERP suggestions in the preview', () => {
  const row = { processingState: 'REVIEW_REQUIRED', suggestedMatch: { orderId: 10 }, candidateOrders: [{ id: 10, jobCardNo: 2142, itemName: 'Old suggestion' }] };
  const result = Preview({ row, lookup: { jobCardNo: '1411', orders: [{ id: 99, jobCardNo: 1411, itemName: 'Correct job order' }] } });
  assert.match(text(result), /ERP lookup for Job 1411/);
  assert.match(text(result), /Correct job order/);
  assert.ok(!text(result).includes('Old suggestion'));
  const empty = Preview({ row, lookup: { jobCardNo: '1411', orders: [] } });
  assert.match(text(empty), /No dispatch orders returned for this job number/);
  assert.ok(!text(empty).includes('Old suggestion'));
});

test('a found job card remains visible when ERP has no dispatch orders', () => {
  const result = Preview({ row: {}, lookup: { jobCardNo: '1411', orders: [], cards: [{ id: 1, jobCardNumber: 1411, clientName: 'Buyer', jobNames: [{ name: 'Correct item' }] }] } });
  assert.match(text(result), /Job 1411/);
  assert.match(text(result), /Buyer/);
  assert.match(text(result), /Correct item/);
  assert.match(text(result), /A dispatch order is not required/);
});

test('failed ERP lookup does not claim dispatch orders are absent', () => {
  const result = Preview({ row: {}, lookup: { jobCardNo: '1552', orders: [], error: 'ERP lookup timed out.' } });
  assert.match(text(result), /ERP lookup timed out/);
  assert.doesNotMatch(text(result), /No dispatch orders|Create the required/);
  assert.ok(nodes(result).some(node => node.props?.role === 'alert'));
});

test('invoice 2177 displays document quantity separately from its zero physical dispatch contribution', () => {
  const result = Preview({ row: { processingState: 'POSTED', existingDispatch: {
    id: 3418, invoiceNo: '2177/2026-27', dispatchQty: '6050', effectiveQty: '0',
    dispatchType: 'Only for Invoice', linkedDnNos: 'POPL/1205/26-27',
  } } });
  const physical = nodes(result).find(node => node.type === 'div' && node.props?.children?.[0]?.props?.children === 'Physical quantity counted');
  assert.equal(physical.props.children[1].props.children, '0');
  assert.match(text(result), /Document quantity 6050/);
  assert.match(text(result), /no additional physical dispatch quantity/);
});
