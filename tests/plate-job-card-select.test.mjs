import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let active;
globalThis.__plateSelect = {
  useState: initial => active.useState(initial), useRef: initial => active.useRef(initial), useEffect: fn => active.effects.push(fn),
};
const source = readFileSync(new URL('../src/components/PlateJobCardSelect.js', import.meta.url), 'utf8')
  .replace("import { useEffect, useRef, useState } from 'react';", 'const {useEffect,useRef,useState} = globalThis.__plateSelect;')
  .replace("import ErpJobCardSelect from '@/components/ErpJobCardSelect';", "const ErpJobCardSelect = 'ErpJobCardSelect';");
const compiled = await transform(source, { filename: 'PlateJobCardSelect.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Select = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; delete globalThis.__plateSelect; });
const flush = () => new Promise(resolve => setImmediate(resolve));
const card = { cardKey: '42:2026', cardId: '42', jobCardNumber: 1205, items: [{ key: 'fms:17', name: 'Cover' }] };
function harness() {
  const state = [], refs = [], effects = [], selected = [];
  let index, refIndex;
  const ctx = { effects,
    useState(initial) { const key = index++; if (!(key in state)) state[key] = initial; return [state[key], update => { state[key] = typeof update === 'function' ? update(state[key]) : update; }]; },
    useRef(initial) { return refs[refIndex++] ||= { current: initial }; },
  };
  const h = {
    selected,
    render() { active = ctx; index = refIndex = 0; return Select({ id: 'plate-card', value: '', candidates: [], onSelect: value => selected.push(value) }); },
    combo() { return nodes(h.render()).find(node => node.type === 'ErpJobCardSelect').props; },
  };
  return h;
}

test('empty AI suggestions still allow opening ERP dropdown, typing and selecting exact items', async () => {
  const calls = [];
  globalThis.fetch = async url => { calls.push(url); return Response.json(url.includes('cardKey=') ? { card } : { cards: [card], total: 1 }); };
  const h = harness();
  h.combo().onOpen(); await flush();
  assert.ok(calls[0].startsWith('/api/plates/job-cards?search='));
  assert.ok(nodes(h.render()).some(node => node.type === 'option' && node.props.value === card.cardKey));
  h.combo().onQueryChange('001205'); await h.combo().onSearch('001205');
  assert.ok(calls.some(url => url.includes('search=001205')));
  // The combobox clears query before notifying selection.
  h.combo().onQueryChange(''); h.combo().onChange({ target: { value: card.cardKey } }); await flush();
  assert.deepEqual(h.selected, [card]);
  assert.equal(h.combo().loading, false);
});

test('late search results do not overwrite a newer query, and failed reads are retryable', async () => {
  let finish;
  globalThis.fetch = () => new Promise(resolve => { finish = resolve; });
  const h = harness(); const pending = h.combo().onSearch('old');
  h.combo().onQueryChange('new');
  finish(Response.json({ cards: [card], total: 1 })); await pending;
  assert.ok(!nodes(h.render()).some(node => node.type === 'option' && node.props.value === card.cardKey));
  globalThis.fetch = async () => Response.json({ error: 'ERP unavailable' }, { status: 503 });
  await h.combo().onSearch('new');
  assert.ok(nodes(h.render()).some(node => node.props?.role === 'status' && node.props.children === 'ERP unavailable'));
  assert.equal(h.combo().loading, false);
  assert.deepEqual(h.selected, []);
});
