import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];

async function component(file, states) {
  let source = await readFile(new URL(`../src/components/${file}.js`, import.meta.url), 'utf8');
  source = source.replace(/import \{ useEffect, useState \} from ['"]react['"];/,
    `const useEffect = () => {}; const states = ${JSON.stringify(states)}; let hook = 0; const useState = initial => [hook < states.length ? states[hook++] : initial, () => {}];`);
  source = source.replace(/import (\w+) from ["']@\/components\/[^"']+["'];/g, 'const $1 = () => null;')
    .replace("import { requestJson } from '@/lib/client-request.mjs';", 'const requestJson = () => { throw Error("Unexpected request in render"); };')
    .replace(/'@\/lib\/([^']+)'/g, (_match, name) => JSON.stringify(new URL(`../src/lib/${name}`, import.meta.url).href));
  const compiled = await transform(source, { filename: `${file}.jsx`, jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
  const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
}

const linkedDnNos = 'POPL/1518/26-27, POPL/1526/26-27, POPL/1533/26-27';
const params = new URLSearchParams({ challanNo: '', dnNo: '', linkedDnNos }).toString();

test('each captured DN has its own inline badge; an absent DN does not inherit a green badge', async () => {
  const result = { params, revision: 0, references: [
    { type: 'D/N', value: 'POPL/1518/26-27', count: 1, entries: [{ id: 4309 }] },
    { type: 'D/N', value: 'POPL/1526/26-27', count: 1, entries: [{ id: 4434 }] },
    { type: 'D/N', value: 'POPL/1533/26-27', count: 0, entries: [] },
  ] };
  const Usage = await component('DispatchReferenceUsage', [result, 0]);
  const rows = nodes(Usage({ linkedDnNos, inline: true })).filter(node => node.props?.className === 'dispatch-reference-inline-row');
  assert.equal(rows.length, 3);
  assert.match(text(rows[0]), /POPL\/1518\/26-27.*Already used/);
  assert.match(text(rows[1]), /POPL\/1526\/26-27.*Already used/);
  assert.match(text(rows[2]), /POPL\/1533\/26-27.*Not found in ERP/);
  assert.doesNotMatch(text(rows[2]), /Already used/);
});

test('obsolete results and failed reads cannot show an inline green badge', async () => {
  for (const result of [null, { params: 'old-reference', revision: 0, references: [{ count: 1 }] }, { params, revision: 0, error: 'ERP unavailable' }]) {
    const Usage = await component('DispatchReferenceUsage', [result, 0]);
    const tree = Usage({ linkedDnNos, inline: true });
    assert.match(text(tree), /POPL\/1518\/26-27/);
    assert.doesNotMatch(text(tree), /Already used/);
    assert.match(text(tree), result?.error ? /Check unavailable/ : /Checking/);
  }
});

test('Tally source renders inline usage at the actual Against DN and Challan fields', async () => {
  const source = { voucherNumber: '2838/2026-27', currentAlterId: 1, alterId: 1, selectedLineIndex: 0,
    lines: [{ itemName: 'NURSERY LITERACY SKILLS', linkedDnNos, challanNo: '2304', quantity: 10400 }] };
  const Source = await component('DispatchSource', [source]);
  const tree = Source({ lineId: 'invoice-2838' });
  const fields = nodes(tree).filter(node => node.type === 'div' && ['Against DN', 'Challan'].includes(text(node.props?.children?.[0])));
  for (const label of ['Against DN', 'Challan']) {
    const field = fields.find(node => text(node.props.children[0]) === label);
    assert.ok(field, `${label} source field is rendered`);
    const usage = nodes(field).find(node => node.props?.inline === true);
    assert.ok(usage, `${label} checks usage beside its own reference`);
    assert.equal(usage.props[label === 'Against DN' ? 'linkedDnNos' : 'challanNo'], label === 'Against DN' ? linkedDnNos : '2304');
  }
});
