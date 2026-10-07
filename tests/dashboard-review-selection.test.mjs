import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url), root = new URL('../', import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc'); await loadBindings();
let active;
globalThis.__dashboardSelectionHooks = {
 pathname: () => active.pathname,
 useState: initial => active.useState(initial), useRef: initial => active.useRef(initial), useEffect: (callback, deps) => active.useEffect(callback, deps), useCallback: fn => fn,
};
let source = readFileSync(new URL('src/components/Dashboard.js', root), 'utf8')
 .replace('import { useCallback, useEffect, useRef, useState } from "react";', 'const { useCallback, useEffect, useRef, useState } = globalThis.__dashboardSelectionHooks;')
 .replace('import { useRouter, usePathname } from "next/navigation";', 'const useRouter = () => ({}), usePathname = () => globalThis.__dashboardSelectionHooks.pathname();')
 .replace(/import (\w+) from ["'](?:@\/components\/[^"']+|next\/image)["'];/g, (_, name) => `const ${name} = '${name}';`)
 .replace(/from (["'])(@\/[^"']+)\1/g, (_, quote, path) => {
  let url = new URL(`src/${path.slice(2)}`, root);
  if (!existsSync(url)) url = new URL(`${url.href}.js`);
  return `from '${url.href}'`;
 });
const transformed = await transform(source, { filename: 'Dashboard.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const compiled = transformed.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Dashboard = (await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)).default;
const originalFetch = globalThis.fetch; after(() => { globalThis.fetch = originalFetch; delete globalThis.__dashboardSelectionHooks; });
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const cards = [{ cardKey: 'jc60', jobCardNumber: 60, jobName: 'Smart Scholars', clientName: 'Publisher' }, { cardKey: 'jc61', jobCardNumber: 61, jobName: 'Other Book' }];
const row = { id: 'row', fileName: 'binding (4).pdf', page: 1, jobName: 'Smart Scholars', jobNumber: 60, quantity: 10, processType: 'FOLDING', sourceMachineName: 'FOLDING', workDate: '2026-09-28', rawText: 'Smart Scholars', status: 'PENDING_REVIEW' };
const flush = () => new Promise(resolve => setImmediate(resolve));
function harness(pathname = '/pdf/by-group') {
 const state = [], refs = [], effects = []; let index = 0, refIndex = 0;
 const context = {
  pathname, useEffect(callback, deps) { effects.push({ callback, deps }); },
  useState(initial) { const key = index++; if (!(key in state)) state[key] = typeof initial === 'function' ? initial() : initial; return [state[key], update => { state[key] = typeof update === 'function' ? update(state[key]) : update; }]; },
  useRef(initial) { const key = refIndex++; return refs[key] ||= { current: initial }; },
 };
 return { state, effects, render() { active = context; index = 0; refIndex = 0; effects.length = 0; return Dashboard({ session: { admin: false } }); } };
}
const button = (h, label) => nodes(h.render()).find(node => node.type === 'button' && text(node) === label);
async function open(h) {
 globalThis.fetch = async url => Response.json(url.startsWith('/api/erp/job-cards?') ? { cards, suggestedJobCardKey: 'jc60', jobNameMatchScore: 95, autoSelected: true } : url === '/api/erp/machines' ? { machines: [{ id: 7, name: 'FOLDING' }] } : { card: cards[url.includes('/61/') ? 1 : 0], operations: [{ operationId: url.includes('/61/') ? 4000 : 3183, operationName: 'FOLDING', pendingQty: 100 }], machines: [{ id: 7, name: 'FOLDING' }] });
 const groups = nodes(h.render()).find(node => node.type === 'ErpGroups');
 groups.props.onReview(row); await flush(); await flush();
}
for (const way of ['card', 'dropdown']) test(`${way} selection clears missing-JC error and shares the dropdown state`, async () => {
 const h = harness(); await open(h);
 await button(h, 'Confirm ERP mapping').props.onClick();
 assert.ok(nodes(h.render()).some(node => node.props?.role === 'alert' && text(node).includes('Select an ERP Job Card')));
 const jcDropdown = () => nodes(h.render()).find(node => node.type === 'select' && nodes(node).some(child => child.type === 'option' && child.props.value === 'jc60'));
 assert.equal(jcDropdown().props.value, '');
 if (way === 'card') nodes(h.render()).find(node => node.type === 'button' && text(node).includes('JC 60') && text(node).includes('Suggested — confirm')).props.onClick();
 else jcDropdown().props.onChange({ target: { value: 'jc60' } });
 assert.equal(jcDropdown().props.value, 'jc60');
 assert.equal(nodes(h.render()).filter(node => node.props?.role === 'alert').length, 0);
 await flush();
 assert.ok(nodes(h.render()).some(node => node.type === 'button' && text(node).includes('JC 60') && text(node).includes('Selected')));
});
test('changing JC clears old operation immediately and ignores a late old-card response', async () => {
 const h = harness(); await open(h);
 let resolveOld;
 globalThis.fetch = url => url.includes('/60/') ? new Promise(resolve => { resolveOld = resolve; }) : Promise.resolve(Response.json({ card: cards[1], operations: [{ operationId: 4000, operationName: 'UNRELATED' }], machines: [] }));
 const dropdown = () => nodes(h.render()).find(node => node.type === 'select' && nodes(node).some(child => child.props?.value === 'jc60'));
 dropdown().props.onChange({ target: { value: 'jc60' } });
 dropdown().props.onChange({ target: { value: 'jc61' } });
 assert.equal(nodes(h.render()).find(node => node.type === 'select' && nodes(node).some(child => text(child) === 'Select exact operation')).props.value, '');
 await flush();
 resolveOld(Response.json({ card: cards[0], operations: [{ operationId: 3183, operationName: 'FOLDING' }], machines: [{ id: 7, name: 'FOLDING' }] }));
 await flush();
 assert.equal(dropdown().props.value, 'jc61');
 assert.ok(!nodes(h.render()).some(node => node.type === 'option' && Number(node.props.value) === 3183));
 await button(h, 'Confirm ERP mapping').props.onClick();
 assert.ok(nodes(h.render()).some(node => node.props?.role === 'alert' && text(node) === 'Select ERP operation.'));
});


test('selected JC with no machine reports the machine field in one alert', async () => {
 const h = harness(); await open(h);
 nodes(h.render()).find(node => node.type === 'select' && nodes(node).some(child => child.props?.value === 'jc60')).props.onChange({ target: { value: 'jc60' } });
 await flush();
 const operation = nodes(h.render()).find(node => node.type === 'select' && nodes(node).some(child => child.props?.value === 3183));
 operation.props.onChange({ target: { value: '3183' } });
 const machine = nodes(h.render()).find(node => node.type === 'select' && nodes(node).some(child => text(child) === 'Select machine used'));
 machine.props.onChange({ target: { value: '' } });
 await button(h, 'Confirm ERP mapping').props.onClick();
 const alerts = nodes(h.render()).filter(node => node.props?.role === 'alert');
 assert.equal(alerts.length, 1);
 assert.equal(text(alerts[0]), 'Select machine.');
});


for (const pathname of ['/pdf/by-group', '/pdf/erp-mapping']) test(`refresh on ${pathname} keeps historical warnings closed and explicit Save opens them`, async () => {
 const originalInterval = globalThis.setInterval, originalClear = globalThis.clearInterval;
 let poll;
 globalThis.setInterval = callback => { poll = callback; return 1; };
 globalThis.clearInterval = () => {};
 const waiting = { ...row, jobCardNumber: 306, selectedOperationId: 3183, actualMachineId: 12, reviewed: true, status: 'MATCHED', jobName: 'Penguine Book', processType: 'LAMINATION', fileName: 'post press (2).pdf', saveQueue: { status: 'CONFIRMATION_REQUIRED', jobId: 'old-job' }, pendingSaveWarningToken: 'fresh-bound-token', pendingSaveWarnings: ['Quantity exceeds pending'], overQuantity: { completedQty: 4750, pendingQty: 20, excessQty: 4730 } };
 const snapshot = { results: [{ id: row.id, jobId: 'old-job', status: 'CONFIRMATION_REQUIRED' }], entries: [waiting], batches: [], active: 0 };
 const calls = [];
 globalThis.fetch = async (url, options) => { calls.push({ url, method: options?.method }); return Response.json(url === '/api/entries/save-queue' ? snapshot : url.startsWith('/api/imports') ? { configured: { erpLoggedIn: true, pdfWriteMode: 'live' }, entries: [waiting], files: [], skills: {}, stats: {} } : { row: waiting }); };
 try {
  // Two independent mounts model a browser reload, with all notification refs reset.
  for (let reload = 0; reload < 2; reload++) {
   const h = harness(pathname); h.render();
   h.state[0] = { ...h.state[0], configured: { erpLoggedIn: true, pdfWriteMode: 'live' }, entries: [waiting] };
   h.render();
   const effect = h.effects.find(value => value.deps?.[2] === 'live');
   const cleanup = effect.callback(); await flush();
   await poll();
   assert.ok(!nodes(h.render()).some(node => node.type === 'IssuePopup'));
   assert.equal(calls.filter(call => call.url.includes('rowId=')).length, 0);
   assert.equal(calls.filter(call => call.method === 'POST').length, 0);
   if (pathname === '/pdf/erp-mapping' && reload === 1) {
    await button(h, 'Save to ERP').props.onClick();
    const popup = nodes(h.render()).find(node => node.type === 'IssuePopup');
    assert.equal(popup.props.row.id, waiting.id);
    assert.equal(popup.props.sharedConfirmation, true);
    assert.ok(popup.props.issues.some(issue => issue.code === 'qty_over_pending'));
    popup.props.onClose();
    await poll();
    assert.ok(!nodes(h.render()).some(node => node.type === 'IssuePopup'));
   }
   cleanup();
  }
 } finally { globalThis.setInterval = originalInterval; globalThis.clearInterval = originalClear; }
});

test('a new warning during an active session still opens confirmation without saving automatically', async () => {
 const originalInterval = globalThis.setInterval, originalClear = globalThis.clearInterval;
 let poll;
 globalThis.setInterval = callback => { poll = callback; return 1; };
 globalThis.clearInterval = () => {};
 let snapshot = { results: [], entries: [], batches: [], active: 1 };
 const waiting = { ...row, pendingSaveWarningToken: 'token', pendingSaveWarnings: ['Check ERP pending'] };
 const calls = [];
 globalThis.fetch = async (url, options) => { calls.push({ url, method: options?.method }); return Response.json(url === '/api/entries/save-queue' ? snapshot : url.startsWith('/api/imports') ? { configured: { erpLoggedIn: true, pdfWriteMode: 'live' }, entries: [waiting], files: [], skills: {}, stats: {} } : { row: waiting }); };
 try {
  const h = harness(); h.render();
  h.state[0] = { ...h.state[0], configured: { erpLoggedIn: true, pdfWriteMode: 'live' } };
  h.render();
  const cleanup = h.effects.find(value => value.deps?.[2] === 'live').callback(); await flush();
  snapshot = { ...snapshot, active: 0, results: [{ id: row.id, jobId: 'new-job', status: 'CONFIRMATION_REQUIRED' }] };
  await poll();
  assert.ok(nodes(h.render()).some(node => node.type === 'IssuePopup' && node.props.sharedConfirmation));
  assert.ok(calls.filter(call => call.method === 'POST').every(call => call.url === '/api/entries/save-queue'));
  cleanup();
 } finally { globalThis.setInterval = originalInterval; globalThis.clearInterval = originalClear; }
});
