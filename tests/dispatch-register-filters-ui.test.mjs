import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let state, index, effects, request, pathname, searchParams;
globalThis.__dispatchRegisterHooks = {
  useState(initial) {
    const key = index++;
    if (!(key in state)) state[key] = initial;
    return [state[key], value => { state[key] = typeof value === 'function' ? value(state[key]) : value; }];
  },
  useMemo: fn => fn(), useCallback: fn => fn, useRef: value => ({ current: value }),
  useEffect: fn => { effects.push(fn); },
  useRouter: () => ({}), usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(searchParams),
  request: (...args) => request(...args),
};
let source = await readFile(new URL('../src/components/DispatchDashboard.js', import.meta.url), 'utf8');
source = source
  .replace('import Image from "next/image";', 'const Image = "img";')
  .replace(/import \{ ([^}]+) \} from "react";/, 'const { $1 } = globalThis.__dispatchRegisterHooks;')
  .replace(/import \{ ([^}]+) \} from "next\/navigation";/, 'const { $1 } = globalThis.__dispatchRegisterHooks;')
  .replace(/import (\w+) from "@\/components\/[^"\n]+";/g, 'const $1 = "$1";')
  .replace('import { requestJson } from "@/lib/client-request.mjs";', 'const requestJson = (...args) => globalThis.__dispatchRegisterHooks.request(...args);')
  .replace(/["']@\/lib\/([^"'\n]+\.mjs)["']/g, (_match, name) => JSON.stringify(new URL(`../src/lib/${name}`, import.meta.url).href));
