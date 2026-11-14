import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let currentUseState;
const hooks = { useState: initial => currentUseState(initial), useEffect: () => {} };
globalThis.__dispatchSourceKeys = hooks;
const source = readFileSync(new URL('../src/components/DispatchSource.js', import.meta.url), 'utf8')
  .replace('import { useEffect, useState } from "react";', 'const { useEffect, useState } = globalThis.__dispatchSourceKeys;')
  .replace('import PdfPageViewer from "@/components/PdfPageViewer";', "const PdfPageViewer = 'PdfPageViewer';")
  .replace('import DispatchInvoiceContext from "@/components/DispatchInvoiceContext";', "const DispatchInvoiceContext = 'DispatchInvoiceContext';")
  .replace("'@/lib/client-request.mjs'", JSON.stringify(new URL('../src/lib/client-request.mjs', import.meta.url).href));
const compiled = await transform(source, { filename: 'DispatchSource.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Source = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
function render(snapshot) {
  let index = 0;
  currentUseState = initial => [index++ === 0 ? snapshot : initial, () => {}];
  hooks.useEffect = () => {};
  return nodes(Source({ lineId: 'old-record' }));
}

test('legacy repeated Not Applicable IDs render every article with a unique key and one selected item', () => {
  const id = 'tally:&#4; Not Applicable';
  const articles = render({ selectedLineIdentity: id, selectedLineIndex: 1, lines: [
    { lineIdentity: id, itemName: 'Box' }, { lineIdentity: id, itemName: 'Sheet' }, { lineIdentity: id, itemName: 'Tags' },
  ] }).filter(node => node.type === 'article');
  assert.equal(articles.length, 3);
  assert.equal(new Set(articles.map(article => article.key)).size, 3);
  assert.equal(articles.filter(article => article.props.className === 'selected').length, 1);
  const selected = articles.find(article => article.props.className === 'selected');
  assert.equal(nodes(selected).find(node => node.type === 'b').props.children, 'Sheet');
});

test('old source snapshots without a stored row index select a single matching item', () => {
  const articles = render({ selectedLineIdentity: 'same', lines: [
    { lineIdentity: 'same', itemName: 'Box' }, { lineIdentity: 'same', itemName: 'Sheet' },
  ] }).filter(node => node.type === 'article');
  assert.equal(articles.filter(article => article.props.className === 'selected').length, 1);
});

const { tallyDocumentSchema } = await applicationModule('src/lib/dispatch-bridge.js', {}, new Set());
test('ingestion rejects duplicate identities before inventory rows can overwrite one another', () => {
  const document = { voucherGuid: 'v1', alterId: 1, voucherTypeName: 'Sales', voucherNumber: '1', date: '2026-10-29', lines: [
    { lineIdentity: 'same', itemName: 'Box', quantity: 10 }, { lineIdentity: 'same', itemName: 'Sheet', quantity: 20 },
  ] };
  const duplicate = tallyDocumentSchema.safeParse(document);
  assert.equal(duplicate.success, false);
  assert.deepEqual(duplicate.error.issues[0].path, ['lines', 1, 'lineIdentity']);
  document.lines[1].lineIdentity = 'different';
  assert.equal(tallyDocumentSchema.safeParse(document).success, true);
});
