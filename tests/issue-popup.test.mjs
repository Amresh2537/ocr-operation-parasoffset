import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { issue, warningIssues } from '../src/lib/review-issues.mjs';
const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let active;
// Exercise the actual JSX and handlers with deterministic hook state. No DOM,
// browser, credentials, environment file or network is involved.
globalThis.__issuePopupTestHooks = {
 useState: value => active.useState(value), useRef: () => ({ current: null }), useEffect: () => {},
};
let source = readFileSync(new URL('src/components/IssuePopup.js', root), 'utf8')
 .replace("import { useEffect, useRef, useState } from 'react';", 'const { useEffect, useRef, useState } = globalThis.__issuePopupTestHooks;')
 .replace(/from '(@\/[^']+)'/g, (_, path) => `from '${new URL(`src/${path.slice(2)}`, root)}'`);
const transformed = await transform(source, { filename: 'IssuePopup.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const compiled = transformed.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const { default: IssuePopup } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);
const row = { fileName: 'binding.pdf', page: 2, jobName: 'Box', clientName: 'Party', jobNumber: 1, jobCardNumber: 2, processType: 'LAMINATION', selectedOperationId: 3, actualMachineId: 12, sourceMachineName: 'AUTO LAMINATION', quantity: 10, workDate: new Date().toISOString().slice(0,10), shift: 'Day' };
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
function harness(extra = {}) {
 const state = []; let index = 0;
 const props = { row: { ...row }, issues: [issue('date_odd','Check date','Confirm date','CONFIRM')], onClose: () => {}, onSubmit: async () => {}, ...extra };
 const context = { useState(initial) { const key = index++; if (!(key in state)) state[key] = initial; return [state[key], update => { state[key] = typeof update === 'function' ? update(state[key]) : update; }]; } };
 return { props, render() { active = context; index = 0; return IssuePopup(props); }, change(key,value) { props.row = { ...props.row, [key]: value }; } };
}
for (const code of ['job_no_missing','job_identity_conflict','qty_over_pending','operation_missing','machine_missing','duplicate','shift_defaulted','date_missing','date_future','date_odd','needs_verify','unknown_error']) {
 test(`actual popup renders ${code}, severity, reason code and all row context`, () => {
  const h = harness({ issues: [issue(code, `Title ${code}`, 'Simple reason', code === 'shift_defaulted' ? 'INFO' : 'BLOCK')] });
  const html = renderToStaticMarkup(h.render());
  for (const value of ['Title '+code, 'Simple reason', code, 'binding.pdf', 'Box', 'Party', 'Selected JC', 'Operation', 'Machine', 'Qty', 'Cancel / Leave pending', 'Copy details']) assert.ok(html.includes(value), value);
  assert.ok(html.includes('role="dialog"'));
  if (code === 'duplicate') { assert.ok(html.includes('Completion ID')); assert.ok(!html.includes('Confirm resolutions')); }
  if (code === 'needs_verify') { assert.ok(html.includes('Verify ERP')); assert.ok(!html.includes('Confirm resolutions')); }
 });
}
test('by-name low score extra warning, manual JC dropdown, and AUTO #12 machine constraint', () => {
 const h = harness({ issues: [issue('job_no_missing','Missing','Choose by name','BLOCK',{nameScore:59}), issue('machine_missing','Machine','Choose machine')], machines:[{id:12,name:'AUTO LAMINATION'},{id:48,name:'MANUAL LAMINATION'},{id:7,name:'Printing'}] });
 const action = nodes(h.render()).find(node => node.type === 'select' && nodes(node).some(child => child.props?.value === 'confirm_by_name'));
 action.props.onChange({target:{value:'confirm_by_name'}});
 const html = renderToStaticMarkup(h.render());
 assert.ok(html.includes('below 60%')); assert.ok(html.includes('Choose JC manually'));
 assert.ok(html.includes('AUTO LAMINATION (#12)')); assert.ok(!html.includes('MANUAL LAMINATION')); assert.ok(!html.includes('Printing (#7)'));
});
test('checklist requires each remark/confirmation, edits invalidate checks, async spinner and friendly retry', async () => {
 let rejectAction;
 const h = harness({ issues:[issue('date_odd','Date','Check date','CONFIRM'), issue('qty_over_pending','Quantity','Qty 10, pending 5, excess 5','CONFIRM')], onSubmit: () => new Promise((_, reject) => { rejectAction = reject; }) });
 let tree = h.render();
 assert.equal(nodes(tree).filter(node => node.type === 'li').length, 2);
 const textareas = nodes(tree).filter(node => node.type === 'textarea');
 for (const control of textareas) control.props.onChange({target:{value:'Original source verified'}});
 tree = h.render();
 const checks = nodes(tree).filter(node => node.type === 'input' && node.props.type === 'checkbox');
 for (const control of checks) control.props.onChange({target:{checked:true}});
 tree = h.render();
 let submit = nodes(tree).find(node => node.type === 'button' && text(node) === 'Confirm resolutions');
 assert.equal(submit.props.disabled, false);
 h.change('quantity',11);
 assert.equal(nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Confirm resolutions').props.disabled,true);
 tree = h.render();
 for (const control of nodes(tree).filter(node => node.type === 'input' && node.props.type === 'checkbox')) control.props.onChange({target:{checked:true}});
 submit = nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Confirm resolutions');
 const pending = submit.props.onClick();
 assert.ok(renderToStaticMarkup(h.render()).includes('Working…'));
 rejectAction(Error('SECRET raw upstream detail'));
 await pending;
 const html = renderToStaticMarkup(h.render());
 assert.ok(html.includes('Retry')); assert.ok(html.includes('Check your connection')); assert.ok(!html.includes('SECRET'));
});

test('save confirmation uses one note and one confirmation for all warnings, with an explicit excess override', async () => {
 let submitted;
 const h = harness({ sharedConfirmation: true, issues: [
  issue('qty_over_pending', 'Quantity exceeds pending', 'Qty 10, pending 5, excess 5', 'CONFIRM'),
  ...warningIssues(['Qty 10, ERP pending 5, excess 5', 'Source quantity was increased']),
 ], onSubmit: async values => { submitted = values; } });
 let tree = h.render();
 assert.equal(nodes(tree).filter(node => node.type === 'textarea').length, 1);
 assert.equal(nodes(tree).filter(node => node.type === 'li').length, 2);
 const submit = () => nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Confirm & save to ERP');
 nodes(tree).find(node => node.type === 'textarea').props.onChange({ target: { value: 'Original PDF checked carefully' } });
 tree = h.render();
 const checkboxes = nodes(tree).filter(node => node.type === 'input' && node.props.type === 'checkbox');
 checkboxes[1].props.onChange({ target: { checked: true } });
 assert.equal(submit().props.disabled, true);
 checkboxes[0].props.onChange({ target: { checked: true } });
 assert.equal(submit().props.disabled, false);
 await submit().props.onClick();
 assert.equal(submitted.length, 3);
 assert.ok(submitted.every(value => value.confirmed && value.override && value.remark === 'Original PDF checked carefully'));
 h.change('quantity', 11);
 assert.equal(submit().props.disabled, true);
 nodes(h.render()).find(node => node.type === 'textarea').props.onChange({ target: { value: 'Changed PDF checked carefully' } });
 assert.equal(submit().props.disabled, true);
});
