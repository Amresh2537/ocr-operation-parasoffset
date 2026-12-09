import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let active;
globalThis.__amendmentHooks = { useState: initial => active(initial), useEffect: () => {} };
const source = (await readFile(new URL('../src/components/DispatchAmendment.js', import.meta.url), 'utf8'))
  .replace("import { useEffect, useState } from 'react';", 'const { useEffect, useState } = globalThis.__amendmentHooks;')
  .replace("'@/lib/client-request.mjs'", JSON.stringify(new URL('../src/lib/client-request.mjs', import.meta.url).href));
const compiled = await transform(source, { filename: 'DispatchAmendment.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Amendment = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; delete globalThis.__amendmentHooks; });
function setup({ uncertain = false, enabled = true } = {}) {
  let index = 0;
  const state = [], requests = [];
  const preview = { version: 4, verificationRequired: uncertain, canApprove: !uncertain, token: 'a'.repeat(64), transactionId: 44, challanNo: 'CH1', changes: [{ field: 'dispatchQty', label: 'Quantity', before: '100', after: '120' }], reasons: uncertain ? ['Verify the earlier update attempt before approving another update.'] : [] };
  active = initial => { const key = index++; if (!(key in state)) state[key] = key === 0 ? preview : initial; return [state[key], value => { state[key] = typeof value === 'function' ? value(state[key]) : value; }]; };
  const render = () => { index = 0; return Amendment({ row: { id: 'line1', version: 3 }, writesEnabled: enabled, onComplete: async () => {} }); };
  globalThis.fetch = async (url, options) => { requests.push({ url, body: JSON.parse(options.body) }); return Response.json({ state: 'POSTED', amendmentStatus: 'VERIFIED' }); };
  const button = name => nodes(render()).find(node => node.type === 'button' && text(node) === name);
  return { render, button, requests };
}
test('approval screen compares values and requires both explicit confirmation and a note', async () => {
  const app = setup();
  assert.match(text(app.render()), /Previous ERP value/);
  assert.match(text(app.render()), /100120/);
  assert.equal(app.button('Approve & update existing entry').props.disabled, true);
  nodes(app.render()).find(node => node.type === 'textarea').props.onChange({ target: { value: 'Reviewed revised voucher' } });
  assert.equal(app.button('Approve & update existing entry').props.disabled, true);
  nodes(app.render()).find(node => node.type === 'input').props.onChange({ target: { checked: true } });
  assert.equal(app.button('Approve & update existing entry').props.disabled, false);
  await app.button('Approve & update existing entry').props.onClick();
  assert.deepEqual(app.requests[0].body, { action: 'approve', version: 4, token: 'a'.repeat(64), approved: true, note: 'Reviewed revised voucher' });
});
test('uncertain amendments expose verification instead of another approval', async () => {
  const app = setup({ uncertain: true });
  assert.equal(app.button('Approve & update existing entry'), undefined);
  assert.equal(app.button('Recheck existing ERP entry'), undefined);
  await app.button('Verify previous update').props.onClick();
  assert.deepEqual(app.requests[0].body, { action: 'verify', version: 4 });
});

test('existing ERP recheck is available with ERP writes disabled and sends no approval', async () => {
  const app = setup({ enabled: false });
  assert.equal(app.button('Recheck existing ERP entry').props.disabled, false);
  await app.button('Recheck existing ERP entry').props.onClick();
  assert.deepEqual(app.requests[0].body, { action: 'recheck', version: 4 });
});
