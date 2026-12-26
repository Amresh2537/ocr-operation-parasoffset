import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
const source = await readFile(new URL('../src/components/DispatchManualSummary.js', import.meta.url), 'utf8');
const transformed = await transform(source, { filename: 'DispatchManualSummary.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const compiled = transformed.code.replace(/(['"])react\1/g, JSON.stringify(pathToFileURL(require.resolve('react')).href))
  .replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Summary = (await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)).default;
const summary = { mode: 'ALREADY_RECORDED', canSubmit: true, documentNumber: '56/2026-27', challanNo: '10989', job: 2185, serial: 4135,
  itemName: 'TAG WILD MUSK', sourceBuyer: 'Source buyer', erpBuyer: 'ERP buyer', orderedQuantity: 51000, documentQuantity: 48000,
  alreadyDispatched: 48000, additionalPhysicalQuantity: 0, resultingDispatched: 48000, remainingQuantity: 3000, balanceVerified: true, issues: [] };

test('verified existing entry shows 48,000 dispatched, 3,000 remaining and confirmation without a second delivery', () => {
  const html = renderToStaticMarkup(createElement(Summary, { summary, busy: false }));
  assert.match(html, /48,000/); assert.match(html, /3,000/);
  assert.match(html, /Already recorded/); assert.match(html, /Confirm existing record/);
  assert.doesNotMatch(html, /verification needs attention|Cumulative quantities are not verified/);
});

test('conflicting balances show both sources and unverified totals instead of a false zero completion', () => {
  const html = renderToStaticMarkup(createElement(Summary, { busy: false, summary: { ...summary, canSubmit: false,
    balanceVerified: false, balanceDispatchedQuantity: 0, historyDispatchedQuantity: 48000,
    alreadyDispatched: null, resultingDispatched: null, remainingQuantity: null,
    issues: [{ reason: 'ERP item balance does not agree with its transaction history.' }] } }));
  assert.match(html, /Existing ERP record found — verification needs attention/);
  assert.match(html, /balance reports 0 dispatched; transaction history totals 48,000/);
  assert.ok((html.match(/Not verified/g) || []).length >= 3);
  assert.match(html, /disabled=""[^>]*>Confirm existing record/);
});
