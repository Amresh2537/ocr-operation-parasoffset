import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url), { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let state, index, effects, requests, response, saveError, complete;
globalThis.__operationsHooks = {
  useState: initial => { const key = index++; if (!(key in state)) state[key] = initial; return [state[key], value => { state[key] = typeof value === 'function' ? value(state[key]) : value; }]; },
  useEffect: effect => effects.push(effect),
  requestJson: async (url, options) => { requests.push({ url, options }); if (options && saveError) throw Error(saveError); return options ? { saved: true, erpWrites: 0 } : response; },
};
const source = (await readFile(new URL('../src/components/DispatchInvoiceOperations.js', import.meta.url), 'utf8'))
  .replace("import { useEffect, useState } from 'react';", 'const { useEffect, useState } = globalThis.__operationsHooks;')
  .replace("import { requestJson } from '@/lib/client-request.mjs';", 'const { requestJson } = globalThis.__operationsHooks;');
const compiled = await transform(source, { filename: 'Operations.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true },
  transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Panel = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
after(() => { delete globalThis.__operationsHooks; });
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join(' ') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
function setup({ editable = true, completionError = false } = {}) {
  state = []; effects = []; requests = []; index = 0; complete = 0; saveError = '';
  response = { editable, token: 'a'.repeat(64), items: [
    { id: 'item1', title: 'VPKO8551', job: '1579', serial: '3023', quantity: 5000, amount: '1900' },
    { id: 'item2', title: 'VPKO6191', job: '1733', serial: '3283', quantity: 4000, amount: '1520' },
  ], charges: [{ id: 'bundle', itemName: 'Bundle', quantity: 21, amount: '126', shares: [] }] };
  const render = () => { index = 0; effects = []; return Panel({ row: { id: 'source', version: 1, voucherTypeName: 'GST SALE' }, onComplete: async () => { complete++; if (completionError) throw Error('Refresh unavailable'); } }); };
  const button = label => nodes(render()).find(node => node.type === 'button' && text(node) === label);
  const open = async () => { button('Quantity once + operations billing').props.onClick(); render(); effects[0](); await new Promise(resolve => setImmediate(resolve)); };
  const set = (job, value) => nodes(render()).find(node => node.type === 'input' && node.props['aria-label']?.includes(`JC ${job}`)).props.onChange({ target: { value } });
  return { render, button, open, set };
}

test('the panel allocates shared money to JOBs and saves no quantity or ERP request', async () => {
  const app = setup();
  assert.equal(requests.length, 0, 'collapsed panel does not fetch');
  await app.open();
  assert.match(text(app.render()), /Goods quantity counted once:\s+9000/);
  assert.match(text(app.render()), /Total invoice value excluding GST:\s+₹3546.00/);
  assert.equal(app.button('Save quantity-once billing').props.disabled, true);
  app.set('1579', '70.00'); app.set('1733', '55.99');
  assert.equal(app.button('Save quantity-once billing').props.disabled, true);
  app.set('1733', '56.00');
  assert.equal(app.button('Save quantity-once billing').props.disabled, false);
  await app.button('Save quantity-once billing').props.onClick();
  const save = requests.find(request => request.options);
  assert.equal(save.url, '/api/dispatch/lines/source/operations');
  assert.deepEqual(JSON.parse(save.options.body), { token: 'a'.repeat(64), note: '',
    roles: [{ lineId: 'item1', role: 'physical_item' }, { lineId: 'item2', role: 'physical_item' }, { lineId: 'bundle', role: 'charge_only' }],
    allocations: [{ chargeId: 'bundle', shares: [{ lineId: 'item1', amount: '70.00' }, { lineId: 'item2', amount: '56.00' }] }] });
  assert.equal(complete, 1);
  assert.match(text(app.render()), /Billing setup saved/);
});

test('already posted invoices offer a read-only breakdown instead of a billing save', async () => {
  const app = setup({ editable: false }); await app.open();
  assert.equal(app.button('Save quantity-once billing'), undefined);
  assert.match(text(app.render()), /existing-entry correction flow/);
  assert.ok(nodes(app.render()).filter(node => node.type === 'input').every(node => node.props.disabled));
});

test('a stale-source save error retains the draft and provides an explicit reload', async () => {
  const app = setup(); await app.open(); app.set('1579', '70'); app.set('1733', '56');
  saveError = 'Invoice source or allocation changed.';
  await app.button('Save quantity-once billing').props.onClick();
  assert.match(text(app.render()), /Invoice source or allocation changed/);
  assert.equal(nodes(app.render()).find(node => node.type === 'input' && node.props['aria-label']?.includes('JC 1579')).props.value, '70');
  assert.ok(app.button('Reload operations'));
  assert.equal(complete, 0);
});

test('unchecking a custom operation counts only the selected goods line and allocates its value', async () => {
  const app = setup();
  response.items[1].job = '1579'; response.items[1].serial = '3023'; response.items[1].canCountQuantity = true;
  await app.open();
  const checkbox = nodes(app.render()).find(node => node.type === 'input' && node.props['aria-label']?.startsWith('Count goods quantity from VPKO6191'));
  checkbox.props.onChange({ target: { checked: false } });
  assert.match(text(app.render()), /Goods quantity counted once:\s+5000/);
  assert.equal(app.button('Save quantity-once billing').props.disabled, false);
  await app.button('Save quantity-once billing').props.onClick();
  const payload = JSON.parse(requests.find(request => request.options).options.body);
  assert.equal(payload.roles.find(row => row.lineId === 'item2').role, 'charge_only');
  assert.deepEqual(payload.allocations.find(row => row.chargeId === 'item2').shares, [{ lineId: 'item1', amount: '1520' }]);
});

test('restoring the last custom operation to goods keeps Save available with no charge lines', async () => {
  const app = setup(); response.charges = [];
  await app.open();
  const choice = () => nodes(app.render()).find(node => node.type === 'input' && node.props['aria-label']?.startsWith('Count goods quantity from VPKO6191'));
  choice().props.onChange({ target: { checked: false } });
  assert.match(text(app.render()), /Goods quantity counted once:\s+5000/);
  choice().props.onChange({ target: { checked: true } });
  assert.match(text(app.render()), /Goods quantity counted once:\s+9000/);
  assert.equal(app.button('Save quantity-once billing').props.disabled, false);
  await app.button('Save quantity-once billing').props.onClick();
  assert.deepEqual(JSON.parse(requests.find(request => request.options).options.body).allocations, []);
});

test('a refresh failure after a successful save reports saved status and does not leave an old save form active', async () => {
  const app = setup({ completionError: true }); await app.open();
  app.set('1579', '70'); app.set('1733', '56');
  await app.button('Save quantity-once billing').props.onClick();
  assert.match(text(app.render()), /Billing setup saved/);
  assert.match(text(app.render()), /entry view could not refresh/);
  assert.equal(app.button('Save quantity-once billing'), undefined);
  assert.equal(requests.filter(request => request.options).length, 1);
  assert.ok(app.button('Reload operations'));
});
