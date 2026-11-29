import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let active;
globalThis.__dispatchLifecycle = Object.fromEntries(['useState', 'useEffect', 'useRef'].map(name => [name, (...args) => active[name](...args)]));
globalThis.__dispatchLifecycle.request = (...args) => active.request(...args);
async function component(file) {
  let source = await readFile(new URL(`../src/components/${file}.js`, import.meta.url), 'utf8');
  source = source
    .replace(/import \{ ([^}]+) \} from ['"]react['"];/, 'const { $1 } = globalThis.__dispatchLifecycle;')
    .replace(/import (\w+) from ['"]@\/components\/[^'"\n]+['"];/g, 'const $1 = "$1";')
    .replace(/import \{ requestJson \} from ['"]@\/lib\/client-request.mjs['"];/, 'const requestJson = (...args) => globalThis.__dispatchLifecycle.request(...args);')
    .replace(/['"]@\/lib\/([^'"\n]+\.mjs)['"]/g, (_all, name) => JSON.stringify(new URL(`../src/lib/${name}`, import.meta.url).href));
  const compiled = await transform(source, { filename: `${file}.jsx`, jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
  const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
}
const Pipeline = await component('DispatchPipeline');
const ReceivedPush = await component('DispatchReceivedPush');
const Source = await component('DispatchSource');
after(() => { delete globalThis.__dispatchLifecycle; });
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const flush = () => new Promise(resolve => setImmediate(resolve));
function harness(Component, props, request) {
  const state = [], refs = [];
  let index, refIndex, effects;
  const context = {
    request,
    useState(initial) { const key = index++; if (!(key in state)) state[key] = typeof initial === 'function' ? initial() : initial; return [state[key], value => { state[key] = typeof value === 'function' ? value(state[key]) : value; }]; },
    useRef(initial) { return refs[refIndex++] ||= { current: initial }; },
    useEffect: fn => { effects.push(fn); },
  };
  return {
    render() { active = context; index = refIndex = 0; effects = []; return Component(props); },
    effects() { this.render(); return effects; },
    request(fn) { context.request = fn; },
  };
}
const props = { view: 'daily', revision: 0, onReview() {}, onSync() {}, admin: true };

test('source references display the selected item challan without borrowing a sibling item reference', async () => {
  for (const selectedLineIndex of [0, 1]) {
    const h = harness(Source, { lineId: 'video-line' }, async () => ({
      voucherNumber: 'POPL/1443/26-27', challanNo: '', selectedLineIndex,
      alterId: 1, currentAlterId: 1,
      lines: [{ itemName: 'Alphabet', challanNo: '2103' }, { itemName: 'Art & Craft', challanNo: '2104' }],
    }));
    const cleanup = h.effects()[0](); await flush();
    const metadata = nodes(h.render()).find(node => node.props?.className === 'dispatch-source-references');
    assert.match(text(metadata), selectedLineIndex === 0 ? /2103/ : /2104/);
    assert.doesNotMatch(text(metadata), selectedLineIndex === 0 ? /2104/ : /2103/);
    cleanup();
  }
});

test('source failure ends loading and offers a retry that restores the source panel', async () => {
  const h = harness(Source, { lineId: 'video-line' }, async () => { throw new Error('Request timed out.'); });
  const cleanup = h.effects()[0](); await flush();
  assert.doesNotMatch(text(h.render()), /Loading source/);
  const retry = nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Retry source');
  assert.ok(retry); retry.props.onClick(); cleanup();
  h.request(async () => ({ voucherNumber: 'POPL/1443/26-27', lines: [], alterId: 1, currentAlterId: 1 }));
  h.effects()[0](); await flush();
  assert.match(text(h.render()), /POPL\/1443\/26-27/);
  assert.doesNotMatch(text(h.render()), /Request timed out/);
});

test('IQRA source shows the selected quantity and missing references at a glance, with sibling items collapsed', async () => {
  const h = harness(Source, { lineId: 'iqra-line', itemHeading: 'PUMA 7BX30 + 15BX24' }, async () => ({
    voucherNumber: 'POPL/1441/26-27', voucherTypeName: 'Delivery Challan', partyName: 'IQRA ENTERPRISES',
    voucherDate: '2026-11-26', selectedLineIndex: 0, alterId: 1, currentAlterId: 1,
    lines: [570, 630, 540, 576, 750, 510].map((quantity, index) => ({ itemName: 'PRINTED BOX',
      description: index === 0 ? 'PUMA 7BX30 + 15BX24' : `Other product ${index}`, quantity,
      quantityText: `${quantity}.0000 pcs`, unit: 'pcs', rate: 4, amount: quantity * 4, challanNo: '2101' })),
  }));
  h.effects()[0](); await flush();
  const tree = h.render();
  const metrics = nodes(tree).find(node => node.props?.className === 'dispatch-source-metrics');
  assert.match(text(metrics), /570 pcs/);
  assert.doesNotMatch(text(metrics), /570\.0000/);
  const missing = nodes(tree).find(node => node.props?.className === 'dispatch-source-absent');
  assert.match(text(missing), /JOB/);
  assert.match(text(missing), /S.No/);
  assert.doesNotMatch(text(tree), /Not received/);
  const siblings = nodes(tree).find(node => node.type === 'details' && text(node.props.children[0]).includes('Other voucher items'));
  assert.ok(siblings);
  assert.equal(siblings.props.open, undefined);
  assert.equal(nodes(siblings).filter(node => node.type === 'tbody')[0].props.children.length, 5);
});

test('completed daily report is not aborted by cleanup; real timeouts remain visible', async () => {
  let signal;
  const h = harness(Pipeline, props, async (_url, options) => { signal = options?.signal; return { rows: [], states: {} }; });
  const cleanup = h.effects()[0]();
  await flush(); cleanup();
  assert.equal(signal, undefined);
  assert.match(text(h.render()), /No dispatch data received/);
  h.request(async () => { throw Object.assign(new Error('Request timed out. Refresh to check the latest status.'), { code: 'REQUEST_TIMEOUT' }); });
  h.effects()[0](); await flush();
  assert.match(text(h.render()), /Request timed out/);
  const retry = nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Retry report');
  assert.ok(retry, 'A failed report can be retried without reloading the workspace');
  retry.props.onClick();
  h.request(async () => ({ rows: [], states: {} }));
  h.effects()[0](); await flush();
  assert.doesNotMatch(text(h.render()), /Request timed out/);
  assert.match(text(h.render()), /No dispatch data received/);
});

test('pending daily report cleanup catches cancellation and ignores late old data', async () => {
  let signal, resolve;
  const h = harness(Pipeline, props, (_url, options) => { signal = options?.signal; return new Promise(done => { resolve = done; }); });
  const cleanup = h.effects()[0](); cleanup();
  assert.equal(signal, undefined, 'cleanup must not abort the native transport');
  resolve({ rows: [{ id: 'old', itemName: 'STALE RESULT' }], states: {} }); await flush();
  assert.doesNotMatch(text(h.render()), /STALE RESULT/);
  let reject;
  h.request(() => new Promise((_resolve, fail) => { reject = fail; }));
  const cancel = h.effects()[0](); cancel(); await flush();
  reject(new Error('Late response failure')); await flush();
  assert.equal(nodes(h.render()).some(node => node.props?.role === 'alert'), false);
});

test('daily overview explains administrator access instead of silently hiding automatic writes', () => {
  const h = harness(Pipeline, { ...props, admin: false }, async () => ({}));
  assert.match(text(h.render()), /Automatic clean writes/);
  assert.match(text(h.render()), /administrator must sign in/);
  assert.equal(nodes(h.render()).some(node => node.type === 'DispatchReceivedPush'), false);
  const admin = harness(Pipeline, props, async () => ({}));
  assert.equal(nodes(admin.render()).some(node => node.type === 'DispatchReceivedPush'), true);
});

test('automatic posting panel remains visible during loading, API failure and successful retry', async () => {
  let reject;
  const h = harness(ReceivedPush, {}, () => new Promise((_resolve, fail) => { reject = fail; }));
  const effects = h.effects(); effects[0](); const cleanup = effects[1]();
  assert.match(text(h.render()), /Automatic clean writes: checking/);
  reject(Object.assign(new Error('Dispatch administrator access required.'), { status: 403 })); await flush();
  assert.match(text(h.render()), /Automatic clean writes: status unavailable/);
  assert.match(text(h.render()), /Dispatch administrator access required/);
  assert.equal(nodes(h.render()).some(node => node.type === 'button' && text(node) === 'Enable automatic clean writes'), false);
  const retry = nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Retry automatic posting settings');
  retry.props.onClick(); cleanup();
  h.request(async () => ({ enabled: false, writesEnabled: false, companyConfigured: true, runs: {} }));
  h.effects()[1](); await flush();
  assert.match(text(h.render()), /Automatic clean writes: off/);
  assert.match(text(h.render()), /DISPATCH_WRITE_ENABLED=true/);
  assert.equal(nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Enable automatic clean writes').props.disabled, true);
});

test('configured administrator explicitly enables automation using the existing protected endpoint', async () => {
  const requests = [];
  const h = harness(ReceivedPush, {}, async (url, options = {}) => {
    requests.push({ url, method: options.method || 'GET', body: options.body });
    return options.method === 'POST' ? { enabled: true } : { enabled: false, writesEnabled: true, companyConfigured: true, runs: {} };
  });
  const effects = h.effects(); effects[0](); effects[1](); await flush();
  const button = nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Enable automatic clean writes');
  assert.equal(button.props.disabled, false);
  await button.props.onClick();
  assert.deepEqual(requests.filter(item => item.method === 'POST'), [{ url: '/api/dispatch/automation', method: 'POST', body: JSON.stringify({ enabled: true }) }]);
  assert.match(text(h.render()), /Automatic clean writes: enabled/);
  assert.ok(nodes(h.render()).some(node => node.type === 'button' && text(node) === 'Stop automatic clean writes'));
});
