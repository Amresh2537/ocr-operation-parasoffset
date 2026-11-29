import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let source = await readFile(new URL('../src/components/DispatchSource.js', import.meta.url), 'utf8');
source = source.replace('import { useEffect, useState } from "react";', 'const useEffect = () => {}; const useState = initial => [globalThis.__dispatchAddressFixture.index++ === 0 ? globalThis.__dispatchAddressFixture.source : initial, () => {}];')
  .replace(/import (\w+) from ["']@\/components\/[^"']+["'];/g, (_, name) => `const ${name} = '${name}';`)
  .replace(/import \{ requestJson \} from [^;]+;/, 'const requestJson = () => {};');
source = source.replace(/['"]@\/lib\/([^'"\n]+\.mjs)['"]/g, (_, name) => JSON.stringify(new URL(`../src/lib/${name}`, import.meta.url).href));
const compiled = await transform(source, { filename: 'DispatchSource.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Source = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);

test('source view renders buyer and consignee addresses from both Sheet strings and XML arrays', t => {
  t.after(() => { delete globalThis.__dispatchAddressFixture; });
  for (const [buyerAddress, consigneeAddress, expected] of [
    ['A-76 Naraina, Delhi', 'Kundli\nHaryana', ['A-76 Naraina, Delhi', 'Kundli\nHaryana']],
    [['A-76', 'Naraina', 'Delhi'], ['Kundli', 'Haryana'], ['A-76, Naraina, Delhi', 'Kundli, Haryana']],
    [null, undefined, []],
    [{ unexpected: true }, 42, []],
  ]) {
    globalThis.__dispatchAddressFixture = { index: 0, source: { voucherNumber: '2033/2026-27', alterId: 1, currentAlterId: 1,
      invoiceDetails: { buyerAddress, consigneeAddress }, lines: [] } };
    const result = text(Source({ lineId: 'selected' }));
    assert.match(result, /2033\/2026-27/);
    for (const address of expected) assert.ok(result.includes(address), address);
    if (!expected.length) assert.doesNotMatch(result, /Buyer address|Consignee address|\[object Object\]/);
  }
});
