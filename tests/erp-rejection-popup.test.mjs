import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let active;
globalThis.__rejectionPopupHooks = { useState: initial => active.useState(initial), useEffect: () => {} };
const source = readFileSync(new URL('src/components/ErpRejectionPopup.js', root), 'utf8').replace("import { useEffect, useState } from 'react';", 'const { useEffect, useState } = globalThis.__rejectionPopupHooks;').replace(/from '(@\/[^']+)'/g, (_, path) => `from '${new URL(`src/${path.slice(2)}`, root)}'`);
const transformed = await transform(source, { filename: 'ErpRejectionPopup.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const compiled = transformed.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const { default: Popup } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; });
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const row = { id: '507f1f77bcf86cd799439011', status: 'ERP_REJECTED', attemptId: 'rejected-attempt', httpCode: 422, fileName: 'printing.pdf', page: 7, sourceRow: 'Row 3', jobNumber: 1182, jobCardNumber: 1182, jobCardKey: 'jc1182', jobName: 'Example Book', processType: 'PRINTING', sourceMachineName: 'Printing', selectedOperationId: 10, actualMachineId: 7, quantity: 10, workDate: '2026-10-05', shift: 'Day', submissionError: { reasonCode: 'qty_over_pending', validatorReason: 'SQL SECRET quantity over pending' } };
function harness(changes = {}) {
  const state = []; let index = 0, done = null;
  const context = { useState(initial) { const key = index++; if (!(key in state)) state[key] = typeof initial === 'function' ? initial() : initial; return [state[key], update => { state[key] = typeof update === 'function' ? update(state[key]) : update; }]; } };
  const h = { render() { active = context; index = 0; return Popup({ row: { ...row, ...changes }, onClose: () => {}, onDone: async result => { done = result; } }); }, get done() { return done; } };
  h.render();
  state[2] = { card: { cardKey: 'jc1182', jobCardNumber: 1182, jobName: 'Example Book', names: ['Example Book'] }, operations: [{ operationId: 10, operationName: 'PRINTING' }], machines: [{ id: 7, name: 'Printing' }] };
  return h;
}
function confirm(h) {
  let tree = h.render();
  nodes(tree).find(node => node.type === 'textarea').props.onChange({ target: { value: 'Checked corrected source quantity' } });
  tree = h.render();
  nodes(tree).filter(node => node.type === 'input' && node.props.type === 'checkbox').at(-1).props.onChange({ target: { checked: true } });
}
const submitButton = h => nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Fix & resubmit');

test('actual rejection popup shows context and fix controls, hides raw ERP error, and resubmits corrected row', async () => {
  const h = harness(); const requests = [];
  globalThis.fetch = async (url, options) => { requests.push({ url, body: JSON.parse(options.body) }); return Response.json({ status: 'SAVED', completionId: 900 }); };
  const html = renderToStaticMarkup(h.render());
  for (const label of ['printing.pdf', 'Page 7', 'Row 3', 'Quantity', 'ERP JC', 'Operation', 'Machine', 'Leave pending', 'Fix &amp; resubmit']) assert.ok(html.includes(label), label);
  assert.ok(!html.includes('SQL SECRET'));
  assert.equal(submitButton(h).props.disabled, true);
  nodes(h.render()).find(node => node.type === 'input' && node.props.type === 'number').props.onChange({ target: { value: '5' } });
  confirm(h);
  assert.equal(submitButton(h).props.disabled, false);
  await submitButton(h).props.onClick();
  assert.equal(requests[0].body.review.quantity, 5);
  assert.equal(requests[0].body.confirmed, true);
  assert.equal(requests[0].body.rejectionAttemptId, 'rejected-attempt');
  assert.equal(h.done.completionId, 900);
});

test('popup fresh excess requires checkbox and remark before sending the row-specific override flag', async () => {
  const h = harness(); const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    return requests.length === 1 ? Response.json({ error: 'Approve excess', requiresConfirmation: true, warningConfirmationToken: 'fresh-row-token', overQuantity: { completedQty: 10, pendingQty: 0, excessQty: 10 }, warnings: ['Qty 10, pending 0, excess 10'] }, { status: 409 }) : Response.json({ status: 'SAVED', completionId: 901 });
  };
  confirm(h); await submitButton(h).props.onClick();
  assert.equal(submitButton(h).props.disabled, true);
  assert.ok(renderToStaticMarkup(h.render()).includes('Qty 10, pending 0, excess 10'));
  nodes(h.render()).find(node => node.type === 'input' && node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  assert.equal(submitButton(h).props.disabled, false);
  await submitButton(h).props.onClick();
  assert.ok(requests[1].url.endsWith('/save'));
  assert.equal(requests[1].body.overQuantityOverride, true);
  assert.equal(requests[1].body.warningConfirmationToken, 'fresh-row-token');
  assert.equal(requests[1].body.resolutionRemark, 'Checked corrected source quantity');
});

test('uncertain popup offers Verify ERP and never renders a resubmit action', () => {
  const h = harness({ status: 'VERIFICATION_REQUIRED' });
  const html = renderToStaticMarkup(h.render());
  assert.ok(html.includes('Needs Verify')); assert.ok(html.includes('Verify ERP'));
  assert.ok(!html.includes('Fix &amp; resubmit')); assert.ok(!html.includes('Retry current values'));
});
