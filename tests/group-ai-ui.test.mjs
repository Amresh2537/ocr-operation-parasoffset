import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
const require = createRequire(import.meta.url), root = new URL('../', import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc'); await loadBindings();
let active;
globalThis.__groupAiUiHooks = { useState: initial => active.useState(initial), useEffect: (callback, deps) => active.useEffect?.(callback, deps) };
async function component(path) {
  const source = readFileSync(new URL(path, root), 'utf8').replace("import { useEffect, useState } from 'react';", 'const { useEffect, useState } = globalThis.__groupAiUiHooks;').replace("from 'react'", `from '${pathToFileURL(require.resolve('react')).href}'`).replace("import SectionTotal from './SectionTotal';", 'const SectionTotal = globalThis.__sectionTotalUi;').replace(/from '(@\/[^']+)'/g, (_, path) => `from '${new URL(`src/${path.slice(2)}`, root)}'`);
  const result = await transform(source, { filename: 'group-ai.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
  const compiled = result.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
  return (await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)).default;
}
const Panel = await component('src/components/GroupAiSuggestions.js');
globalThis.__sectionTotalUi = await component('src/components/SectionTotal.js');
const Review = await component('src/components/GroupReview.js');
const originalFetch = globalThis.fetch; after(() => { globalThis.fetch = originalFetch; });
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
function harness(Component, props, runEffects = false) {
  const state = [], effects = []; let index = 0, effectIndex = 0, pending;
  const context = { useState(initial) { const key = index++; if (!(key in state)) state[key] = typeof initial === 'function' ? initial() : initial; return [state[key], update => { state[key] = typeof update === 'function' ? update(state[key]) : update; }]; },
    useEffect(callback, deps) { if (!runEffects) return; const key = effectIndex++, previous = effects[key];
      if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) pending.push(() => {
        previous?.cleanup?.(); effects[key] = { deps, cleanup: callback() };
      });
    } };
  return { state, props, render() { active = context; index = 0; effectIndex = 0; pending = []; const tree = Component(props); pending.forEach(run => run()); return tree; },
    dispose() { effects.forEach(effect => effect?.cleanup?.()); } };
}
const config = { enabled: true, threshold: 95, dailyLimit: 20, cacheHours: 24 };
test('AI off and an open editor prevent paid UI calls; unavailable AI leaves manual review usable', async () => {
  const h = harness(Panel, { groupKey: 'group', editing: false, onSuggestions: () => { throw Error('Must not apply'); } });
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({ status: 'UNAVAILABLE', message: 'Continue manual ERP review' }); };
  h.render(); h.state[0] = { config, admin: false };
  nodes(h.render()).find(node => node.type === 'input' && node.props.type === 'checkbox').props.onChange({ target: { checked: false } });
  let button = nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Get AI suggestions');
  assert.equal(button.props.disabled, true); await button.props.onClick(); assert.equal(calls, 0);
  nodes(h.render()).find(node => node.type === 'input' && node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  h.props.editing = true;
  button = nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Get AI suggestions'); await button.props.onClick(); assert.equal(calls, 0);
  h.props.editing = false; await nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Get AI suggestions').props.onClick();
  assert.equal(calls, 1); assert.ok(renderToStaticMarkup(h.render()).includes('Continue manual ERP review'));
});

