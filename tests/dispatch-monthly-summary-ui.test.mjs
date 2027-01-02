import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { buildMonthlySummary, previousSummaryMonth, summaryMonthRange } from '../src/lib/dispatch-monthly-summary.mjs';

const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let states = [], index = 0;
globalThis.__monthlySummaryHooks = {
  useState(initial) { const at = index++; if (!(at in states)) states[at] = typeof initial === 'function' ? initial() : initial;
    return [states[at], value => { states[at] = typeof value === 'function' ? value(states[at]) : value; }]; },
  useMemo: fn => fn(), useEffect: () => {},
};
let source = await readFile(new URL('../src/components/DispatchMonthlySummary.js', import.meta.url), 'utf8');
source = source.replace(/import \{ useEffect, useMemo, useState \} from 'react';/, 'const { useEffect, useMemo, useState } = globalThis.__monthlySummaryHooks;')
  .replace("import { requestJson } from '@/lib/client-request.mjs';", 'const requestJson = () => { throw Error("No fetch during render"); };')
  .replace(/'@\/lib\/([^']+\.mjs)'/g, (_match, name) => JSON.stringify(new URL(`../src/lib/${name}`, import.meta.url).href));
const compiled = await transform(source, { filename: 'DispatchMonthlySummary.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Component = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
const nodes = value => value == null || typeof value !== 'object' ? [] : Array.isArray(value) ? value.flatMap(nodes) : [value, ...nodes(value.props?.children)];
const text = value => value == null ? '' : Array.isArray(value) ? value.map(text).join('') : typeof value === 'object' ? text(value.props?.children) : String(value);
const render = () => { index = 0; return Component({}); };
const control = (tree, label) => nodes(tree).find(node => node.type === 'label' && text(node).startsWith(label))?.props.children.find(node => ['select', 'input'].includes(node?.type));

test('monthly dropdown defaults to last month and selects the full month boundaries', () => {
  states = [];
  const tree = render();
  assert.equal(control(tree, 'Month').props.value, previousSummaryMonth());
  control(tree, 'Month').props.onChange({ target: { value: '2024-02' } });
  const changed = render();
  assert.equal(control(changed, 'From date').props.value, '2024-02-01');
  assert.equal(control(changed, 'To date').props.value, '2024-02-29');
});

test('customer report displays only the selected customer with a document row instead of separate cost rows', () => {
  const range = summaryMonthRange('2026-11');
  const base = { companyKey: 'A', company: 'Printer', voucherNumber: 'INV/1', voucherGuid: 'one', voucherTypeName: 'GST SALE', voucherDate: '2026-11-01', partyName: 'Customer A' };
  const report = { ...buildMonthlySummary([{ ...base, itemName: 'Printed book' }, { ...base, itemName: 'Binding charges' },
    { ...base, partyName: 'Customer B', voucherGuid: 'two', itemName: 'Other product' }], range), generatedAt: '2026-12-01T00:00:00Z' };
  report.clients[0].customerEmail = 'accounts@example.com, billing@example.com';
  states = [{ month: '2026-11', ...range }, report, report.clients[0].id, false, '', '', 0];
  const tree = render();
  const article = nodes(tree).find(node => node.type === 'article');
  assert.match(text(article), /Customer A/); assert.doesNotMatch(text(article), /Customer B|Binding charges|Other product/);
  assert.equal(nodes(article).filter(node => node.type === 'tbody').flatMap(node => nodes(node)).filter(node => node.type === 'tr').length, 1);
  assert.match(text(article), /INV\/1/); assert.match(text(article), /Please check/);
  assert.match(text(article), /Customer email/);
  assert.match(text(article), /accounts@example.com, billing@example.com/);
  assert.ok(nodes(tree).some(node => node.type === 'button' && text(node) === 'Print / Save PDF'));
  assert.ok(nodes(tree).some(node => node.type === 'button' && text(node) === 'Copy customer summary'));
});
