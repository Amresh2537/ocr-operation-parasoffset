import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let state = [], index = 0;
globalThis.__sectionTotalHooks = { useState(initial) {
  const key = index++;
  if (!(key in state)) state[key] = initial;
  return [state[key], value => { state[key] = typeof value === 'function' ? value(state[key]) : value; }];
} };
const source = readFileSync(new URL('src/components/SectionTotal.js', root), 'utf8')
  .replace("import { useState } from 'react';", 'const { useState } = globalThis.__sectionTotalHooks;')
  .replace(/from '(@\/[^']+)'/g, (_, path) => `from '${new URL(`src/${path.slice(2)}`, root)}'`);
const result = await transform(source, { filename: 'section-total.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = result.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Component = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);

test('Combine stays blocked until blank row exclusion is checked, then sends explicit confirmation', async () => {
  state = [];
  let payload;
  const rows = [100, 200, null].map((quantity, i) => ({ id: String(i), fileId: 'pdf', jobNumber: 1182, page: 2, sourceRow: `Page 2 Section A Row ${i + 1}`, status: 'PENDING_REVIEW', quantity }));
  const render = () => { index = 0; return Component({ rows, onCombine: async body => { payload = body; } }); };
  const button = tree => nodes(tree).find(node => node.type === 'button' && text(node) === 'Combine A into one entry');
  let tree = render();
  assert.equal(button(tree).props.disabled, true);
  const checkbox = nodes(tree).find(node => node.type === 'input' && node.props.type === 'checkbox');
  assert.equal(checkbox.props.checked, false);
  checkbox.props.onChange({ target: { checked: true } });
  tree = render();
  assert.equal(button(tree).props.disabled, false);
  assert.match(text(tree), /100 \+ 200 = 300/);
  await button(tree).props.onClick();
  assert.equal(payload.rows.length, 3);
  assert.deepEqual(payload.excludedRows, [{ id: '2', confirmed: true }]);
  nodes(render()).find(node => node.type === 'input').props.onChange({ target: { checked: false } });
  assert.equal(button(render()).props.disabled, true);
});

test('job groups without alphabet labels show the same combine action and blank-row controls', () => {
  state = []; index = 0;
  const rows = [100, 200, null].map((quantity, i) => ({ id: String(i), fileId: 'pdf', jobNumber: null,
    jobName: 'Life on Earth', page: 2, sourceRow: `Row ${i + 1}`, processType: 'FOLDING', status: 'PENDING_REVIEW', quantity }));
  const tree = Component({ rows, onCombine: async () => {}, onReview: () => {} });
  assert.match(text(tree), /Job group/);
  assert.ok(nodes(tree).find(node => node.type === 'button' && text(node) === 'Combine group into one entry'));
  assert.ok(nodes(tree).find(node => node.type === 'button' && text(node) === 'Review row'));
  assert.ok(nodes(tree).find(node => node.type === 'input' && node.props.type === 'checkbox'));
});

test('complete page rows are combinable without waiting for unrelated PDF pages', () => {
  state = []; index = 0;
  const rows = [100, 200].map((quantity, i) => ({ id:String(i), fileId:'pdf', jobNumber:1299, page:1,
    sourceRow:`Page 1 Section A Row ${i+1}`, status:'PENDING_REVIEW', quantity, documentComplete:false, sourcePageComplete:true }));
  const tree = Component({ rows, onCombine: async () => {} });
  const button = nodes(tree).find(node => node.type === 'button' && text(node) === 'Combine A into one entry');
  assert.equal(button.props.disabled, false);
});

test('Front and Back choices submit only their own side; an invalid unspecified row does not block them', async () => {
  state = [];
  let payload;
  const rows = ['Front','F','Back','B',null,null].map((side,i) => ({id:String(i),fileId:'pdf',jobNumber:1299,page:1,
    sourceRow:`Page 1 Section A Row ${i+1}`,status:'PENDING_REVIEW',side,quantity:i===5?null:(i+1)*100}));
  const render = () => { index=0; return Component({rows,onCombine:async body=>{payload=body;}}); };
  let tree=render();
  const front=nodes(tree).find(node=>node.type==='button'&&text(node)==='Combine A · Front into one entry');
  assert.equal(front.props.disabled,false);
  assert.match(text(tree),/100 \+ 200 = 300/);
  await front.props.onClick();
  assert.deepEqual(payload.rows.map(row=>row.id),['0','1']);
  const select=nodes(render()).find(node=>node.type==='select');
  const backOption=nodes(select).find(node=>node.type==='option'&&text(node).includes(' · Back · '));
  select.props.onChange({target:{value:backOption.props.value}});
  tree=render();
  const back=nodes(tree).find(node=>node.type==='button'&&text(node)==='Combine A · Back into one entry');
  assert.equal(back.props.disabled,false);
  await back.props.onClick();
  assert.deepEqual(payload.rows.map(row=>row.id),['2','3']);
});
