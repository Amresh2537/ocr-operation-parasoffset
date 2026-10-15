import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url), root = new URL('../', import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let active;
globalThis.__plateConnections = { useState: initial => active.useState(initial) };
after(() => { delete globalThis.__plateConnections; });
const source = readFileSync(new URL('src/components/PlateConnections.js', root), 'utf8')
  .replace("import { useState } from 'react';", 'const { useState } = globalThis.__plateConnections;')
  .replace("import AiConnections from '@/components/AiConnections';", "const AiConnections = 'AiConnections';")
  .replace("'@/lib/drive-folder-selection.mjs'", JSON.stringify(new URL('src/lib/drive-folder-selection.mjs', root).href));
const compiled = await transform(source, { filename: 'PlateConnections.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Connections = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const folder = 'https://drive.google.com/drive/folders/plates';
function harness({ savedFolder = '', result = { status: 'completed', added: 2 }, connected = true } = {}) {
  const state = []; let index;
  const calls = []; let refreshes = 0;
  const ctx = { useState(initial) { const slot = index++; if (!(slot in state)) state[slot] = initial; return [state[slot], value => { state[slot] = typeof value === 'function' ? value(state[slot]) : value; }]; } };
  const props = { configured: { driveAuth: connected, googleOAuth: true }, automation: { folder: savedFolder, queued: 2 }, isAdmin: true,
    onChanged: async () => {}, onAutomationChanged: async () => { refreshes++; },
    call: async (url, options) => { calls.push({ url, body: JSON.parse(options.body) }); if (result instanceof Error) throw result; return result; },
  };
  const render = () => { index = 0; active = ctx; return nodes(Connections(props)); };
  return { calls, get refreshes() { return refreshes; }, nodes: render,
    input: () => render().find(node => node.type === 'input' && node.props.id === 'plateDriveFolder'),
    submit: () => render().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }),
  };
}

test('Connections settings restores the watched Drive folder and saving starts the automatic scan', async () => {
  const h = harness({ savedFolder: folder });
  assert.equal(h.input().props.value, folder);
  h.input().props.onChange({ target: { value: `${folder}-new?usp=sharing` } });
  await h.submit();
  assert.deepEqual(h.calls, [{ url: '/api/plates/automation', body: { stage: 'scan', link: `${folder}-new` } }]);
  assert.equal(h.refreshes, 1);
  assert.ok(h.nodes().some(node => node.props?.role === 'status' && text(node).includes('Folder saved. 2 new files queued')));
});

test('settings rejects file links without replacing the saved automatic folder', async () => {
  const h = harness({ savedFolder: folder });
  h.input().props.onChange({ target: { value: 'https://drive.google.com/file/d/register-file-id/view' } });
  await h.submit(); assert.equal(h.calls.length, 0); assert.equal(h.refreshes, 0);
  assert.ok(h.nodes().some(node => text(node).includes('Enter a valid Google Drive folder')));
});

test('failed or busy scans do not claim that a new folder was saved', async () => {
  for (const result of [Error('Folder access denied'), { status: 'busy' }]) {
    const h = harness({ savedFolder: folder, result }); await h.submit();
    assert.equal(h.refreshes, 0);
    assert.ok(!h.nodes().some(node => node.props?.role === 'status' && text(node).includes('Folder saved.')));
  }
});
