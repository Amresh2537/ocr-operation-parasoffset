import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolveCompletedRows } from '../src/lib/completed-work.mjs';
const require = createRequire(import.meta.url), root = new URL('../', import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let active;
globalThis.__pendingUiHooks = Object.fromEntries(['useState', 'useRef', 'useEffect', 'useCallback'].map(name => [name, (...args) => active[name](...args)]));
async function component(file) {
  let source = readFileSync(new URL(file, root), 'utf8')
    .replace(/import \{ ([^}]+) \} from ['"]react['"];/, (_, names) => {
      const hooks = names.split(',').map(name => name.trim()).filter(name => name !== 'Fragment');
      return `const { ${hooks.join(', ')} } = globalThis.__pendingUiHooks; ${names.includes('Fragment') ? "const Fragment = 'Fragment';" : ''}`;
    })
    .replace(/import (\w+) from ['"](?:\.\/[^'"]+|next\/link)['"];/g, (_, name) => `const ${name} = '${name}';`)
    .replace(/from (["'])(@\/[^"']+)\1/g, (_, quote, path) => {
      let url = new URL(`src/${path.slice(2)}`, root);
      if (!existsSync(url)) url = new URL(`${url.href}.js`);
      return `from '${url.href}'`;
    });
  const result = await transform(source, { filename: file, jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
  const compiled = result.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
  return (await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`)).default;
}
const ErpGroups = await component('src/components/ErpGroups.js');
const SaveReport = await component('src/components/SaveReport.js');
const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; delete globalThis.__pendingUiHooks; });
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const equal = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
function harness(Component, props) {
  const states = [], refs = [], effects = [], callbacks = [];
  let stateIndex, refIndex, effectIndex, callbackIndex, pending, tree;
  const context = {
    useState(initial) { const index = stateIndex++; if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial; return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value; }]; },
    useRef(initial) { return refs[refIndex++] ||= { current: initial }; },
    useCallback(callback, deps) { const index = callbackIndex++; if (!equal(callbacks[index]?.deps, deps)) callbacks[index] = { deps, callback }; return callbacks[index].callback; },
    useEffect(callback, deps) { const index = effectIndex++; if (!equal(effects[index]?.deps, deps)) pending.push({ index, callback, deps }); },
  };
  return {
    render() { active = context; stateIndex = refIndex = effectIndex = callbackIndex = 0; pending = []; tree = Component(props); return tree; },
    async settle() {
      for (let step = 0; step < 8; step++) {
        this.render();
        for (const effect of pending) { effects[effect.index]?.cleanup?.(); effects[effect.index] = { deps: effect.deps, cleanup: effect.callback() }; }
        await new Promise(resolve => setImmediate(resolve));
      }
      return this.render();
    },
    dispose() { for (const effect of effects) effect?.cleanup?.(); },
  };
}

test('group loading keeps the selected row after a late response and clicking the same group', async () => {
  let resolveOld, detailCalls = 0;
  const groups = [{ key: 'a', jobCardNumber: 1, pending: 1, fileName: 'a.pdf' }, { key: 'b', jobCardNumber: 2, pending: 1, fileName: 'b.pdf' }];
  const pending = { id: 'pending-b', status: 'MATCHED', groupMappingConfirmed: true, submitEligible: true, sourceRow: 'Current B row', page: 2, quantity: 100 };
  globalThis.fetch = async url => {
    if (url === '/api/entries/groups') return Response.json({ groups });
    detailCalls++;
    if (url.includes('key=a')) return new Promise(resolve => { resolveOld = resolve; });
    return Response.json({ rows: [pending, { id: 'saved', status: 'SAVED', completionId: 4731 }], completed: { count: 1, authors: ['MIS'] } });
  };
  const h = harness(ErpGroups, { configured: { erpLoggedIn: true, pdfWriteMode: 'live' }, onReview: () => assert.fail('Confirmed work must not be re-reviewed'), revision: 0 });
  try {
    await h.settle();
    assert.match(text(h.render()), /Loading pending group rows/);
    const chooseB = () => nodes(h.render()).find(node => node.type === 'button' && text(node).startsWith('JC 2'));
    chooseB().props.onClick();
    await h.settle();
    assert.match(text(h.render()), /Current B row/);
    assert.match(text(h.render()), /Already saved by MIS · 1 ERP completions/);
    assert.ok(!nodes(h.render()).some(node => ['GroupReview', 'GroupAiSuggestions'].includes(node.type)));
    assert.ok(nodes(h.render()).some(node => node.type === 'button' && text(node) === 'Save row'));
    const before = detailCalls;
    chooseB().props.onClick(); await h.settle();
    assert.match(text(h.render()), /Current B row/); assert.equal(detailCalls, before);
    resolveOld(Response.json({ rows: [{ ...pending, sourceRow: 'Stale A row' }], completed: { count: 0, authors: [] } }));
    await h.settle();
    assert.match(text(h.render()), /Current B row/); assert.doesNotMatch(text(h.render()), /Stale A row/);
  } finally { h.dispose(); }
});

test('Save Report renders a completion once, names MIS, and excludes pending review work', () => {
  const saved = { id: 'saved', status: 'SAVED', completionId: 4731, jobCardNumber: 1182, selectedOperationId: 10,
    quantity: 4500, workDate: '2026-09-28', shift: 'Day', savedByDisplayName: 'MIS', fileName: 'printing (6).pdf', page: 1 };
  const entries = resolveCompletedRows([saved, { ...saved, id: 'copy', status: 'MATCHED', completionId: undefined },
    { id: 'pending', status: 'PENDING_REVIEW', jobName: 'Unreviewed job' }]);
  const h = harness(SaveReport, { entries, files: [], loading: false });
  const tree = h.render();
  const table = nodes(tree).find(node => node.type === 'table' && node.props.className.includes('report-records'));
  const body = nodes(table).find(node => node.type === 'tbody');
  assert.equal(nodes(body).filter(node => node.type === 'tr').length, 1);
  assert.match(text(body), /Already saved by MIS/);
  assert.doesNotMatch(text(tree), /Unreviewed job|Awaiting save/);
  assert.ok(!nodes(tree).some(node => node.type === 'button' && /Review row|Confirm group/.test(text(node))));
});

test('By group shows MIS completion history even after the last pending group disappears', async () => {
  let finished = false;
  globalThis.fetch = async url => {
    if (url === '/api/entries/groups') return Response.json({
      groups: finished ? [] : [{ key: 'a', jobCardNumber: 1182, pending: 1, fileName: 'printing (6).pdf' }],
      completed: finished ? { count: 1, authors: ['MIS'], records: [{ id: 'saved', completionId: 4731, savedBy: 'MIS', fileName: 'printing (6).pdf', jobCardNumber: 1182, quantity: 4500 }] } : { count: 0, authors: [], records: [] },
    });
    return Response.json({ rows: [{ id: 'pending', status: 'MATCHED', sourceRow: 'Pending row' }], completed: { count: 0, authors: [] } });
  };
  const h = harness(ErpGroups, { configured: { erpLoggedIn: true, pdfWriteMode: 'live' }, revision: 0 });
  try {
    await h.settle();
    assert.match(text(h.render()), /Pending row/);
    finished = true;
    await nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Refresh').props.onClick();
    await h.settle();
    const tree = h.render();
    assert.match(text(tree), /No pending groups/);
    assert.match(text(tree), /Already saved by MIS · 1 ERP completions/);
    assert.match(text(tree), /Completion 4731/);
    assert.doesNotMatch(text(tree), /Pending row/);
    assert.ok(nodes(tree).some(node => node.type === 'Link' && node.props.href === '/pdf/save-report'));
  } finally { h.dispose(); }
});