const compiled = await transform(source, { filename: 'DispatchDashboard.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Dashboard = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
after(() => { delete globalThis.__dispatchRegisterHooks; });
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const render = () => { index = 0; effects = []; return Dashboard({ user: { phone: '1234567890' } }); };
const control = label => nodes(render()).find(node => node.props?.['aria-label'] === label);
const dateInput = label => nodes(render()).find(node => node.type === 'label' && text(node).startsWith(label)).props.children.find(node => node?.type === 'input');
const button = label => nodes(render()).find(node => node.type === 'button' && text(node) === label);
const change = (label, value) => control(label).props.onChange({ target: { value } });

test('comment closure moves the selected item to Posted even if the subsequent status refresh fails', async () => {
  setup();
  const row = { id: 'closed-item', voucherGuid: 'c', voucherNumber: 'INV/123', itemName: 'Printed box', partyName: 'Buyer',
    processingState: 'REVIEW_REQUIRED', version: 2, flags: [], challanNo: '123', jobReference: '456', serialReference: '1' };
  request = async () => ({ rows: [row], page: 1, pages: 1, total: 1 });
  await loadEntries();
  await nodes(render()).find(node => node.type === 'button' && node.props['aria-pressed'] === false).props.onClick();
  const closure = nodes(render()).find(node => node.type === 'DispatchForceClose');
  assert.ok(closure);
  let payload;
  request = async (_url, options) => {
    if (options?.method === 'POST') {
      payload = JSON.parse(options.body);
      return { state: 'FORCE_CLOSED', version: 3, forceClosure: { comment: payload.comment, by: { userId: 'reviewer' } } };
    }
    throw new Error('Refresh unavailable');
  };
  await closure.props.onClose('Submitted against DN 456.');
  assert.deepEqual(payload, { action: 'force_close', version: 2, comment: 'Submitted against DN 456.' });
  const saved = nodes(render()).find(node => node.type === 'DispatchForceClose');
  assert.equal(saved.props.row.processingState, 'FORCE_CLOSED');
  assert.equal(saved.props.row.forceClosure.comment, payload.comment);
  assert.equal(button('Save & check'), undefined);
  assert.match(text(render()), /Force closed with remarks/);
});
test('buyer multi-selection reaches the server, resets pagination and clears with other filters', async () => {
  setup(); await loadEntries();
  button('Next page').props.onClick();
  const selector = nodes(render()).find(node => node.type === 'DispatchPartyFilter');
  selector.props.onChange(['VEE PEE CREATIONS PVT LTD', 'Other buyer']);
  let url;
  request = async value => { url = value; return { rows: [], page: 1, pages: 1, total: 0 }; };
  await loadEntries();
  let params = new URL(url, 'http://local').searchParams;
  assert.deepEqual(params.getAll('party'), ['VEE PEE CREATIONS PVT LTD', 'Other buyer']);
  assert.equal(params.get('page'), '1');
  button('Clear filters').props.onClick();
  await loadEntries();
  params = new URL(url, 'http://local').searchParams;
  assert.deepEqual(params.getAll('party'), []);
});

test('Save & check sends the previous-year job confirmation even when no text fields changed', async () => {
  setup();
  const row = { id: 'old-year-item', voucherGuid: 'v1521', voucherNumber: 'POPL/1521/26-27',
    itemName: 'PRINTED BOOKS', description: 'DOT TO DOT COLOURING BOOK LEVEL 1', partyName: 'Om Book International',
    processingState: 'REVIEW_REQUIRED', version: 2, flags: [], challanNo: '2308', quantity: 1113,
    jobReference: '1769', serialReference: '3436' };
  request = async () => ({ rows: [row], page: 1, pages: 1, total: 1 });
  await loadEntries();
  await nodes(render()).find(node => node.type === 'button' && node.props['aria-pressed'] === false).props.onClick();
  const confirmation = nodes(render()).find(node => node.type === 'DispatchPreviousYearJob');
  assert.ok(confirmation);
  confirmation.props.setFix(current => ({ ...current, previousYearEntryId: 3709 }));
  let payload;
  request = async (_url, options) => {
    if (options?.method === 'POST') payload = JSON.parse(options.body);
    return { ...row, state: 'READY_TO_POST', version: 3 };
  };
  await button('Save & check').props.onClick();
  assert.equal(payload.action, 'override');
  assert.equal(payload.previousYearEntryId, 3709);
  assert.deepEqual(payload.values, {});
});
const entryQuery = () => { render(); const fn = effects.find(fn => fn.toString().includes('/api/dispatch/entries?')); return fn; };
function setup() { state = []; pathname = '/dispatch/entries'; searchParams = ''; request = async url => ({ rows: [], page: Number(new URL(url, 'http://local').searchParams.get('page')), pages: 3, total: 120, states: {} }); render(); }
test('automatic posting sidebar opens a separate read-only history screen without starting the review queue', () => {
  setup(); pathname = '/dispatch/automatically-posted';
  const tree = render();
  assert.ok(nodes(tree).some(node => node.type === 'button' && node.props['aria-label'] === 'Automatically posted' && node.props.className === 'active'));
  assert.ok(nodes(tree).some(node => node.type === 'DispatchAutomaticPosted'));
  assert.equal(nodes(tree).some(node => node.type === 'DispatchRegisterAnalytics'), false);
  const queue = effects.find(fn => fn.toString().includes('/api/dispatch/review'));
  assert.equal(queue(), undefined);
});
async function loadEntries() {
  const effect = entryQuery();
  let task;
  const original = globalThis.setTimeout;
  let cleanup;
  try {
    globalThis.setTimeout = fn => { task = fn; return 0; };
    cleanup = effect();
  } finally { globalThis.setTimeout = original; }
  await task();
  return cleanup;
}

async function loadAnalytics() {
  render();
  const effect = effects.find(fn => fn.toString().includes('/api/dispatch/analytics?'));
  let task;
  const original = globalThis.setTimeout;
  try { globalThis.setTimeout = fn => { task = fn; return 0; }; effect(); }
  finally { globalThis.setTimeout = original; }
  await task();
}

test('buyer analytics update independently when the entry-page request fails; selecting all removes the buyer constraint', async () => {
  setup();
  nodes(render()).find(node => node.type === 'DispatchPartyFilter').props.onChange(['VEE PEE CREATIONS PVT LTD']);
  request = async url => {
    if (url.includes('/entries?')) throw Error('Entry page timed out');
    assert.deepEqual(new URL(url, 'http://local').searchParams.getAll('party'), ['VEE PEE CREATIONS PVT LTD']);
    return { analytics: { total: 2809 }, recorded: { posted: 3, alreadyRecorded: 80 } };
  };
  await loadEntries(); await loadAnalytics();
  let card = nodes(render()).find(node => node.type === 'DispatchRegisterAnalytics');
  assert.equal(card.props.analytics.total, 2809);
  assert.equal(card.props.recorded.alreadyRecorded, 80);
  assert.deepEqual(card.props.buyers, ['VEE PEE CREATIONS PVT LTD']);
  nodes(render()).find(node => node.type === 'DispatchPartyFilter').props.onChange(['VEE PEE CREATIONS PVT LTD', 'Other buyer'], { all: true });
  request = async url => {
    assert.deepEqual(new URL(url, 'http://local').searchParams.getAll('party'), []);
    return { analytics: { total: 5000 }, recorded: { posted: 12, alreadyRecorded: 100 } };
  };
  await loadAnalytics();
  card = nodes(render()).find(node => node.type === 'DispatchRegisterAnalytics');
  assert.equal(card.props.analytics.total, 5000);
  assert.deepEqual(card.props.buyers, []);
});

test('every register filter reaches the request; changing a filter resets pagination', async () => {
  setup();
  await loadEntries();
  button('Next page').props.onClick();
  const fields = [
    ['Search document or item', 'DN/123', 'search'], ['Search client', 'A+B', 'client'],
    ['Filter by job number', 'JOB CARD 900', 'job'], ['Sort entries by date', 'asc', 'direction'],
    ['Filter by state', 'ALREADY_RECORDED', 'state'],
  ];
  for (const [label, value, key] of fields) {
    change(label, value);
    let query;
    request = async url => { query = new URL(url, 'http://local').searchParams; return { rows: [], page: 1, pages: 3, total: 120, states: {} }; };
    await loadEntries();
    assert.equal(query.get(key), value);
    assert.equal(query.get('page'), '1');
    button('Next page').props.onClick();
  }
  dateInput('From date').props.onChange({ target: { value: '2026-04-01' } });
  dateInput('To date').props.onChange({ target: { value: '2026-04-30' } });
  request = async url => {
    const query = new URL(url, 'http://local').searchParams;
    assert.equal(query.get('from'), '2026-04-01'); assert.equal(query.get('to'), '2026-04-30');
    assert.equal(query.get('search'), 'DN/123'); assert.equal(query.get('client'), 'A+B');
    assert.equal(query.get('job'), 'JOB CARD 900'); assert.equal(query.get('state'), 'ALREADY_RECORDED');
    return { rows: [], page: 1, pages: 1, total: 0, states: {} };
  };
  await loadEntries();
});

test('Clear filters resets text, dates, state, date order, grouping and pagination', async () => {
  setup();
  change('Search document or item', 'invoice'); change('Search client', 'client'); change('Filter by job number', '900');
  change('Sort entries by date', 'asc'); change('Filter by state', 'ERROR'); change('Group entries', 'job');
  dateInput('From date').props.onChange({ target: { value: '2026-04-01' } });
  dateInput('To date').props.onChange({ target: { value: '2026-04-30' } });
  await loadEntries(); button('Next page').props.onClick();
  button('Clear filters').props.onClick();
  for (const label of ['Search document or item', 'Search client', 'Filter by job number']) assert.equal(control(label).props.value, '');
  assert.equal(dateInput('From date').props.value, ''); assert.equal(dateInput('To date').props.value, '');
  assert.equal(control('Sort entries by date').props.value, 'desc');
  assert.equal(control('Group entries').props.value, 'voucher'); assert.equal(control('Filter by state').props.value, 'ALL');
  request = async url => { assert.equal(new URL(url, 'http://local').searchParams.get('page'), '1'); return { rows: [], page: 1, pages: 1, total: 0, states: {} }; };
  await loadEntries();
});

test('newest/oldest and per-page voucher/job grouping render actual row order', async () => {
  setup();
  change('Filter by state', 'COMPLETED');
  const rows = [
    { id: 'b', voucherGuid: 'v2', voucherNumber: '2', voucherTypeName: 'Sales', voucherDate: '2026-04-02', itemName: 'NEWER', jobReference: '10', processingState: 'ALREADY_RECORDED' },
    { id: 'a', voucherGuid: 'v1', voucherNumber: '1', voucherTypeName: 'Sales', voucherDate: '2026-04-01', itemName: 'OLDER', jobReference: '2', processingState: 'POSTED' },
  ];
  request = async url => ({ rows, page: Number(new URL(url, 'http://local').searchParams.get('page')), pages: 1, total: 2, states: { POSTED: 1, ALREADY_RECORDED: 1 } });
  await loadEntries();
  const items = () => nodes(render()).find(node => node.props?.['aria-label'] === 'Dispatch items');
  assert.ok(text(items()).indexOf('NEWER') < text(items()).indexOf('OLDER'));
  change('Sort entries by date', 'asc'); await loadEntries();
  assert.ok(text(items()).indexOf('OLDER') < text(items()).indexOf('NEWER'));
  change('Group entries', 'job');
  assert.match(text(items()), /Job 2/); assert.match(text(items()), /Job 10/);
  assert.ok(text(items()).indexOf('Job 2') < text(items()).indexOf('Job 10'));
  assert.equal(button('Next page').props.disabled, true); assert.equal(button('Previous page').props.disabled, true);
});

test('Entries shows only successful entries when checked and only unsuccessful entries when unchecked', async () => {
  setup();
  assert.ok(button('Entries'));
  assert.equal(button('Review queue'), undefined);
  request = async url => {
    const params = new URL(url, 'http://local').searchParams;
    assert.equal(params.get('view'), 'entries');
    assert.equal(params.get('state'), control('Filter by state').props.value);
    assert.equal(params.get('showSuccessful'), successful().props.checked ? '1' : '0');
    return { rows: [
      { id: 'pending', voucherGuid: 'p', itemName: 'PENDING PRODUCT', processingState: 'REVIEW_REQUIRED' },
      { id: 'posted', voucherGuid: 'r', itemName: 'POSTED PRODUCT', processingState: 'POSTED' },
    ], page: 1, pages: 1, total: 2, states: { REVIEW_REQUIRED: 1, POSTED: 1 } };
  };
  const successful = () => nodes(render()).find(node => node.type === 'label' && text(node).includes('Show Successful Entries')).props.children.find(node => node?.type === 'input');
  assert.equal(successful().props.checked, false);
  successful().props.onChange({ target: { checked: true } });
  await loadEntries();
  let items = text(nodes(render()).find(node => node.props?.['aria-label'] === 'Dispatch items'));
  assert.doesNotMatch(items, /PENDING PRODUCT/);
  assert.match(items, /POSTED PRODUCT/);
  assert.equal(control('Filter by state').props.value, 'ALL');
  successful().props.onChange({ target: { checked: false } });
  await loadEntries();
  items = text(nodes(render()).find(node => node.props?.['aria-label'] === 'Dispatch items'));
  assert.match(items, /PENDING PRODUCT/);
  assert.doesNotMatch(items, /POSTED PRODUCT/);
  button('Clear filters').props.onClick();
  assert.equal(successful().props.checked, false);
  assert.match(text(control('Filter by state')), /All pending work/);
  assert.match(text(control('Filter by state')), /Review required/);
});

test('older cancelled results cannot overwrite a newer filter response', async () => {
  setup();
  let resolveOld;
  request = () => new Promise(resolve => { resolveOld = resolve; });
  const effect = entryQuery();
  let task;
  const original = globalThis.setTimeout;
  globalThis.setTimeout = fn => { task = fn; return 0; };
  const cleanup = effect();
  globalThis.setTimeout = original;
  const pending = task();
  cleanup();
  change('Search client', 'Newest client');
  request = async () => ({ rows: [], page: 1, pages: 1, total: 7, states: {} });
  await loadEntries();
  resolveOld({ rows: [], page: 1, pages: 1, total: 99, states: {} });
  await pending;
  assert.match(text(render()), /7 matching entries/);
  assert.doesNotMatch(text(render()), /99 matching entries/);
});

test('entry view cleanup retires results without sending a native fetch abort', async () => {
  setup();
  let resolve, options, calls = 0;
  request = (_url, value) => { calls++; options = value; return new Promise(done => { resolve = done; }); };
  const effect = entryQuery();
  let task;
  const original = globalThis.setTimeout;
  let cleanup;
  try {
    globalThis.setTimeout = fn => { task = fn; return 0; };
    cleanup = effect();
  } finally { globalThis.setTimeout = original; }
  const pending = task();
  assert.equal(calls, 1);
  assert.equal(options?.signal, undefined, 'filter cleanup must not propagate a native abort into fetch');
  cleanup();
  resolve({ rows: [], page: 1, pages: 1, total: 99, states: {} });
  await pending;
  assert.doesNotMatch(text(render()), /99 matching entries/);
});

test('entry request timeouts still display an error and end the loader', async () => {
  setup();
  request = async () => { throw Object.assign(new Error('Request timed out. Refresh to check the latest status.'), { code: 'REQUEST_TIMEOUT' }); };
  await loadEntries();
  assert.match(text(render()), /Request timed out/);
  assert.ok(nodes(render()).some(node => node.props?.role === 'alert'));
  assert.equal(nodes(render()).some(node => node.type === 'DispatchLoading' && node.props.label === 'Loading dispatch entries...'), false);
});

test('background queue cleanup stops future checks without aborting or replaying its accepted POST', async () => {
  setup();
  let resolve;
  const requests = [];
  request = (url, options) => { requests.push({ url, options }); return new Promise(done => { resolve = done; }); };
  render();
  const effect = effects.find(fn => fn.toString().includes('/api/dispatch/review'));
  const original = globalThis.setTimeout;
  const tasks = [];
  try {
    globalThis.setTimeout = fn => { tasks.push(fn); return 0; };
    const cleanup = effect();
    const pending = tasks[0]();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].options.method, 'POST');
    assert.equal(requests[0].options.signal, undefined);
    cleanup();
    assert.equal(requests[0].options.isActive(), false);
    resolve({ results: [{ id: 'completed-in-background' }] });
    await pending;
    assert.equal(tasks.length, 1, 'no new queue timer after cleanup');
    assert.equal(requests.length, 1, 'accepted work must not be replayed or start a stale status read');
  } finally { globalThis.setTimeout = original; }
});