test('every displayed suggestion has confidence/reason/AI label; use suggestion is a review prefill only', async () => {
  const applied = []; const h = harness(Panel, { groupKey: 'group', editing: false, onSuggestions: value => applied.push(value) });
  h.render(); h.state[0] = { config, admin: false };
  globalThis.fetch = async () => Response.json({ status: 'READY', cacheKey: 'cached', cached: true, jobCards: [{ cardKey: 'jc1182', jobCardNumber: 1182, name: 'Clinical Cases', clientName: 'Publisher', confidence: 60, reason: 'Name and client evidence', label: 'AI suggested', autoSelected: false }], summary: { text: 'Reviewer must confirm the Job Card.', confidence: 80, reason: 'Group pending', label: 'AI suggested' }, operation: null, machine: null, party: null, rejection: null, hardStops: ['Job No missing'], autoSelection: {} });
  await nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Get AI suggestions').props.onClick();
  const html = renderToStaticMarkup(h.render());
  for (const value of ['AI suggested', '60%', 'Name and client evidence', 'Job No missing', 'Use suggestion for review']) assert.ok(html.includes(value), value);
  assert.deepEqual(applied[0].autoSelection, {});
  nodes(h.render()).find(node => node.props?.item?.cardKey === 'jc1182').props.onChoose();
  assert.equal(applied[1].reviewSelection.jobCardNumber, 1182);
  assert.deepEqual(applied[1].autoSelection, {});
});

