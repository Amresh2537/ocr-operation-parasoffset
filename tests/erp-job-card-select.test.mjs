import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createElement } from 'react';

const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let active;
globalThis.__erpSelectHooks = {
 useState: initial => active.useState(initial),
 useRef: initial => active.useRef(initial),
 useEffect: (callback, deps) => active.useEffect(callback, deps),
};
after(() => delete globalThis.__erpSelectHooks);
const source = readFileSync(new URL('../src/components/ErpJobCardSelect.js', import.meta.url), 'utf8')
 .replace('import { Children, useEffect, useRef, useState } from "react";', `import { Children } from '${pathToFileURL(require.resolve('react')).href}'; const {useState,useRef,useEffect}=globalThis.__erpSelectHooks;`);
const transformed = await transform(source, { filename: 'ErpJobCardSelect.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const compiled = transformed.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Select = (await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)).default;
const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const children = [
 createElement('option', { key: '', value: '' }, 'Select Job Card'),
 createElement('option', { key: 'suggested', value: '__suggested__', disabled: true }, 'JC 1205 · Suggested — choose below to confirm'),
 createElement('option', { key: 'a', value: '1205:2026' }, 'JC 1205 · FY 2026-27 · Innovative · Sig 6'),
 createElement('option', { key: 'b', value: '1205:2025' }, 'JC 1205 · FY 2025-26 · Innovative · Sig 10'),
 createElement('option', { key: 'c', value: '1118:2026' }, 'JC 1118 · FY 2026-27 · La Coppera · Bottle Box'),
];
function harness(extra = {}) {
 const state = [], refs = [], effects = [], searches = [], selections = [];
 let index, refIndex, effectIndex, pending;
 const props = { id: 'erp-jc', value: '__suggested__', query: '', children, searchEnabled: true, loading: false,
  onQueryChange: query => { props.query = query; }, onSearch: query => searches.push(query),
  onChange: event => { props.value = event.target.value; selections.push(event.target.value); }, ...extra };
 const context = {
  useState(initial) { const key = index++; if (!(key in state)) state[key] = initial; return [state[key], update => { state[key] = typeof update === 'function' ? update(state[key]) : update; }]; },
  useRef(initial) { return refs[refIndex++] ||= { current: initial }; },
  useEffect(callback, deps) { const key = effectIndex++, old = effects[key]; if (!old || deps.some((value, i) => !Object.is(value, old.deps[i]))) pending.push(() => { old?.cleanup?.(); effects[key] = { deps, cleanup: callback() }; }); },
 };
 const h = { props, searches, selections,
  render() { active = context; index = refIndex = effectIndex = 0; pending = []; const tree = Select(props); pending.forEach(run => run()); return tree; },
  input() { return nodes(h.render()).find(node => node.type === 'input'); },
  options() { return nodes(h.render()).filter(node => node.props.role === 'option'); },
  key(key) { h.input().props.onKeyDown({ key, preventDefault() {} }); },
  type(value) { h.input().props.onChange({ target: { value } }); h.render(); },
  dispose() { effects.forEach(effect => effect?.cleanup?.()); },
 };
 return h;
}

test('one field supports both dropdown choices and debounced ERP search without selecting automatically', t => {
 t.mock.timers.enable({ apis: ['setTimeout'] });
 const h = harness();
 assert.equal(nodes(h.render()).filter(node => node.type === 'input').length, 1);
 assert.equal(h.input().props.role, 'combobox');
 assert.match(h.input().props.value, /JC 1205.*Suggested/);
 h.input().props.onFocus();
 assert.equal(h.options().length, 3);
 assert.equal(h.options().filter(node => node.props['aria-selected']).length, 0);
 h.type('1'); t.mock.timers.tick(200); h.type('1205'); t.mock.timers.tick(399);
 assert.deepEqual(h.searches, []);
 t.mock.timers.tick(1);
 assert.deepEqual(h.searches, ['1205']);
 assert.equal(h.options().length, 2, 'Both financial years stay distinct');
 assert.deepEqual(h.selections, []);
 h.key('ArrowDown'); h.key('ArrowDown'); h.key('Enter');
 assert.deepEqual(h.selections, ['1205:2025']);
 assert.match(h.input().props.value, /FY 2025-26/);
 assert.equal(h.input().props['aria-expanded'], false);
 h.dispose();
});

test('Enter searches ERP immediately; mouse choice cancels a pending search', t => {
 t.mock.timers.enable({ apis: ['setTimeout'] });
 const h = harness(); h.type('Bottle'); h.key('Enter');
 assert.deepEqual(h.searches, ['Bottle']);
 t.mock.timers.tick(400);
 assert.deepEqual(h.searches, ['Bottle'], 'Enter does not also trigger the scheduled request');
 h.type('1118'); h.options()[0].props.onClick(); h.render();
 t.mock.timers.tick(400);
 assert.deepEqual(h.selections, ['1118:2026']);
 assert.deepEqual(h.searches, ['Bottle']);
 h.dispose();
});

test('Escape, blur, external selection and unmount cancel queued ERP lookups', t => {
 t.mock.timers.enable({ apis: ['setTimeout'] });
 const h = harness(); h.type('1205'); h.key('Escape'); t.mock.timers.tick(400);
 assert.deepEqual(h.searches, []);
 h.type('1118'); h.render().props.onBlur({ currentTarget: { contains: () => false }, relatedTarget: null }); t.mock.timers.tick(400);
 assert.deepEqual(h.searches, []);
 h.type('Bottle'); h.props.query = ''; h.props.value = '1118:2026'; h.render(); t.mock.timers.tick(400);
 assert.deepEqual(h.searches, []);
 h.type('1205'); h.dispose(); t.mock.timers.tick(400);
 assert.deepEqual(h.searches, []);
 assert.deepEqual(h.selections, []);
});

test('offline dropdown still allows an explicit choice without requesting ERP', t => {
 t.mock.timers.enable({ apis: ['setTimeout'] });
 const h = harness({ searchEnabled: false }); h.type('1118'); h.key('Enter'); t.mock.timers.tick(400);
 assert.deepEqual(h.searches, []);
 h.key('ArrowDown'); h.key('Enter');
 assert.deepEqual(h.selections, ['1118:2026']);
 h.dispose();
});

test('JC prefixes and leading zeros keep ERP results selectable; manual search has a visible button', t => {
 t.mock.timers.enable({ apis: ['setTimeout'] });
 const h = harness();
 for (const query of ['JC 1205', 'JC1205', '001205', 'JC-001205']) {
  h.type(query);
  assert.equal(h.options().length, 2, query);
 }
 const search = nodes(h.render()).find(node => node.type === 'button' && node.props.children === 'Search ERP by job number / name');
 assert.equal(search.props.disabled, false);
 search.props.onClick();
 assert.deepEqual(h.searches, ['JC-001205']);
 h.options()[0].props.onClick();
 assert.deepEqual(h.selections, ['1205:2026']);
 h.dispose();
});

test('ERP production job numbers and references remain selectable even when absent from the label', t => {
 t.mock.timers.enable({ apis: ['setTimeout'] });
 const h = harness({ children: [createElement('option', { value: 'jc', 'data-search-text': '9876 REF-441' }, 'JC 1205 · Book')] });
 h.type('009876'); assert.equal(h.options().length, 1);
 h.type('REF-441'); assert.equal(h.options().length, 1);
 h.dispose();
});