test('status effect disposed before starting does not issue a stale request', async () => {
  setup();
  let calls = 0;
  request = async () => { calls++; return {}; };
  render();
  const effect = effects.find(fn => fn.toString().includes('Promise.resolve'));
  const cleanup = effect(); cleanup();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 0);
});

test('legacy review link uses the unified entries screen and preserves recorded status filters', async () => {
  setup(); pathname = '/dispatch/review-queue';
  change('Filter by state', 'ALREADY_RECORDED');
  request = async url => {
    const query = new URL(url, 'http://local').searchParams;
    assert.equal(query.get('view'), 'entries'); assert.equal(query.get('state'), 'ALREADY_RECORDED');
    return { rows: [{ id: 'recorded', voucherGuid: 'v1', voucherNumber: 'INV/123', voucherDate: '2026-04-02', itemName: 'RECORDED ITEM', processingState: 'ALREADY_RECORDED' }], page: 1, pages: 1, total: 1, states: { ALREADY_RECORDED: 1 } };
  };
  await loadEntries();
  assert.match(text(render()), /1 matching entries/);
  assert.match(text(nodes(render()).find(node => node.props?.['aria-label'] === 'Dispatch items')), /RECORDED ITEM/);
  assert.ok(nodes(render()).some(node => node.type === 'h2' && text(node) === 'Dispatch entries'));
  button('Clear filters').props.onClick();
  assert.equal(control('Filter by state').props.value, 'ALL');
  assert.match(text(control('Filter by state')), /All statuses/);
  request = async url => {
    assert.equal(new URL(url, 'http://local').searchParams.get('state'), 'ALL');
    return { rows: [{ id: 'pending', voucherGuid: 'v2', itemName: 'PENDING ITEM', processingState: 'REVIEW_REQUIRED' }], page: 1, pages: 1, total: 1, states: { REVIEW_REQUIRED: 1 } };
  };
  await loadEntries();
  assert.match(text(nodes(render()).find(node => node.props?.['aria-label'] === 'Dispatch items')), /PENDING ITEM/);
  assert.doesNotMatch(text(render()), /RECORDED ITEM/);
  assert.ok(nodes(render()).some(node => node.type === 'h2' && text(node) === 'Dispatch entries'));
});

