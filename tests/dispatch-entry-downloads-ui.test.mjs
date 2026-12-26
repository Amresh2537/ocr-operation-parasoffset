import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let state, index;
globalThis.__exportHooks = {
  useState(initial) { const key = index++; if (!(key in state)) state[key] = initial; return [state[key], value => { state[key] = value; }]; },
  useRef(initial) { const key = index++; if (!(key in state)) state[key] = { current: initial }; return state[key]; },
};
const source = (await readFile(new URL('../src/components/DispatchEntryDownloads.js', import.meta.url), 'utf8'))
  .replace(/import \{ useRef, useState \} from 'react';/, 'const { useRef, useState } = globalThis.__exportHooks;')
  .replace(/['"]@\/lib\/([^'"\n]+\.mjs)['"]/g, (_match, name) => JSON.stringify(new URL(`../src/lib/${name}`, import.meta.url).href));
const transformed = await transform(source, { filename: 'DispatchEntryDownloads.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const compiled = transformed.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Downloads = (await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)).default;
after(() => { delete globalThis.__exportHooks; });
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);

test('PDF and CSV buttons submit the current query and download matching attachments; repeated clicks cannot duplicate exports', async () => {
  const originalFetch = globalThis.fetch, originalDocument = globalThis.document, originalTimeout = globalThis.setTimeout;
  const originalCreate = URL.createObjectURL, originalRevoke = URL.revokeObjectURL;
  const query = 'view=entries&party=Buyer+A&party=Buyer+B&from=2026-12-01&missingJob=1&page=3';
  const sent = [], saved = [], links = [];
  let finish;
  try {
    globalThis.setTimeout = () => 0;
    URL.createObjectURL = blob => { saved.push(blob); return 'blob:sample'; }; URL.revokeObjectURL = () => {};
    globalThis.document = { body: { appendChild() {} }, createElement: () => { const link = { click() {}, remove() {} }; links.push(link); return link; } };
    for (const format of ['pdf', 'csv']) {
      state = []; const render = props => { index = 0; return Downloads({ query, ...props }); };
      globalThis.fetch = async (url, options) => { sent.push({ url, options }); return new Promise(resolve => { finish = resolve; }); };
      const buttons = nodes(render()).filter(node => node.type === 'button');
      const action = buttons[format === 'pdf' ? 0 : 1].props.onClick();
      assert.ok(nodes(render()).filter(node => node.type === 'button').every(node => node.props.disabled));
      await buttons[0].props.onClick();
      assert.equal(sent.length, format === 'pdf' ? 1 : 2);
      finish(new Response(format === 'pdf' ? '%PDF-summary' : 'Client name,Doc date', { headers: { 'Content-Type': format === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8' } }));
      await action;
      assert.deepEqual(JSON.parse(sent.at(-1).options.body), { filters: query, format });
      assert.equal(sent.at(-1).url, '/api/dispatch/export');
      assert.equal(links.at(-1).href, 'blob:sample');
      assert.ok(links.at(-1).download.endsWith(`.${format}`));
      assert.ok(nodes(render()).filter(node => node.type === 'button').every(node => !node.props.disabled));
      assert.ok(nodes(render({ disabled: true })).filter(node => node.type === 'button').every(node => node.props.disabled));
    }
    assert.equal(saved.length, 2);
  } finally {
    globalThis.fetch = originalFetch; globalThis.document = originalDocument; globalThis.setTimeout = originalTimeout;
    URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke;
  }
});

test('export failures and login HTML show readable errors and re-enable both buttons', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const response of [Response.json({ error: 'Select fewer clients.' }, { status: 422 }), new Response('<html>Login</html>', { headers: { 'Content-Type': 'text/html' } })]) {
      state = []; const render = () => { index = 0; return Downloads({ query: '' }); };
      globalThis.fetch = async () => response;
      await nodes(render()).find(node => node.type === 'button').props.onClick();
      assert.ok(nodes(render()).some(node => node.props?.role === 'alert' && /Select fewer|login/.test(text(node))));
      assert.ok(nodes(render()).filter(node => node.type === 'button').every(node => !node.props.disabled));
    }
  } finally { globalThis.fetch = originalFetch; }
});

test('year toggle identifies both years and changes the controlled selection beside download buttons', () => {
  state = []; index = 0; let next;
  const tree = Downloads({ query: 'fy=2025-26', financialYear: '2025-26', onFinancialYearChange: value => { next = value; } });
  const radios = nodes(tree).filter(node => node.props?.type === 'radio');
  assert.deepEqual(radios.map(node => [node.props.value, node.props.checked]), [['2025-26', true], ['2026-27', false]]);
  assert.match(text(tree), /FY 2025-26/);
  radios[1].props.onChange(); assert.equal(next, '2026-27');
});
