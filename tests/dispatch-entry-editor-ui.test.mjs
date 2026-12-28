import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let state, index;
globalThis.__entryEditorHooks = {
  useState(initial) { const key = index++; if (!(key in state)) state[key] = initial; return [state[key], value => { state[key] = typeof value === 'function' ? value(state[key]) : value; }]; },
};
const source = (await readFile(new URL('../src/components/DispatchEntryEditor.js', import.meta.url), 'utf8'))
  .replace("import { useState } from 'react';", 'const { useState } = globalThis.__entryEditorHooks;')
  .replace("'@/lib/client-request.mjs'", JSON.stringify(new URL('../src/lib/client-request.mjs', import.meta.url).href));
const transformed = await transform(source, { filename: 'DispatchEntryEditor.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const compiled = transformed.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Editor = (await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)).default;
after(() => { delete globalThis.__entryEditorHooks; });
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);

test('opening invoice 2982 explains source/saved differences and makes no request or change', () => {
  const row = { id: 'line', voucherNumber: '2982/2026-27', jobReference: '1143', serialReference: '2326',
    overrides: { values: { jobCardNo: '1570', serialReference: '3009' } } };
  const snapshot = structuredClone(row), previousFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = () => { requests++; throw Error('Opening must not call the API'); };
  state = [];
  const render = () => { index = 0; return Editor({ row, onComplete() {} }); };
  try {
    let tree = render();
    assert.match(text(tree), /Saved references: Job 1570 \/ S.No 3009/);
    nodes(tree).find(node => node.type === 'button' && text(node) === 'Edit entry').props.onClick();
    tree = render();
    const rows = nodes(tree).filter(node => node.type === 'tbody').flatMap(node => nodes(node).filter(child => child.type === 'tr'));
    assert.deepEqual(rows.map(text), ['Original Tally11432326', 'Saved for this entry15703009']);
    assert.deepEqual(nodes(tree).filter(node => node.type === 'input').map(node => node.props.value), ['1570', '3009']);
    assert.match(text(tree), /Opening this editor does not change or save them/);
    assert.match(text(tree), /Saved references differ from the original Tally document/);
    assert.match(text(tree), /2982\/2026-27/);
    assert.equal(requests, 0);
    assert.deepEqual(row, snapshot);
  } finally { globalThis.fetch = previousFetch; }
});

test('entries without saved corrections retain the original references without a mismatch notice', () => {
  state = []; index = 0;
  const row = { voucherNumber: 'DN/1', jobReference: '1143', serialReference: '2330' };
  const render = () => { index = 0; return Editor({ row, onComplete() {} }); };
  nodes(render()).find(node => node.type === 'button').props.onClick();
  const tree = render();
  assert.deepEqual(nodes(tree).filter(node => node.type === 'input').map(node => node.props.value), ['1143', '2330']);
  assert.doesNotMatch(text(tree), /Saved references differ/);
});