test('review queue displays each explicit terminal status instead of hiding returned server rows', async () => {
  for (const [filter, actual] of [['COMPLETED', 'POSTED'], ['POSTED', 'POSTED'], ['REJECTED', 'REJECTED'], ['SOURCE_OPTIONAL', 'SOURCE_OPTIONAL']]) {
    setup(); pathname = '/dispatch/review-queue';
    change('Filter by state', filter);
    request = async () => ({ rows: [{ id: 'r', voucherGuid: 'v', itemName: 'STATUS MATCH', processingState: actual }], page: 1, pages: 1, total: 1, states: { [actual]: 1 } });
    await loadEntries();
    assert.match(text(nodes(render()).find(node => node.props?.['aria-label'] === 'Dispatch items')), /STATUS MATCH/, filter);
  }
});

test('Entries filters missing JC assignments and exports the same scope without a second editor', async () => {
  setup(); searchParams = 'missingJob=1';
  assert.equal(button('Missing JOB / JC'), undefined);
  assert.equal(button('Missing entries report'), undefined);
  request = async url => {
    const params = new URL(url, 'http://local').searchParams;
    assert.equal(params.get('missingJob'), '1');
    if (url.includes('/analytics?')) return { analytics: { total: 2 }, recorded: { posted: 0, alreadyRecorded: 0 } };
    return { rows: [
      { id: 'unknown', voucherGuid: 'u', itemName: 'NEEDS JC', processingState: 'REVIEW_REQUIRED' },
      { id: 'suggested', voucherGuid: 's', itemName: 'UNCONFIRMED JC', processingState: 'REVIEW_REQUIRED', suggestedMatch: { jobCardNo: 1118 } },
      { id: 'resolved', voucherGuid: 'r', itemName: 'ALREADY ASSIGNED', jobReference: '1118', processingState: 'REVIEW_REQUIRED' },
      { id: 'rejected', voucherGuid: 'x', itemName: 'REJECTED SOURCE', processingState: 'REJECTED' },
      { id: 'charge', voucherGuid: 'c', itemName: 'FREIGHT CHARGE', quantityRole: 'charge_only', processingState: 'REVIEW_REQUIRED' },
      { id: 'completed', voucherGuid: 'p', itemName: 'COMPLETED SOURCE', processingState: 'POSTED' },
    ], page: 1, pages: 1, total: 2, states: { REVIEW_REQUIRED: 2 } };
  };
  await loadEntries();
  const items = text(nodes(render()).find(node => node.props?.['aria-label'] === 'Dispatch items'));
  assert.match(items, /NEEDS JC/); assert.match(items, /UNCONFIRMED JC/);
  assert.doesNotMatch(items, /ALREADY ASSIGNED/);
  assert.doesNotMatch(items, /REJECTED SOURCE|FREIGHT CHARGE|COMPLETED SOURCE/);
  const downloads = nodes(render()).find(node => node.type === 'DispatchEntryDownloads');
  assert.equal(new URLSearchParams(downloads.props.query).get('missingJob'), '1');
  assert.equal(new URLSearchParams(downloads.props.query).get('showSuccessful'), '0');
  assert.ok(nodes(render()).some(node => node.type === 'details' && node.props.className === 'dispatch-more-filters' && node.props.open === false));
});

