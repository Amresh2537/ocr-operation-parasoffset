import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let active;
globalThis.__fetchHistoryHooks = { useState: initial => active(initial), useEffect: () => {} };
const source = (await readFile(new URL('../src/components/DispatchFetchHistory.js', import.meta.url), 'utf8'))
  .replace("import { useEffect, useState } from 'react';", 'const { useEffect, useState } = globalThis.__fetchHistoryHooks;')
  .replace("import DispatchLoading from '@/components/DispatchLoading';", "const DispatchLoading = 'DispatchLoading';")
  .replace("'@/lib/client-request.mjs'", JSON.stringify(new URL('../src/lib/client-request.mjs', import.meta.url).href))
  .replace("'@/lib/dispatch-fetch-history.mjs'", JSON.stringify(new URL('../src/lib/dispatch-fetch-history.mjs', import.meta.url).href));
const compiled = await transform(source, { filename: 'DispatchFetchHistory.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const History = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; delete globalThis.__fetchHistoryHooks; });

test('Run sync targets the explicitly selected computer and says queued instead of claiming receipt', async () => {
  let index = 0;
  const state = [], requests = [];
  const snapshot = { query: 'bridgeId=&view=batches&search=&syncId=&page=1', checkedAt: new Date().toISOString(), rows: [], total: 0, pages: 1, commands: [], connections: [
    { id: 'new', bridgeId: 'tally-new-computer', company: 'Paras' }, { id: 'old', bridgeId: 'tally-old-computer', company: 'Paras' },
  ] };
  active = initial => { const key = index++; if (!(key in state)) state[key] = key === 0 ? snapshot : initial; return [state[key], value => { state[key] = typeof value === 'function' ? value(state[key]) : value; }]; };
  const render = () => { index = 0; return History({ onReview: () => {}, onRefresh: () => {} }); };
  const button = name => nodes(render()).find(node => node.type === 'button' && text(node) === name);
  assert.equal(button('Run sync').props.disabled, true);
  const bridge = nodes(render()).find(node => node.props?.['aria-label'] === 'Select Tally bridge');
  bridge.props.onChange({ target: { value: 'tally-new-computer' } });
  assert.equal(button('Run sync').props.disabled, false);
  globalThis.fetch = async (url, options) => { requests.push({ url, body: JSON.parse(options.body) }); return Response.json({ status: 'QUEUED' }); };
  await button('Run sync').props.onClick();
  assert.deepEqual(requests, [{ url: '/api/dispatch/sync-request', body: { bridgeId: 'tally-new-computer', mode: 'LIVE' } }]);
  assert.match(text(render()), /queued does not mean data has arrived/);
  assert.match(text(render()), /Last actual data received/);
});
