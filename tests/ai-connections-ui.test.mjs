import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let active;
globalThis.__aiUi = {
  useState: initial => active.useState(initial), useCallback: callback => callback, useEffect: () => {},
};
after(() => { delete globalThis.__aiUi; });
const source = readFileSync(new URL('../src/components/AiConnections.js', import.meta.url), 'utf8')
  .replace("import { useCallback, useEffect, useState } from 'react';", 'const { useCallback, useEffect, useState } = globalThis.__aiUi;')
  .replace("'../lib/ai-model-options.mjs'", JSON.stringify(new URL('../src/lib/ai-model-options.mjs', import.meta.url).href));
const compiled = await transform(source, { filename: 'AiConnections.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Connections = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);

function harness({ isAdmin = true } = {}) {
  const ai = { activeProvider: 'openai', connections: {
    openai: { enabled: false, model: '', models: [] }, anthropic: { enabled: true, model: '', models: [] },
  } };
  const state = [ai], calls = []; let index = 0;
  const ctx = { useState(initial) { const slot = index++; if (!(slot in state)) state[slot] = initial; return [state[slot], value => { state[slot] = typeof value === 'function' ? value(state[slot]) : value; }]; } };
  const props = { isAdmin, onChanged: () => new Promise(() => {}), call: async (url, options) => {
    calls.push({ url, body: options?.body ? JSON.parse(options.body) : null });
    return { ai: { ...ai, activeProvider: 'anthropic', model: 'claude-haiku-5-5' }, message: 'Saved' };
  } };
  const render = () => { active = ctx; index = 0; return nodes(Connections(props)); };
  return { render, calls };
}
test('displayed default Haiku activates with its actual ID and unlocks without waiting for dashboard refresh', async () => {
  const h = harness();
  const select = h.render().find(node => node.type === 'select' && node.props.value === 'claude-haiku-5-5');
  assert.equal(select.props.disabled, false);
  assert.equal(nodes(select).find(node => node.type === 'option' && node.props.value === 'claude-haiku-5-5').props.disabled, false);
  const buttons = h.render().filter(node => node.type === 'button' && text(node) === 'Activate model');
  assert.equal(buttons[1].props.disabled, false);
  await buttons[1].props.onClick();
  assert.deepEqual(h.calls, [{ url: '/api/ai', body: { action: 'select', provider: 'anthropic', model: 'claude-haiku-5-5' } }]);
  assert.ok(h.render().filter(node => node.type === 'select').every(node => !node.props.disabled));
});
test('model controls remain restricted to administrators', () => {
  assert.ok(harness({ isAdmin: false }).render().filter(node => node.type === 'select').every(node => node.props.disabled));
});