test('missing-JC history remains available with an explicit completed filter', async () => {
  setup(); searchParams = 'missingJob=1';
  change('Filter by state', 'COMPLETED');
  request = async () => ({ rows: [{ id: 'completed', voucherGuid: 'p', itemName: 'COMPLETED SOURCE', processingState: 'POSTED' }], page: 1, pages: 1, total: 1, states: { POSTED: 1 } });
  await loadEntries();
  assert.match(text(nodes(render()).find(node => node.props?.['aria-label'] === 'Dispatch items')), /COMPLETED SOURCE/);
});

test('Entries export retains selected clients and dates; Missing JC toggle and Clear filters reset scope and page', async () => {
  setup(); await loadEntries();
  nodes(render()).find(node => node.type === 'DispatchPartyFilter').props.onChange(['Buyer A', 'Buyer B']);
  dateInput('From date').props.onChange({ target: { value: '2026-12-01' } });
  dateInput('To date').props.onChange({ target: { value: '2026-12-25' } });
  const originalWindow = globalThis.window;
  globalThis.window = { history: { replaceState: (_state, _title, path) => { const url = new URL(path, 'http://local'); pathname = url.pathname; searchParams = url.search; } } };
  try {
    const checkbox = nodes(render()).find(node => node.type === 'label' && text(node).includes('Missing JC only'));
    nodes(checkbox).find(node => node.type === 'input').props.onChange({ target: { checked: true } });
    const downloads = () => nodes(render()).find(node => node.type === 'DispatchEntryDownloads');
    let params = new URLSearchParams(downloads().props.query);
    assert.deepEqual(params.getAll('party'), ['Buyer A', 'Buyer B']);
    assert.equal(params.get('from'), '2026-12-01'); assert.equal(params.get('to'), '2026-12-25');
    assert.equal(params.get('missingJob'), '1'); assert.equal(params.get('page'), '1');
    button('Clear filters').props.onClick();
    params = new URLSearchParams(downloads().props.query);
    assert.equal(params.has('missingJob'), false); assert.deepEqual(params.getAll('party'), []);
    assert.equal(params.get('from'), ''); assert.equal(params.get('to'), '');
  } finally { globalThis.window = originalWindow; }
});

