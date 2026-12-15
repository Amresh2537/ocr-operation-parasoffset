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
async function component(file, exported = 'default') {
  let source = await readFile(new URL(`../src/components/${file}.js`, import.meta.url), 'utf8');
  source = source
    .replace(/import \{ ([^}]+) \} from ['"]react['"];/, 'const { $1 } = globalThis.__dispatchLifecycle;')
    .replace(/import (\w+) from ['"]@\/components\/[^'"\n]+['"];/g, 'const $1 = "$1";')
    .replace(/import \{ requestJson \} from ['"]@\/lib\/client-request.mjs['"];/, 'const requestJson = (...args) => globalThis.__dispatchLifecycle.request(...args);')
    .replace(/['"]@\/lib\/([^'"\n]+\.mjs)['"]/g, (_all, name) => JSON.stringify(new URL(`../src/lib/${name}`, import.meta.url).href));
  const compiled = await transform(source, { filename: `${file}.jsx`, jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
  const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`))[exported];
}
const Pipeline = await component('DispatchPipeline');
const ReceivedPush = await component('DispatchReceivedPush');
const Source = await component('DispatchSource');
const SourceDetails = await component('DispatchSourceDialog', 'DispatchSourceDetails');
const SourceDialog = await component('DispatchSourceDialog');
const SyncHistory = await component('DispatchSyncHistory');
const AutomaticPosted = await component('DispatchAutomaticPosted');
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

async function automaticLoad(h) {
  let task, cleanup;
  const original = globalThis.setTimeout;
  try {
    globalThis.setTimeout = fn => { task = fn; return 0; };
    cleanup = h.effects()[0]();
  } finally { globalThis.setTimeout = original; }
  await task();
  return cleanup;
}

test('automatic posting screen uses only GET, renders ERP IDs, pages all results and sends changed search filters', async () => {
  const calls = [];
  const h = harness(AutomaticPosted, {}, async (url, options) => {
    calls.push({ url, options });
    const params = new URL(url, 'http://local').searchParams;
    assert.equal(params.get('posting'), 'automatic');
    assert.equal(params.get('state'), 'COMPLETED');
    assert.equal(params.get('showSuccessful'), '1');
    return { page: Number(params.get('page')), pages: 2, total: 51, rows: [{ id: 'line', voucherNumber: '1921/2026-27', voucherDate: '2026-12-09',
      partyName: 'Dreamland', description: 'A music party on the bus', jobReference: '1279', serialReference: '2534', quantity: 763,
      postingProvenance: { actorType: 'automatic-ai-review' }, verifiedAt: '2026-12-09T12:00:00Z', erpTransactionId: 456, erpTransactions: [{ id: 456 }] }] };
  });
  await automaticLoad(h);
  assert.match(text(h.render()), /51.*automatically posted entries/);
  assert.match(text(h.render()), /1921\/2026-27.*Dreamland.*1279.*2534.*763.*Automatic · AI/);
  assert.ok(nodes(h.render()).some(node => node.type === 'td' && text(node) === '456'));
  nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Next page').props.onClick();
  await automaticLoad(h);
  assert.equal(new URL(calls.at(-1).url, 'http://local').searchParams.get('page'), '2');
  assert.equal(nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Next page').props.disabled, true);
  nodes(h.render()).find(node => node.props?.['aria-label'] === 'Search automatic postings').props.onChange({ target: { value: '1921' } });
  await automaticLoad(h);
  const last = new URL(calls.at(-1).url, 'http://local').searchParams;
  assert.equal(last.get('search'), '1921'); assert.equal(last.get('page'), '1');
  assert.ok(calls.every(call => call.options === undefined), 'viewing history never posts, evaluates or changes ERP entries');
});

test('automatic posting screen distinguishes an empty result from a failed request', async () => {
  const h = harness(AutomaticPosted, {}, async () => ({ page: 1, pages: 1, total: 0, rows: [] }));
  await automaticLoad(h);
  assert.match(text(h.render()), /No verified automatic postings match/);
  h.request(async () => { throw Error('History request timed out'); });
  await automaticLoad(h);
  assert.equal(text(nodes(h.render()).find(node => node.props?.role === 'alert')), 'History request timed out');
  assert.doesNotMatch(text(h.render()), /No verified automatic postings match/);
});

test('automatic posting history renders verified legacy rows that have no new provenance fields', async () => {
  const h = harness(AutomaticPosted, {}, async () => ({ page: 1, pages: 1, total: 1, rows: [{ id: 'old-posted',
    voucherNumber: 'POPL/353/26-27', voucherDate: '2026-05-29', quantity: 6000, unit: 'Nos',
    description: 'GREEN LAM MINI SHADE CARD', partyName: 'INNOVATIVE PRE-PRESS', jobReference: '1068',
    erpTransactionId: 3316, verifiedAt: '2026-11-11T16:40:50.477Z' }] }));
  await automaticLoad(h);
  assert.match(text(h.render()), /POPL\/353\/26-27/);
  assert.match(text(h.render()), /Historical queue posting/);
  assert.match(text(h.render()), /3316/);
  assert.doesNotMatch(text(h.render()), /No verified automatic postings match/);
});

test('source references display the selected item challan without borrowing a sibling item reference', async () => {
  for (const selectedLineIndex of [0, 1]) {
    const h = harness(Source, { lineId: 'video-line' }, async () => ({
      voucherNumber: 'POPL/1443/26-27', challanNo: '', selectedLineIndex,
      alterId: 1, currentAlterId: 1,
      lines: [{ itemName: 'Alphabet', challanNo: '2103' }, { itemName: 'Art & Craft', challanNo: '2104' }],
    }));
    const cleanup = h.effects()[0](); await flush();
    const metadata = nodes(h.render()).find(node => node.props?.['aria-label'] === 'References received from Tally');
    const usage = nodes(metadata).find(node => node.type === 'DispatchReferenceUsage');
    assert.equal(usage.props.challanNo, selectedLineIndex === 0 ? '2103' : '2104');
    assert.equal(usage.props.inline, true);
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

test('source buttons open the selected voucher in a viewer and close without downloading or changing data', async () => {
  const source = { voucherNumber: 'POPL/1441/26-27', alterId: 1, currentAlterId: 1, lines: [] };
  let requests = 0;
  const h = harness(Source, { lineId: 'selected-line' }, async () => { requests++; return source; });
  h.effects()[0](); await flush();
  for (const mode of ['tally', 'review']) {
    const button = nodes(h.render()).find(node => node.type === 'button' && text(node) === (mode === 'tally' ? 'View Tally data' : 'View review details'));
    assert.ok(button);
    button.props.onClick();
    const viewer = nodes(h.render()).find(node => node.type === 'DispatchSourceDialog');
    assert.equal(viewer.props.mode, mode);
    assert.equal(viewer.props.lineId, 'selected-line');
    assert.equal(viewer.props.source, source);
    viewer.props.onClose();
    assert.equal(nodes(h.render()).some(node => node.type === 'DispatchSourceDialog'), false);
  }
  assert.equal(requests, 1);
  assert.equal(nodes(h.render()).some(node => node.type === 'a' && /format=(tally|review)/.test(node.props.href)), false);
});

test('data popup requests the complete correct export and releases its native modal on cleanup', async () => {
  for (const mode of ['tally', 'review']) {
    const calls = [];
    let opened = 0, closed = 0, dismissed = 0;
    const data = { voucherNumber: 'V/1', source: { rawXml: '<VOUCHER>Full source</VOUCHER>' }, lines: [{ description: 'First', quantity: 0 }, { description: 'Second', quantity: 12 }] };
    const h = harness(SourceDialog, { lineId: 'selected-line', mode, source: { voucherNumber: 'V/1' }, onClose: () => { dismissed++; } }, async (url, options) => { calls.push({ url, options }); return data; });
    const element = nodes(h.render()).find(node => node.type === 'dialog');
    element.props.ref.current = { open: false, showModal() { opened++; }, close() { closed++; } };
    const effects = h.effects();
    const close = effects[0]();
    const retire = effects[1]();
    assert.match(text(h.render()), /Loading complete/);
    await flush();
    assert.equal(calls[0].url, `/api/dispatch/lines/selected-line/source?format=${mode}`);
    assert.equal(calls[0].options, undefined, 'Viewing data uses a read-only GET');
    const details = nodes(h.render()).find(node => typeof node.type === 'function' && node.type.name === 'DispatchSourceDetails');
    assert.equal(details.props.data, data, 'Full data including every line and original source reaches the viewer');
    assert.equal(opened, 1);
    nodes(h.render()).find(node => node.type === 'dialog').props.onCancel({ preventDefault() {} });
    assert.equal(dismissed, 1);
    retire(); close();
    assert.equal(closed, 1);
  }
});

test('complete data view renders all voucher items and preserves the selected identity and zero values', () => {
  const lines = [
    { lineIdentity: 'first', itemName: 'BOX', description: 'PUMA', quantity: 0, unit: 'pcs', rate: 0, amount: 0, jobReference: '1483' },
    { lineIdentity: 'second', itemName: 'BOX', description: 'ADIDAS', quantity: 576, unit: 'pcs', serialReference: '2850' },
  ];
  const data = { voucherNumber: 'V/1', source: { rawXml: '<VOUCHER>Retained</VOUCHER>' }, lines };
  const tree = SourceDetails({ data, selectedSource: { selectedLineIdentity: 'second', selectedLineIndex: 0 } });
  const items = nodes(tree).filter(node => node.type === 'article');
  assert.equal(items.length, 2);
  assert.match(text(items[0]), /PUMA/);
  assert.match(text(items[0]), /0 pcs/);
  assert.match(text(items[1]), /ADIDAS/);
  assert.match(items[1].props.className, /selected/);
  assert.doesNotMatch(items[0].props.className, /selected/);
  const fields = nodes(tree).filter(node => typeof node.type === 'function' && node.type.name === 'SourceDataFields');
  assert.equal(fields[0].props.value.source, data.source);
  assert.equal(fields[1].props.value.jobReference, '1483');
  assert.equal(fields[2].props.value.serialReference, '2850');
});

test('data popup shows failures, retries and ignores late responses after it is closed', async () => {
  const h = harness(SourceDialog, { lineId: 'selected-line', mode: 'tally', source: {}, onClose() {} }, async () => { throw Error('Source could not be loaded'); });
  h.effects()[1](); await flush();
  assert.match(text(h.render()), /Source could not be loaded/);
  const retry = nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Retry loading data');
  assert.ok(retry); retry.props.onClick();
  assert.match(text(h.render()), /Loading complete/);
  let resolve;
  h.request(() => new Promise(done => { resolve = done; }));
  const cleanup = h.effects()[1]();
  cleanup(); resolve({ voucherNumber: 'late' }); await flush();
  assert.match(text(h.render()), /Loading complete/);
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


test('automatic sync history presents current updates without connector names or old run controls', () => {
  const tree = SyncHistory({ health: { status: 'CONNECTED', lastCheckedAt: '2026-12-03T10:00:00Z', remaining: 4 }, runs: [
    { id: '2026-12-03', receivedDate: '2026-12-03', documentsReceived: 112, fromDate: '2026-10-01', toDate: '2026-12-02', reviewCount: 1 },
  ] });
  assert.match(text(tree), /Automatic sync is connected/);
  assert.match(text(tree), /Pending documents: 4/);
  assert.match(text(tree), /112/);
  assert.match(text(tree), /1 Oct 2026/);
  assert.match(text(tree), /2 Dec 2026/);
  assert.equal(nodes(tree).filter(node => node.type === 'tbody').flatMap(node => nodes(node).filter(child => child.type === 'tr')).length, 1);
  assert.doesNotMatch(text(tree), /google|sheet|bridge|report only|backfill|run now/i);
  assert.equal(nodes(tree).filter(node => node.type === 'button').length, 0);
  assert.match(text(SyncHistory({ health: { status: 'ATTENTION' } })), /Latest sync needs attention/);
  assert.match(text(SyncHistory({})), /No data received yet/);
});


test('sync history distinguishes source repairs from a stale sync and pending documents', () => {
  const health = { status: 'ATTENTION', reason: 'SOURCE_REVIEW', remaining: 0, invalidDocuments: 5 };
  const copy = text(SyncHistory({ health }));
  assert.match(copy, /Source data needs review/);
  assert.match(copy, /Pending documents: 0/);
  assert.match(copy, /Source documents needing repair: 5/);
  assert.match(text(SyncHistory({ health: { ...health, reason: 'STALE' } })), /Automatic sync is delayed/);
  assert.match(text(SyncHistory({ health: { ...health, reason: 'ERROR' } })), /Latest sync failed/);
});


test('history survives old hot-reload state and incomplete counts without inventing zero totals', () => {
  const oldRow = { id: 'old-document', startedAt: '2026-12-03T05:00:00Z', newRows: 2 };
  assert.match(text(SyncHistory({ runs: [oldRow] })), /Select Refresh data to reload/);
  for (const documentsReceived of [undefined, null, '112', NaN, -1]) {
    const tree = SyncHistory({ runs: [{ id: 'day', receivedDate: '2026-12-03', documentsReceived }] });
    const cells = nodes(tree).filter(node => node.type === 'td');
    assert.equal(text(cells[1]), 'Unavailable');
  }
  const zero = SyncHistory({ runs: [{ id: 'day', receivedDate: '2026-12-03', documentsReceived: 0 }] });
  assert.equal(text(nodes(zero).filter(node => node.type === 'td')[1]), '0');
  assert.match(text(SyncHistory({ runs: null })), /No data received yet/);
  const mixed = SyncHistory({ runs: [null, oldRow, { id: 'day', receivedDate: '2026-12-03', documentsReceived: 112 }] });
  assert.equal(nodes(mixed).filter(node => node.type === 'tbody').flatMap(node => nodes(node).filter(child => child.type === 'tr')).length, 1);
});
