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
let source = readFileSync(new URL('../src/components/DispatchSource.js', import.meta.url), 'utf8')
  .replace('import { useEffect, useState } from "react";', 'const { useEffect, useState } = globalThis.__dispatchSourceKeys;')
  .replace('import PdfPageViewer from "@/components/PdfPageViewer";', "const PdfPageViewer = 'PdfPageViewer';")
  .replace('import DispatchInvoiceContext from "@/components/DispatchInvoiceContext";', "const DispatchInvoiceContext = 'DispatchInvoiceContext';")
  .replace('import DispatchSourceDialog from "@/components/DispatchSourceDialog";', "const DispatchSourceDialog = 'DispatchSourceDialog';")
  .replace('import DispatchReferenceUsage from "@/components/DispatchReferenceUsage";', "const DispatchReferenceUsage = 'DispatchReferenceUsage';")
  .replace("'@/lib/client-request.mjs'", JSON.stringify(new URL('../src/lib/client-request.mjs', import.meta.url).href));
source = source.replace(/['"]@\/lib\/([^'"\n]+\.mjs)['"]/g, (_, name) => JSON.stringify(new URL(`../src/lib/${name}`, import.meta.url).href));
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

test('legacy repeated Not Applicable IDs retain the selected row and unique sibling keys', () => {
  const id = 'tally:&#4; Not Applicable';
  const tree = render({ selectedLineIdentity: id, selectedLineIndex: 1, lines: [
    { lineIdentity: id, itemName: 'Box' }, { lineIdentity: id, itemName: 'Sheet' }, { lineIdentity: id, itemName: 'Tags' },
  ] });
  const selected = tree.filter(node => node.props?.className === 'dispatch-source-stock');
  assert.equal(selected.length, 1);
  assert.equal(selected[0].props.children, 'Sheet');
  const siblings = tree.filter(node => node.type === 'tbody').flatMap(node => node.props.children);
  assert.equal(siblings.length, 2);
  assert.equal(new Set(siblings.map(row => row.key)).size, 2);
});

test('old snapshots without a stored row index select one matching item and retain the other', () => {
  const tree = render({ selectedLineIdentity: 'same', lines: [
    { lineIdentity: 'same', itemName: 'Box' }, { lineIdentity: 'same', itemName: 'Sheet' },
  ] });
  const selected = tree.filter(node => node.props?.className === 'dispatch-source-stock');
  assert.equal(selected.length, 1);
  assert.equal(selected[0].props.children, 'Box');
  assert.equal(tree.filter(node => node.type === 'tbody')[0].props.children.length, 1);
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