test('Entries remains the place to edit a missing-JC item and Save & check', async () => {
  setup(); searchParams = 'missingJob=1';
  const row = { id: 'suggested', voucherGuid: 's', voucherNumber: 'INV/12', challanNo: '110', partyName: 'Buyer', description: 'PREMIUM BOTTLE BOX', itemName: 'PRINTED BOX', processingState: 'REVIEW_REQUIRED', suggestedMatch: { jobCardNo: 1118, orderId: 12 }, candidateOrders: [{ id: 12, jobCardNo: 1118, itemName: 'PREMIUM BOTTLE BOX', pendingQty: 100 }], flags: [] };
  request = async () => ({ rows: [row], page: 1, pages: 1, total: 1 });
  await loadEntries();
  await nodes(render()).find(node => node.type === 'button' && node.props['aria-pressed'] === false).props.onClick();
  assert.ok(nodes(render()).some(node => node.type === 'input' && node.props.placeholder === 'JOB number' && node.props.value === '1118'));
  assert.ok(button('Check ERP'));
  assert.ok(button('Save & check'));
  assert.equal(nodes(render()).filter(node => node.type === 'DispatchReviewSummary').length, 1);
});

test('financial-year toggle scopes Entries, analytics, buyers and downloads; resets stale dates/page and selects pending work', async () => {
  setup(); await loadEntries();
  nodes(render()).find(node => node.type === 'DispatchPartyFilter').props.onChange(['Historical Buyer']);
  dateInput('From date').props.onChange({ target: { value: '2026-12-01' } });
  dateInput('To date').props.onChange({ target: { value: '2026-12-25' } });
  const downloads = () => nodes(render()).find(node => node.type === 'DispatchEntryDownloads');
  assert.equal(downloads().props.financialYear, '2026-27');
  downloads().props.onFinancialYearChange('2025-26');
  const params = new URLSearchParams(downloads().props.query);
  assert.equal(params.get('fy'), '2025-26'); assert.equal(params.get('state'), 'PENDING');
  assert.equal(params.get('from'), ''); assert.equal(params.get('to'), '');
  assert.equal(params.get('showSuccessful'), '0'); assert.equal(params.get('page'), '1');
  assert.deepEqual(params.getAll('party'), ['Historical Buyer']);
  assert.equal(nodes(render()).find(node => node.type === 'DispatchPartyFilter').props.financialYear, '2025-26');
  request = async url => {
    assert.equal(new URL(url, 'http://local').searchParams.get('fy'), '2025-26');
    if (url.includes('/analytics?')) return { analytics: { total: 1 } };
    return { rows: [{ id: 'historical', voucherDate: '2025-12-24', itemName: 'HISTORICAL ITEM', processingState: 'REVIEW_REQUIRED', partyName: 'Historical Buyer' }], page: 1, pages: 1, total: 1 };
  };
  await loadEntries(); await loadAnalytics();
  assert.match(text(render()), /HISTORICAL ITEM/);
  button('Clear filters').props.onClick();
  assert.equal(new URLSearchParams(downloads().props.query).get('fy'), '2026-27');
});


