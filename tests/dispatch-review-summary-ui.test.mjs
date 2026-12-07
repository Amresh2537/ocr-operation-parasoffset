import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
const source = (await readFile(new URL('../src/components/DispatchReviewSummary.js', import.meta.url), 'utf8'))
  .replace(/['"]@\/lib\/([^'"\n]+\.mjs)['"]/g, (_, name) => JSON.stringify(new URL(`../src/lib/${name}`, import.meta.url).href));
const compiled = await transform(source, { filename: 'DispatchReviewSummary.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Summary = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join(' ') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];

test('item billing check is explicit and the prepared total explains that charges add no physical quantity', () => {
  const row = { processingState: 'REVIEW_REQUIRED', voucherTypeName: 'GST SALE', quantityRole: 'physical_item' };
  let checks = 0;
  const unprepared = Summary({ row, onCheckBilling: () => checks++ });
  const button = nodes(unprepared).find(node => node.type === 'button' && /Check item/.test(text(node)));
  button.props.onClick();
  assert.equal(checks, 1);
  const prepared = Summary({ row: { ...row, invoiceBilling: { jobValue: '2154.00', includedChargeIds: ['graining', 'bundle'], mode: 'verified-linked-delivery-value-only' } } });
  assert.match(text(prepared), /2154.00/);
  assert.match(text(prepared), /Includes\s+2\s+charge lines/);
  assert.match(text(prepared), /billing adds no physical dispatch/);
  const charge = Summary({ row: { ...row, quantityRole: 'charge_only' }, onCheckBilling: () => checks++ });
  assert.equal(nodes(charge).some(node => node.type === 'button'), false);
});

test('review checks show each blocker once without repeating Tally fields or quantities', () => {
  const reason = 'No ERP dispatch order exists for JOB 1552.';
  const result = Summary({ row: { processingState: 'REVIEW_REQUIRED', quantity: 10477, challanNo: '2103',
    jobReference: '1552', itemName: 'ALPHABET', partyName: 'Buyer',
    flags: [{ code: 'missing_dispatch_order', severity: 'block', reason }, { code: 'missing_dispatch_order', severity: 'block', reason }],
  }, writesEnabled: true });
  assert.equal(text(result).split(reason).length - 1, 1);
  assert.match(text(result), /Correct the JC\/S.No and verify the FMS product/);
  assert.match(text(result), /A dispatch order is not required/);
  assert.doesNotMatch(text(result), /10477|2103|RECEIVED FROM TALLY|Product description/);
});

test('completed entries do not retain stale blockers, while uncertain writes retain their warning', () => {
  const complete = Summary({ row: { processingState: 'POSTED', flags: [{ code: 'missing_dispatch_order', severity: 'block', reason: 'Stale blocker' }] }, writesEnabled: true });
  assert.doesNotMatch(text(complete), /Stale blocker/);
  assert.match(text(complete), /No action required/);
  const uncertain = Summary({ row: { processingState: 'VERIFICATION_REQUIRED', lastTechnicalError: 'Previous ERP request could not be verified.' }, writesEnabled: true });
  assert.match(text(uncertain), /Previous ERP request could not be verified/);
  assert.match(text(uncertain), /before any further write/);
});

test('source reconciliation differences remain available on demand', () => {
  const result = Summary({ row: { processingState: 'REVIEW_REQUIRED', quantityRole: 'physical',
    voucherNumber: 'POPL/1443/26-27', voucherDate: '2026-11-27', partyName: 'Buyer', itemName: 'Alphabet', quantity: 10477, challanNo: '2103', tallyJsonEvidence: {
    fileName: 'source.json', changes: [{ field: 'challanNo', before: '', after: '2103' }],
    conflicts: [{ field: 'quantity', existing: 10477, incoming: 10400 }],
  } }, writesEnabled: true });
  const evidence = nodes(result).find(node => node.type === 'details');
  assert.equal(evidence.props.open, undefined);
  assert.match(text(evidence), /10477/);
  assert.match(text(evidence), /10400/);
  assert.match(text(result), /Conflicting source document values/);
});
