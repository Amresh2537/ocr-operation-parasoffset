import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let state, index, selected, selectionMeta;
const names = ['VEE PEE CREATIONS PVT LTD', ...Array.from({ length: 45 }, (_, i) => `Buyer ${String(i).padStart(2, '0')}`)];
globalThis.__partyFilterHooks = {
  useState(initial) { const key = index++; if (!(key in state)) state[key] = initial; return [state[key], value => { state[key] = value; }]; },
  useRef(initial) { const key = index++; return state[key] ||= { current: initial }; },
  requestJson: async () => ({ parties: names }),
};
let source = await readFile(new URL('../src/components/DispatchPartyFilter.js', import.meta.url), 'utf8');
source = source.replace("import { useRef, useState } from 'react';", 'const { useRef, useState } = globalThis.__partyFilterHooks;')
  .replace("import { requestJson } from '@/lib/client-request.mjs';", 'const { requestJson } = globalThis.__partyFilterHooks;');
const compiled = await transform(source, { filename: 'DispatchPartyFilter.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Filter = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
after(() => { delete globalThis.__partyFilterHooks; });
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const render = () => { index = 0; return Filter({ selected, onChange: (value, meta) => { selected = value; selectionMeta = meta; } }); };
const button = text => nodes(render()).find(node => node.type === 'button' && node.props.children === text);
const checkboxes = () => nodes(render()).filter(node => node.props?.type === 'checkbox');
async function setup() { state = []; selected = []; await render().props.onToggle({ currentTarget: { open: true } }); }

test('buyer list paginates and keeps selections; Select all includes buyers beyond the displayed page', async () => {
  await setup();
  assert.equal(checkboxes().length, 20);
  checkboxes()[0].props.onChange({ target: { checked: true } });
  assert.deepEqual(selected, ['VEE PEE CREATIONS PVT LTD']);
  button('Next').props.onClick();
  assert.equal(checkboxes().length, 20);
  checkboxes()[0].props.onChange({ target: { checked: true } });
  assert.equal(selected.length, 2);
  button('Next').props.onClick();
  assert.equal(checkboxes().length, 6);
  assert.equal(button('Next').props.disabled, true);
  button('Select all').props.onClick();
  assert.equal(selected.length, names.length);
  assert.equal(selectionMeta.all, true);
  assert.ok(checkboxes().every(node => node.props.checked));
  button('Clear buyer selection').props.onClick();
  assert.deepEqual(selected, []);
  assert.equal(selectionMeta.all, false);
});

test('search resets pagination and Select all matches only selects matching buyers', async () => {
  await setup(); button('Next').props.onClick();
  nodes(render()).find(node => node.props?.['aria-label'] === 'Find buyer or party').props.onChange({ target: { value: 'Buyer 1' } });
  assert.equal(checkboxes().length, 10);
  button('Select all matches').props.onClick();
  assert.equal(selected.length, 10);
  assert.ok(selected.every(name => name.startsWith('Buyer 1')));
  assert.equal(selectionMeta.all, false);
  assert.equal(button('Previous').props.disabled, true);
});