test('queue pagination shows page size and total pages, requests the next page and stops at the last page', async () => {
  setup();
  const requested = [];
  request = async url => {
    const page = Number(new URL(url, 'http://local').searchParams.get('page'));
    requested.push(page);
    return { rows: [{ id: `page-${page}`, itemName: `Page ${page} item`, processingState: 'REVIEW_REQUIRED' }], page, pages: 2, total: 26, states: {} };
  };
  await loadEntries();
  const queue = () => nodes(render()).find(node => node.props?.className === 'dispatch-item-queue');
  assert.match(text(queue()), /1 entries on this page/);
  assert.match(text(queue()), /26 entries in total/);
  assert.match(text(queue()), /Page 1 of 2/);
  assert.equal(button('Previous page').props.disabled, true);
  assert.equal(button('Next page').props.disabled, false);
  button('Next page').props.onClick();
  assert.equal(button('Next page').props.disabled, true, 'Repeated navigation is disabled while the next query has no result');
  await loadEntries();
  assert.deepEqual(requested, [1, 2]);
  assert.match(text(queue()), /Page 2 of 2/);
  assert.equal(button('Next page').props.disabled, true);
  assert.equal(button('Previous page').props.disabled, false);
  button('Previous page').props.onClick();
  await loadEntries();
  assert.deepEqual(requested, [1, 2, 1]);
});