test('auto-selected group fields are editable and never confirm themselves', async () => {
  let confirmation;
  const h = harness(Review, { rows: [{ id: 'row', jobNumber: 1182, jobName: 'Clinical Cases', quantity: 10, fileName: 'printing.pdf', reviewSnapshot: 'hash' }], initialSelection: { jobCardNumber: 1182, jobCardKey: 'jc1182', selectedOperationId: 10, actualMachineId: 7 }, suggestions: { jobCards: [{ autoSelected: true, jobCardNumber: 1182 }], operation: { autoSelected: true, operationId: 10 }, machine: { autoSelected: true, machineId: 7 } }, onConfirm: async body => { confirmation = body; return {}; } });
  h.render(); h.state[0] = true; h.state[3] = { card: { cardKey: 'jc1182', jobCardNumber: 1182, jobName: 'Clinical Cases' }, operations: [{ operationId: 10, operationName: 'PRINTING' }, { operationId: 11, operationName: 'PRINTING COVER' }], machines: [{ id: 7, name: 'CD-6LX' }] };
  h.state[4] = [{ id: 7, name: 'CD-6LX' }];
  let button = nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Confirm group');
  assert.equal(button.props.disabled, true); assert.equal(confirmation, undefined);
  assert.ok(renderToStaticMarkup(h.render()).includes('auto-selected'));
  nodes(h.render()).find(node => node.type === 'select' && node.props.value === '10').props.onChange({ target: { value: '11' } });
  const remark = nodes(nodes(h.render()).find(node => node.type === 'label' && text(node).startsWith('Review remark'))).find(node => node.type === 'input');
  remark.props.onChange({ target: { value: 'Reviewer checked the source' } });
  nodes(h.render()).find(node => node.type === 'input' && node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  button = nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Confirm group');
  assert.equal(button.props.disabled, false); await button.props.onClick();
  assert.equal(confirmation.selectedOperationId, 11); assert.equal(confirmation.confirmed, true);
});


test('group JC change resets operation and machine through the shared selection state', () => {
 const h = harness(Review, { rows: [{ id: 'row', jobNumber: 60, jobName: 'Smart Scholars', quantity: 10, fileName: 'binding (4).pdf', reviewSnapshot: 'hash' }], initialSelection: { jobCardNumber: 60, jobCardKey: 'jc60', selectedOperationId: 3183, actualMachineId: 7 }, onConfirm: async () => {} });
 h.render(); h.state[0] = true;
 nodes(h.render()).find(node => node.type === 'input' && node.props.type === 'number').props.onChange({ target: { value: '61' } });
 const tree = h.render();
 assert.equal(nodes(tree).find(node => node.type === 'input' && node.props.type === 'number').props.value, '61');
 for (const select of nodes(tree).filter(node => node.type === 'select')) assert.equal(select.props.value, '');
 assert.equal(nodes(tree).find(node => node.type === 'button' && text(node) === 'Confirm group').props.disabled, true);
});

test('shared conflict note is optional and sent for every eligible group row', async () => {
 let confirmation;
 const rows = [1,2,3].map(page => ({ id: `row${page}`, page, jobNumber: 276, jobName: '151 Unicorn Tales', clientName: 'Raja Pocket', quantity: 2065, fileName: 'printing.pdf', reviewSnapshot: `hash${page}` }));
 const h = harness(Review, { rows, initialSelection: { jobCardNumber: 276, jobCardKey: 'jc276', selectedOperationId: 5102, actualMachineId: 5 }, onConfirm: async body => { confirmation=body;return {}; } });
 h.render();h.state[0]=true;h.state[3]={card:{cardKey:'jc276',jobCardNumber:276,jobName:'151 UNICORN TALES',clientName:'PINWHEEL PUBLICATIONS'},operations:[{operationId:5102,operationName:'PRINTING'}],machines:[{id:5,name:'CD-4C'}]};
 h.state[4]=[{id:5,name:'CD-4C'}];
 nodes(h.render()).find(node=>node.type==='input'&&node.props.type==='checkbox').props.onChange({target:{checked:true}});
 assert.ok(renderToStaticMarkup(h.render()).includes('Resolve name/party conflict once for 3 rows'));
 let submit=nodes(h.render()).find(node=>node.type==='button'&&text(node)==='Confirm group');
 assert.equal(submit.props.disabled,false);
 await submit.props.onClick();assert.equal(confirmation.conflictResolutionNote,'');
 const note=nodes(h.render()).find(node=>node.type==='textarea');
 assert.equal(note.props.required,undefined);
 note.props.onChange({target:{value:'ERP card verified; register party differs'}});
 nodes(h.render()).find(node=>node.type==='input'&&node.props.type==='checkbox').props.onChange({target:{checked:true}});
 submit=nodes(h.render()).find(node=>node.type==='button'&&text(node)==='Confirm group');
 assert.equal(submit.props.disabled,false);await submit.props.onClick();
 assert.equal(confirmation.rows.length,3);
 assert.equal(confirmation.conflictResolutionNote,'ERP card verified; register party differs');
});

test('group operations stay usable during a failed machine read and machine retry preserves the selected operation', async () => {
 const rows=[{id:'row',jobNumber:60,jobName:'Book',quantity:10,fileName:'printing.pdf',reviewSnapshot:'hash'}];
 const h=harness(Review,{rows,initialSelection:{jobCardNumber:60,jobCardKey:'jc60',selectedOperationId:3183,actualMachineId:7},onConfirm:async()=>{}},true);
 let machineReads=0,optionReads=0;
 globalThis.fetch=async url=>{
  if(url==='/api/erp/machines') return ++machineReads===1
   ? Response.json({error:'Machine service timed out'},{status:504})
   : Response.json({machines:[{id:7,name:'PRINTING'}]});
  optionReads++;
  assert.equal(new URL(url,'http://localhost').searchParams.get('includeMachines'),'0');
  return Response.json({card:{cardKey:'jc60',jobCardNumber:60,jobName:'Book'},operations:[{operationId:3183,operationName:'PRINTING'}],machines:[],machinesIncluded:false});
 };
 try{
  nodes(h.render()).find(node=>node.type==='button'&&text(node)==='Confirm group').props.onClick();h.render();
  await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));
  assert.ok(nodes(h.render()).some(node=>node.type==='option'&&node.props.value===3183));
  assert.match(text(h.render()),/Machine service timed out/);
  nodes(h.render()).find(node=>node.type==='input'&&node.props.type==='checkbox').props.onChange({target:{checked:true}});
  assert.equal(nodes(h.render()).find(node=>node.type==='button'&&text(node)==='Confirm group').props.disabled,true);
  nodes(h.render()).find(node=>node.type==='button'&&text(node)==='Retry machines').props.onClick();h.render();
  await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(optionReads,1);assert.equal(machineReads,2);
  assert.equal(nodes(h.render()).find(node=>node.type==='select'&&node.props.value==='3183').props.value,'3183');
  assert.doesNotMatch(text(h.render()),/Machine service timed out/);
 }finally{h.dispose();}
});
