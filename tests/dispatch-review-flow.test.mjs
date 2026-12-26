import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const { transform, loadBindings } = require("next/dist/build/swc");
await loadBindings();
let active;
globalThis.__dispatchHooks = {
  useRef: initial => active.useState({ current: initial })[0], useState: initial => active.useState(initial), useEffect: (effect, deps) => active.useEffect?.(effect, deps), useCallback: fn => fn, useMemo: fn => fn(),
};
let source = (await readFile(new URL("../src/components/DispatchDashboard.js", import.meta.url), "utf8"))
  .replace(/['"]@\/lib\/client-request.mjs['"]/g, JSON.stringify(new URL('../src/lib/client-request.mjs', import.meta.url).href))
  .replace('import { useCallback, useEffect, useMemo, useRef, useState } from "react";', 'const { useCallback, useEffect, useMemo, useRef, useState } = globalThis.__dispatchHooks;')
  .replace('const [entryResult, setEntryResult] = useState(null);', 'const [entryResult, setEntryResult] = useState(globalThis.__dispatchHooks.initialEntryResult || null);')
  .replace('const [loading, setLoading] = useState(true);', 'const [loading, setLoading] = useState(globalThis.__dispatchHooks.initialLoading || false);')
  .replace('const [dataLoaded, setDataLoaded] = useState(false);', 'const [dataLoaded, setDataLoaded] = useState(!globalThis.__dispatchHooks.initialLoading);')
  .replace(/import \{ ([^}]+) \} from "next\/navigation";/, 'const useRouter = () => ({}); const usePathname = () => globalThis.__dispatchHooks.pathname; const useSearchParams = () => new URLSearchParams();')
  .replace('"@/lib/dispatch-navigation.mjs"', JSON.stringify(new URL('../src/lib/dispatch-navigation.mjs', import.meta.url).href))
  .replace(/import (\w+) from ["'](?:@\/components\/[^"']+|next\/image)["'];/g, (_, name) => `const ${name} = '${name}';`)
  .replace('"@/lib/dispatch-pipeline.mjs"', JSON.stringify(new URL("../src/lib/dispatch-pipeline.mjs", import.meta.url).href))
  .replace('"@/lib/dispatch-entry-list.mjs"', JSON.stringify(new URL("../src/lib/dispatch-entry-list.mjs", import.meta.url).href))
  .replace(/["']@\/lib\/([^"'\n]+\.mjs)["']/g, (_match, name) => JSON.stringify(new URL(`../src/lib/${name}`, import.meta.url).href));
const transformed = await transform(source, { filename: "DispatchDashboard.jsx", jsc: { target: "es2022", parser: { syntax: "ecmascript", jsx: true }, transform: { react: { runtime: "automatic" } } }, module: { type: "es6" } });
const compiled = transformed.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve("react/jsx-runtime")).href));
const Dashboard = (await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`)).default;
const originalFetch = globalThis.fetch;
after(() => { globalThis.fetch = originalFetch; delete globalThis.__dispatchHooks; });
const text = node => node == null ? "" : Array.isArray(node) ? node.map(text).join("") : typeof node !== "object" ? String(node) : text(node.props?.children);
const nodes = node => node == null || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)];
const row = id => ({ id, voucherNumber: `INV/${id}`, itemName: `Item ${id}`, processingState: "READY_TO_POST", version: 2, sourceAlterId: 1, challanNo: "77", jobReference: "100", serialReference: "", linkedDnNos: "", syncMode: "LIVE", quantity: 20 });
function harness({ reportOnly = false, writesEnabled = !reportOnly, outcome = "POSTED", rowChanges = {}, detail = null, admin = false, registerRows = null, initialPath = '/dispatch/daily-dashboard', initialLoading = false, statusFailure = false, statusResponder = null, actionResponder = null, saveResponder = null, lookup = async () => ({ confirmed: false, cards: [], orders: [] }) } = {}) {
  globalThis.__dispatchHooks.pathname = initialPath;
  globalThis.__dispatchHooks.initialLoading = initialLoading;
  const originalWindow = globalThis.window;
  globalThis.window = { ...originalWindow, history: { pushState: (_state, _title, path) => { globalThis.__dispatchHooks.pathname = path; } }, location: { replace() {} } };
  let index = 0;
  const state = [], requests = [], effects = [];
  globalThis.__dispatchHooks.initialEntryResult = registerRows ? { query: 'view=entries&search=&client=&job=&from=&to=&state=ALL&hold=ALL&direction=desc&page=1&fy=2026-27&showSuccessful=0', revision: {}, rows: registerRows, total: 450, page: 1, pages: 18, states: { REVIEW_REQUIRED: 450 } } : null;
  let data = { configured: { writesEnabled }, stats: { states: {} }, connections: [], runs: [], commands: [], auditRows: [], reviewRows: [row("a"), row("b")].map(item => ({ ...item, reportOnly, ...rowChanges })), entryRows: [row("a"), row("b")].map(item => ({ ...item, reportOnly, ...rowChanges })) };
  const context = { useEffect(effect, deps) { effects.push({ effect, deps }); }, useState(initial) {
    const key = index++;
    if (!(key in state)) state[key] = initial?.reviewRows ? data : typeof initial === "function" ? initial() : initial;
    return [state[key], value => { state[key] = typeof value === "function" ? value(state[key]) : value; }];
  } };
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    if (String(url).startsWith('/api/dispatch/bridge/status') && statusFailure) throw Error('Status unavailable');
    requests.push({ url, body });
    if (body && actionResponder) { const result = await actionResponder(body, options); if (result) return result; }
    if (body?.action === 'preview_manual') {
      const values = body.corrections?.values || {};
      const valid = (values.quantity === undefined || Number(values.quantity) > 0) && (values.jobCardNo === undefined || /^[1-9]\d*$/.test(values.jobCardNo));
      return Response.json({ summary: { token: 'a'.repeat(64), version: body.version, mode: 'NEW_INVOICE', canSubmit: valid,
        documentNumber: 'a', documentQuantity: values.quantity ?? 20, additionalPhysicalQuantity: values.quantity ?? 20,
        alreadyDispatched: 0, resultingDispatched: values.quantity ?? 20, remainingQuantity: 80, issues: valid ? [] : [{ reason: 'Enter a positive quantity and valid JOB.' }] } });
    }
    if (body?.action === 'save_to_erp' && saveResponder) return saveResponder(url, options);
    if (String(url).startsWith('/api/dispatch/bridge/status') && statusResponder) return statusResponder(url, options);
    if (String(url).startsWith('/api/dispatch/job-lookup')) return Response.json(await lookup(url, options));
    if (String(url).startsWith('/api/dispatch/review')) return Response.json({ results: Array.from({ length: 5 }, (_, i) => ({ id: `other-${i}` })) });
    if (["post", "save_to_erp"].includes(body?.action)) data = { ...data, reviewRows: [{ ...data.reviewRows[0], processingState: outcome }, data.reviewRows[1]] };
    if (!body && /^\/api\/dispatch\/lines\//.test(url) && detail) return Response.json(detail);
    return Response.json(body ? { state: ["post", "save_to_erp"].includes(body.action) ? outcome : "READY_TO_POST", version: 3 } : data);
  };
  const render = () => { active = context; index = 0; effects.length = 0; return Dashboard({ user: {}, admin }); };
  const button = name => nodes(render()).find(node => node.type === "button" && text(node) === name);
  const open = async () => {
    const pipeline = nodes(render()).find(node => node.type === "DispatchPipeline");
    await pipeline.props.onReview("a");
  };
  const openFromEntries = async (id = 'a') => {
    const entries = nodes(render()).find(node => node.type === 'button' && text(node).trim() === 'Entries');
    assert.ok(entries); entries.props.onClick();
    const line = nodes(render()).find(node => node.type === 'button' && text(node).includes(`Item ${id}`));
    assert.ok(line); await line.props.onClick();
  };
  const confirmSummary = async () => {
    const summary = nodes(render()).find(node => node.type === 'DispatchManualSummary');
    if (summary?.props.summary?.canSubmit) await summary.props.onConfirm();
  };
  return { render, button, open, openFromEntries, requests, confirmSummary, initialEffect: () => { render(); return effects.find(item => item.effect.toString().includes('requestJson(statusUrl)')).effect; }, lookupEffect: () => { render(); return effects.find(item => item.effect.toString().includes("jobLookupRequest")).effect; }, backgroundEffect: () => { render(); return effects.find(item => item.deps.length === 4).effect; } };
}

test('a verified source recheck resets pagination and shows the selected entry with a green check', async () => {
  const changed = { ...row('a'), processingState: 'SOURCE_CHANGED_AFTER_POST', erpTransactionId: 44 };
  const app = harness({ initialPath: '/dispatch/entries', registerRows: [changed],
    rowChanges: { processingState: 'SOURCE_CHANGED_AFTER_POST', erpTransactionId: 44 },
    detail: { ...changed, processingState: 'ALREADY_RECORDED', version: 4 } });
  app.button('Next page').props.onClick();
  assert.match(text(app.render()), /Loading page 2/);
  await nodes(app.render()).find(node => node.type === 'button' && text(node).includes('Item a')).props.onClick();
  const amendment = nodes(app.render()).find(node => node.type === 'DispatchAmendment');
  assert.ok(amendment);
  await amendment.props.onComplete();
  assert.match(text(app.render()), /Loading page 1/);
  const successful = nodes(app.render()).find(node => node.type === 'label' && text(node).includes('Show Successful Entries'));
  assert.equal(nodes(successful).find(node => node.type === 'input').props.checked, true);
  assert.ok(nodes(app.render()).some(node => node.type === 'i' && text(node) === '✓'));
  assert.ok(!nodes(app.render()).some(node => node.type === 'DispatchAmendment'));
});

test('dispatch URL selects Run history on first render and menu navigation changes its slug', () => {
  const app = harness({ initialPath: '/dispatch/run-history' });
  assert.equal(text(nodes(app.render()).find(node => node.type === 'h1')), 'Run history');
  app.button('Entries').props.onClick();
  assert.equal(globalThis.__dispatchHooks.pathname, '/dispatch/entries');
  globalThis.__dispatchHooks.pathname = '/dispatch/run-history';
  assert.equal(text(nodes(app.render()).find(node => node.type === 'h1')), 'Run history');
  const refreshed = harness({ initialPath: globalThis.__dispatchHooks.pathname });
  assert.equal(text(nodes(refreshed.render()).find(node => node.type === 'h1')), 'Run history');
});

test('same-customer Save sends a scoped confirmation through the normal ERP save action', async () => {
  let submitted;
  const app = harness({ rowChanges: { processingState: 'REVIEW_REQUIRED', partyName: 'Pacxgen International (U.P)', serialReference: '101',
    flags: [{ code: 'party_name_mismatch', severity: 'block' }],
    proposedPayloads: [{ dispatchOrderId: 1506, jobCardNo: 100, partyName: 'PACXGEN INTERNATIONAL' }] },
    saveResponder: async (_url, options) => { submitted = JSON.parse(options.body); return Response.json({ state: 'POSTED', version: 4, erpTransactionId: 91 }); } });
  await app.open();
  const confirm = app.button('Yes, same customer - save it');
  assert.ok(confirm);
  assert.equal(submitted, undefined);
  await confirm.props.onClick();
  await app.confirmSummary();
  assert.equal(submitted.action, 'save_to_erp');
  assert.deepEqual(submitted.corrections.sameCustomer, { orderId: 1506, partyName: 'PACXGEN INTERNATIONAL' });
  assert.equal(submitted.corrections.values.partyName, undefined);
});

test('Approve and submit explicitly accepts the displayed review without changing ordinary Save behavior', async () => {
  let submitted;
  const app = harness({ rowChanges: { processingState: 'REVIEW_REQUIRED',
    flags: [{ code: 'qty_exceeds_order', severity: 'block' }] },
    detail: { ...row('a'), processingState: 'REVIEW_REQUIRED', flags: [{ code: 'qty_exceeds_order', severity: 'block' }] },
    saveResponder: async (_url, options) => { submitted = JSON.parse(options.body); return Response.json({ state: 'POSTED', version: 4, erpTransactionId: 91 }); } });
  await app.open();
  const approve = app.button('Approve & submit');
  assert.ok(approve, nodes(app.render()).filter(node => node.type === 'button').map(text).join(' | '));
  await approve.props.onClick();
  await app.confirmSummary();
  assert.equal(submitted.action, 'save_to_erp');
  assert.equal(submitted.manualApproval, true);
  assert.equal(submitted.corrections.values.quantity, '20');
  assert.equal(submitted.corrections.values.jobCardNo, '100');
  assert.equal(submitted.corrections.note, undefined);
  assert.ok(nodes(app.render()).some(node => node.type === 'div' && node.props.className === 'dispatch-save-notification'));
});

test('manual approval submits a corrected JOB for server verification even when the editor lookup is unavailable', async () => {
  let submitted;
  const app = harness({ detail: row('a'), saveResponder: async (_url, options) => {
    submitted = JSON.parse(options.body);
    return Response.json({ state: 'POSTED', version: 4, erpTransactionId: 91 });
  } });
  await app.open();
  nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog').props.searchJob('901');
  assert.equal(app.button('Approve & submit').props.disabled, false);
  await app.button('Approve & submit').props.onClick();
  await app.confirmSummary();
  assert.equal(submitted.manualApproval, true);
  assert.equal(submitted.corrections.values.jobCardNo, '901');
});

test('manual summary blocks blank or zero quantities without sending an ERP save', async () => {
  for (const quantity of ['', '0']) {
    const app = harness({ detail: row('a') }); await app.open();
    nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog').props.setFix(current => ({ ...current, quantity }));
    await app.button('Approve & submit').props.onClick();
    const summary = nodes(app.render()).find(node => node.type === 'DispatchManualSummary').props.summary;
    assert.equal(summary.canSubmit, false);
    assert.equal(app.requests.some(request => request.body?.action === 'save_to_erp'), false);
  }
});

test('ERP rejection of a direct manual submission displays recorded approval and the actual rejection', async () => {
  const app = harness({ saveResponder: async () => Response.json({ state: 'REVIEW_REQUIRED', version: 4,
    manualSubmission: { status: 'REJECTED', error: 'ERP rejected the selected JOB' } }) });
  await app.open();
  await app.button('Approve & submit').props.onClick();
  await app.confirmSummary();
  const result = nodes(app.render()).find(node => node.type === 'DispatchSaveOutcomeDialog').props.result;
  assert.match(result.title, /Manually approved - ERP rejected/);
  assert.deepEqual(result.issues, ['ERP rejected the selected JOB']);
  assert.equal(result.success, false);
  assert.ok(!nodes(app.render()).some(node => node.props?.className === 'dispatch-save-notification'));
});

test('a blocked ERP save opens a separate reason popup, including each retry from the details dialog', async () => {
  const app = harness({ saveResponder: async () => Response.json({ state: 'REVIEW_REQUIRED', flags: [
    { code: 'missing_dispatch_order', reason: 'No dispatch order matches JC 100 / S.No 2813.' },
    { code: 'missing_chalan', reason: 'Challan number is missing.' },
  ] }) });
  await app.open();
  await app.button('Save & check').props.onClick();
  await app.confirmSummary();
  const outcome = () => nodes(app.render()).find(node => node.type === 'DispatchSaveOutcomeDialog');
  assert.deepEqual(outcome().props.result.issues, ['No dispatch order matches JC 100 / S.No 2813.', 'Challan number is missing.']);
  assert.equal(outcome().props.result.voucher, 'INV/a');
  assert.equal(nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog').props.result, null);
  outcome().props.onFix();
  const details = nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog');
  assert.ok(details.props.result);
  await details.props.onSave();
  await app.confirmSummary();
  assert.ok(outcome().props.result, 'Every unsuccessful Save opens the reason popup again');
  outcome().props.onClose();
  assert.equal(outcome().props.result, null);
  assert.equal(nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog').props.result, null);
});

test('server validation and local quantity errors both open the failure popup with a reason', async () => {
  const app = harness({ detail: row('a'), saveResponder: async () => Response.json({ error: 'Required details missing', issues: [{ message: 'Supply the JOB number.' }] }, { status: 400 }) });
  await app.open();
  await app.button('Save & check').props.onClick();
  await app.confirmSummary();
  let popup = nodes(app.render()).find(node => node.type === 'DispatchSaveOutcomeDialog');
  assert.deepEqual(popup.props.result.issues, ['Supply the JOB number.']);
  assert.equal(popup.props.result.canEdit, true);
  popup.props.onFix();
  const details = nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog');
  details.props.setFix(current => ({ ...current, quantity: '0' }));
  const before = app.requests.filter(request => request.body?.action === 'save_to_erp').length;
  await nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog').props.onSave();
  await app.confirmSummary();
  popup = nodes(app.render()).find(node => node.type === 'DispatchSaveOutcomeDialog');
  assert.match(popup.props.result.issues[0], /quantity greater than zero/);
  assert.equal(app.requests.filter(request => request.body?.action === 'save_to_erp').length, before);
});

test('an uncertain save connection opens verification feedback instead of suggesting another dispatch', async () => {
  const app = harness({ detail: row('a'), saveResponder: async () => { throw new TypeError('Failed to fetch'); } });
  await app.open();
  await app.button('Save & check').props.onClick();
  await app.confirmSummary();
  const popup = nodes(app.render()).find(node => node.type === 'DispatchSaveOutcomeDialog');
  assert.equal(popup.props.result.canEdit, false);
  assert.match(popup.props.result.issues.join(' '), /Check the latest ERP status before sending this entry again/);
  assert.match(popup.props.result.issues.join(' '), /Failed to fetch/);
});

test('verified ERP save shows success without a failure popup', async () => {
  const app = harness({ saveResponder: async () => Response.json({ state: 'POSTED', erpTransactionId: 3059 }) });
  await app.open();
  await app.button('Save & check').props.onClick();
  await app.confirmSummary();
  assert.equal(nodes(app.render()).find(node => node.type === 'DispatchSaveOutcomeDialog').props.result, null);
  assert.match(text(app.render()), /Successfully saved in ERP/);
});

test('icon navigation stays available with accessible labels and no top Menu button', () => {
  const app = harness({ initialPath: '/dispatch/entries' });
  const tree = nodes(app.render());
  const sidebar = tree.find(node => node.type === 'aside');
  assert.equal(sidebar.props.hidden, undefined);
  assert.equal(sidebar.props['aria-label'], 'Main navigation');
  assert.ok(tree[0].props.className.includes('dispatch-icon-navigation'));
  assert.equal(tree.some(node => node.props?.className === 'dispatch-menu-toggle'), false);
  assert.equal(app.button('Daily dashboard').props['aria-label'], 'Daily dashboard');
  assert.equal(app.button('Entries').props.title, 'Entries');
  app.button('Daily dashboard').props.onClick();
  assert.equal(globalThis.__dispatchHooks.pathname, '/dispatch/daily-dashboard');
});

test('Entries has a single workspace with its counts and no testing reconciliation banner', () => {
  const app = harness({ initialPath: '/dispatch/entries' });
  const tree = nodes(app.render());
  assert.equal(tree.filter(node => node.type === 'DispatchReconciliationSummary').length, 0);
  const workspace = tree.find(node => node.type === 'section' && node.props?.className?.includes('dispatch-entry-workspace'));
  assert.equal(nodes(workspace).filter(node => node.type === 'DispatchRegisterAnalytics').length, 1);
  assert.equal(tree.filter(node => node.props?.className?.includes('dispatch-health-banner')).length, 0);
});

test('initial dispatch load shows a loader instead of disconnected or empty-history messages', async () => {
  const app = harness({ initialPath: '/dispatch/run-history', initialLoading: true });
  let tree = app.render();
  assert.ok(nodes(tree).some(node => node.type === 'DispatchLoading'));
  assert.doesNotMatch(text(tree), /Tally bridge not connected|No runs received yet/);
  assert.ok(!nodes(tree).some(node => node.type === 'DispatchSyncHistory'));
  const cleanup = app.initialEffect()();
  await new Promise(resolve => setImmediate(resolve));
  tree = app.render();
  assert.ok(!nodes(tree).some(node => node.type === 'DispatchLoading'));
  assert.ok(nodes(tree).some(node => node.type === 'DispatchSyncHistory'));
  cleanup();
});

test('failed initial dispatch load ends the loader and does not pretend empty data was loaded', async () => {
  const app = harness({ initialPath: '/dispatch/run-history', initialLoading: true, statusFailure: true });
  const cleanup = app.initialEffect()();
  await new Promise(resolve => setImmediate(resolve));
  const tree = app.render();
  assert.match(text(tree), /Status unavailable/);
  assert.ok(!nodes(tree).some(node => node.type === 'DispatchLoading'));
  assert.doesNotMatch(text(tree), /No runs received yet|Tally bridge not connected/);
  assert.equal(app.button('Refresh data').props.disabled, false);
  cleanup();
});

test('daily and gap reports mount before connection status resolves and survive its failure', async () => {
  for (const path of ['/dispatch/daily-dashboard', '/dispatch/sequential-gaps']) {
    const app = harness({ initialPath: path, initialLoading: true, statusFailure: true });
    assert.ok(nodes(app.render()).some(node => node.type === 'DispatchPipeline'), 'report can begin its own reads immediately');
    const cleanup = app.initialEffect()();
    await new Promise(resolve => setImmediate(resolve));
    const tree = app.render();
    assert.match(text(tree), /Connection status is unavailable/);
    assert.ok(nodes(tree).some(node => node.type === 'DispatchPipeline'), 'timeout cannot blank the report');
    assert.doesNotMatch(text(tree), /Tally bridge not connected/);
    const before = nodes(tree).find(node => node.type === 'DispatchPipeline').props.revision;
    await app.button('Refresh data').props.onClick();
    assert.ok(nodes(app.render()).find(node => node.type === 'DispatchPipeline').props.revision > before, 'refresh retries reports even if connection status fails again');
    cleanup();
  }
});

test('daily initial load uses only connection summary rather than full audit history', async () => {
  const app = harness({ initialPath: '/dispatch/daily-dashboard', initialLoading: true });
  const cleanup = app.initialEffect()();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(app.requests.some(request => request.url === '/api/dispatch/bridge/status?summary=1'));
  assert.ok(!app.requests.some(request => request.url === '/api/dispatch/bridge/status'));
  cleanup();
});

test('a status refresh keeps the loaded paginated register visible instead of falling back to recent rows', async () => {
  const app = harness({ registerRows: [row('older-invoice')] });
  await app.openFromEntries('older-invoice');
  assert.match(text(app.render()), /450 matching entries/);
  assert.match(text(app.render()), /Page 1 of 18/);
  assert.ok(!nodes(app.render()).some(node => node.type === 'button' && text(node).includes('Item b')));
  await app.button('Refresh data').props.onClick();
  assert.match(text(app.render()), /450 matching entries/);
  assert.equal(nodes(app.render()).find(node => node.type === 'DispatchSource').props.lineId, 'older-invoice');
});

test('background review checks other entries without reloading the open editor or resetting typed corrections', async t => {
  const app = harness({ rowChanges: { jobReference: '', reportOnly: true }, detail: { ...row('a'), jobReference: '', reportOnly: true } });
  await app.open();
  const input = nodes(app.render()).find(node => node.type === 'input' && node.props.placeholder === 'JOB number');
  input.props.onChange({ target: { value: '900' } });
  const before = nodes(app.render()).find(node => node.type === 'DispatchSource');
  app.requests.length = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cleanup = app.backgroundEffect()();
  try {
    t.mock.timers.tick(1000);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(app.requests.some(request => request.url.includes('/api/dispatch/review?exclude=a')));
    assert.ok(!app.requests.some(request => request.url === '/api/dispatch/bridge/status'));
    const tree = nodes(app.render());
    assert.equal(tree.find(node => node.type === 'input' && node.props.placeholder === 'JOB number').props.value, '900');
    assert.equal(tree.find(node => node.type === 'DispatchSource').key, before.key);
  } finally { cleanup(); }
});

test('background review pauses hidden tabs and backs off empty queues to two minutes', async t => {
  const originalDocument = globalThis.document;
  globalThis.document = { hidden: true };
  t.after(() => { if (originalDocument === undefined) delete globalThis.document; else globalThis.document = originalDocument; });
  const app = harness();
  await app.open();
  const fetch = globalThis.fetch;
  let checks = 0;
  globalThis.fetch = (url, options) => String(url).startsWith('/api/dispatch/review')
    ? (checks++, Promise.resolve(Response.json({ results: [] }))) : fetch(url, options);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cleanup = app.backgroundEffect()();
  try {
    t.mock.timers.tick(1000); await new Promise(resolve => setImmediate(resolve));
    assert.equal(checks, 0);
    globalThis.document.hidden = false;
    t.mock.timers.tick(60000); await new Promise(resolve => setImmediate(resolve));
    assert.equal(checks, 1);
    t.mock.timers.tick(59999); await new Promise(resolve => setImmediate(resolve));
    assert.equal(checks, 1);
    t.mock.timers.tick(1); await new Promise(resolve => setImmediate(resolve));
    assert.equal(checks, 2);
    t.mock.timers.tick(119999); await new Promise(resolve => setImmediate(resolve));
    assert.equal(checks, 2);
    t.mock.timers.tick(1); await new Promise(resolve => setImmediate(resolve));
    assert.equal(checks, 3);
  } finally { cleanup(); }
});

test("write and next advances only after the server confirms a completed ERP outcome", async () => {
  const app = harness(); await app.open();
  await app.button("Save & check").props.onClick();
  await app.confirmSummary();
  assert.deepEqual(app.requests.filter(item => item.body && item.body.action !== 'preview_manual').map(item => item.body.action), ["save_to_erp"]);
  assert.equal(nodes(app.render()).find(node => node.type === "DispatchSource").props.lineId, "b");
  assert.ok(text(app.render()).includes("Successfully saved in ERP"));
});

test("an uncertain write remains selected for verification rather than being marked done", async () => {
  const app = harness({ outcome: "VERIFICATION_REQUIRED" }); await app.open();
  await app.button("Save & check").props.onClick();
  await app.confirmSummary();
  assert.equal(nodes(app.render()).find(node => node.type === "DispatchSource").props.lineId, "a");
  assert.ok(app.button("Verify ERP outcome"));
});

test("posting-disabled review never requests an ERP post and skip keeps the row pending", async () => {
  const app = harness({ reportOnly: true }); await app.open();
  await app.button("Save & check").props.onClick();
  await app.confirmSummary();
  assert.ok(app.requests.every(item => item.body?.action !== "post"));
  const before = app.requests.length;
  app.button("Skip for now").props.onClick();
  assert.equal(app.requests.length, before);
  assert.equal(nodes(app.render()).find(node => node.type === "DispatchSource").props.lineId, "b");
  assert.ok(text(app.render()).includes("This entry remains in Entries for review"));
});

test('the video books have distinct titles and serials even when both stock items are PRINTED BOOKS', async () => {
  const app = harness({ rowChanges: { itemName: 'PRINTED BOOKS', description: 'NURSERY MY FIRST BOOK OF ALPHABET\nISBN: 9788197584381', serialReference: '2965' } });
  await app.open();
  const list = nodes(app.render()).find(node => node.props?.['aria-label'] === 'Dispatch items');
  assert.match(text(list), /NURSERY MY FIRST BOOK OF ALPHABET/);
  assert.match(text(list), /S.No 2965/);
});

test('a stalled recheck ends its busy state, shows a local error and never posts or advances', async t => {
  let stalled = false;
  const app = harness({ reportOnly: true, actionResponder: body => stalled && body.action === 'evaluate' ? new Promise(() => {}) : null });
  await app.open(); stalled = true;
  const timeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => timeout(callback, ms === 90_000 ? 10 : ms, ...args));
  app.requests.length = 0;
  await app.button('Save & check').props.onClick();
  await app.confirmSummary();
  const panel = nodes(app.render()).find(node => node.props?.className?.includes('dispatch-resolution-panel'));
  assert.match(text(panel), /Request timed out/);
  assert.equal(app.button('Save & check').props.disabled, false);
  assert.equal(nodes(app.render()).find(node => node.type === 'DispatchSource').props.lineId, 'a');
  assert.deepEqual(app.requests.filter(item => item.body && item.body.action !== 'preview_manual').map(item => item.body.action), ['evaluate']);
});

test('recheck explains the remaining blocker beside the save controls instead of implying completion', async () => {
  let rechecking = false;
  const app = harness({ reportOnly: true, actionResponder: body => rechecking && body.action === 'evaluate'
    ? Response.json({ state: 'REVIEW_REQUIRED', version: 3, flags: [{ severity: 'block', reason: 'ERP dispatch order is missing for JOB 1552.' }] }) : null });
  await app.open(); rechecking = true;
  await app.button('Save & check').props.onClick();
  await app.confirmSummary();
  const panel = nodes(app.render()).find(node => node.props?.className?.includes('dispatch-resolution-panel'));
  const popup = nodes(app.render()).find(node => node.type === 'dialog');
  assert.ok(popup);
  assert.equal(popup.props['aria-modal'], 'true');
  assert.match(text(popup), /Review still required/);
  assert.match(text(popup), /ERP dispatch order is missing for JOB 1552/);
  assert.doesNotMatch(text(panel), /Saved result:|Still held:/);
  assert.equal(nodes(app.render()).some(node => node.props?.className === 'dispatch-result-message'), false);
  app.button('Continue reviewing').props.onClick();
  assert.equal(nodes(app.render()).some(node => node.type === 'dialog'), false);
  assert.equal(nodes(app.render()).find(node => node.type === 'DispatchSource').props.lineId, 'a');
});

test('source review requires explicit confirmation and sends a read-only save even on a live entry', async () => {
  const app = harness({ rowChanges: { reviewHold: { manualApprovalRequired: true } } });
  await app.open();
  const label = nodes(app.render()).find(node => node.type === 'label' && text(node).includes('Confirm source review'));
  const confirmation = nodes(label).find(node => node.type === 'input' && node.props.type === 'checkbox');
  assert.ok(confirmation);
  assert.equal(confirmation.props.checked, false);
  confirmation.props.onChange({ target: { checked: true } });
  await app.button('Confirm source & check').props.onClick();
  const payload = app.requests.find(request => request.body?.action === 'override')?.body;
  assert.equal(payload.confirmSourceReview, true);
  assert.equal(payload.processWithUpload, false);
  assert.ok(!app.requests.some(request => request.body?.action === 'post'));
});


test('opening a missing-reference row automatically loads ERP job and serial suggestions', async () => {
  const detail = { ...row('a'), processingState: 'REVIEW_REQUIRED', jobReference: '', serialReference: '',
    suggestedMatch: { jobCardNo: 900, orderId: 12, serialReference: '101' },
    candidateOrders: [{ id: 12, jobCardNo: 900, itemName: 'KING QUEEN' }] };
  const app = harness({ rowChanges: { processingState: 'REVIEW_REQUIRED', jobReference: '', serialReference: '' }, detail });
  await app.open();
  assert.deepEqual(app.requests.filter(request => request.body).map(request => request.body.action), ['evaluate']);
  const inputs = nodes(app.render()).filter(node => node.type === 'input');
  assert.ok(inputs.some(input => input.props.value === '900'));
  assert.ok(inputs.some(input => input.props.value === '101'));
  assert.ok(text(app.render()).includes('Suggested from ERP'));
  assert.ok(!app.requests.some(request => request.body?.action === 'post'));
});

test('opening an already recorded missing-reference invoice removes it from pending review', async () => {
  const detail = { ...row('a'), processingState: 'ALREADY_RECORDED', jobReference: '', erpTransactionId: 44,
    flags: [{ code: 'chalan_date_mismatch', severity: 'visibility', reason: 'Different date' }] };
  const app = harness({ rowChanges: { processingState: 'REVIEW_REQUIRED', jobReference: '', serialReference: '' }, detail });
  await app.open();
  assert.ok(!nodes(app.render()).some(node => node.type === 'DispatchSource' && node.props.lineId === 'a'));
  assert.deepEqual(app.requests.filter(request => request.body).map(request => request.body.action), ['evaluate']);
});


test('an entry recognized in ERP leaves the unsuccessful list after evaluation without posting', async () => {
  const detail = { ...row('a'), challanNo: '', processingState: 'ALREADY_RECORDED',
    existingDispatch: { challanNo: '110', invoiceNo: '772/2026-27' }, erpTransactionId: 44 };
  const app = harness({ rowChanges: { processingState: 'UNPROCESSED', challanNo: '' }, detail });
  await app.openFromEntries();
  assert.deepEqual(app.requests.filter(request => request.body).map(request => request.body.action), ['evaluate']);
  assert.ok(!nodes(app.render()).some(node => node.type === 'DispatchSource' && node.props.lineId === 'a'));
  assert.ok(!app.requests.some(request => request.body?.action === 'post'));
});

test('register exposes job, date and status filters, grouping and a clear pending reason', async () => {
  const app = harness({ rowChanges: { voucherDate: '2026-10-29', processingState: 'REVIEW_REQUIRED', flags: [{ severity: 'block', reason: 'Missing challan number' }] } });
  app.button('Entries').props.onClick();
  const field = label => nodes(app.render()).find(node => node.props?.['aria-label'] === label);
  assert.ok(field('Filter by job number'));
  assert.equal(nodes(app.render()).filter(node => node.type === 'input' && node.props.type === 'date').length, 2);
  assert.ok(text(app.render()).includes('Missing challan number'));
  assert.ok(text(app.render()).includes('Job 100'));
  field('Group entries').props.onChange({ target: { value: 'job' } });
  assert.ok(nodes(app.render()).some(node => node.type === 'strong' && text(node) === 'Job 100'));
  field('Filter by state').props.onChange({ target: { value: 'PENDING' } });
  assert.ok(text(app.render()).includes('Item a'));
  field('Filter by job number').props.onChange({ target: { value: '999' } });
  assert.ok(!text(app.render()).includes('Item a'));
  app.button('Clear filters').props.onClick();
  assert.ok(text(app.render()).includes('Item a'));
  assert.equal(field('Filter by job number').props.value, '');
});

test('review edits prefilled references in one panel and keeps repeated source evidence collapsed', async () => {
  const app = harness({ reportOnly: true, rowChanges: { challanNo: '2103', jobReference: '1552', serialReference: '2965',
    description: 'NURSERY MY FIRST BOOK OF ALPHABET\nS.No 2965, JOB 1552',
    automaticMatch: { jobCardNo: 1552, orderId: 12 }, suggestedMatch: { jobCardNo: 1552, orderId: 12 },
    candidateOrders: [{ id: 12, jobCardNo: 1552, itemName: 'Alphabet' }] } });
  await app.open();
  let tree = nodes(app.render());
  const panels = tree.filter(node => node.props?.className?.includes('dispatch-resolution-panel'));
  assert.equal(panels.length, 1);
  const header = tree.find(node => node.props?.className === 'dispatch-selected-entry');
  assert.equal(text(nodes(header).find(node => node.type === 'h2')), 'NURSERY MY FIRST BOOK OF ALPHABET');
  assert.doesNotMatch(text(header), /S.No 2965|JOB 1552/);
  const form = nodes(panels[0]).find(node => node.props?.className === 'dispatch-fix-form');
  const inputs = nodes(form).filter(node => node.type === 'input');
  assert.equal(inputs.filter(node => node.props.value === '2103').length, 1);
  assert.equal(inputs.filter(node => node.props.value === '1552').length, 1);
  assert.equal(inputs.filter(node => node.props.value === '2965').length, 1);
  const evidence = tree.filter(node => node.type === 'details' && node.props.className?.includes('dispatch-review-evidence'));
  assert.equal(evidence.length, 1);
  assert.ok(tree.findIndex(node => node.type === 'DispatchSource') < tree.findIndex(node => node.props?.className?.includes('dispatch-resolution-panel')), 'Tally evidence and corrections are available together');
  assert.ok(evidence.every(node => !node.props.open));
  assert.doesNotMatch(text(app.render()), /Source field summary|Edit other fields|3 · MISSING/);
  assert.equal(app.button('Recheck rules'), undefined, 'unchanged Save already rechecks the entry');
  inputs.find(node => node.props.value === '2103').props.onChange({ target: { value: '2104' } });
  nodes(app.render()).find(node => node.type === 'input' && node.props.value === '2965').props.onChange({ target: { value: '2966' } });
  await app.button('Save & check').props.onClick();
  await app.confirmSummary();
  const saved = app.requests.find(request => request.body?.action === 'override');
  assert.deepEqual(saved.body.values, { challanNo: '2104', serialReference: '2966' });
  assert.equal(saved.body.processWithUpload, false);
  assert.ok(!app.requests.some(request => request.body?.action === 'post'));
});

test('automatically resolved job can post without a redundant manual ERP lookup or override', async () => {
  const app = harness({ rowChanges: { jobReference: '', automaticMatch: { jobCardNo: 900, orderId: 12 }, suggestedMatch: { jobCardNo: 900, orderId: 12, serialReference: '101' }, candidateOrders: [{ id: 12, jobCardNo: 900, itemName: 'Item a' }] } });
  await app.open();
  await app.button('Save & check').props.onClick();
  await app.confirmSummary();
  assert.deepEqual(app.requests.filter(item => item.body && item.body.action !== 'preview_manual').map(item => item.body.action), ['save_to_erp']);
  assert.ok(!app.requests.some(request => request.url.includes('job-lookup')));
});

test('one Save & check submits job 305 while its preview is pending from every review entry point', async () => {
  for (const path of ['/dispatch/entries', '/dispatch/daily-dashboard', '/dispatch/sequential-gaps']) {
    const app = harness({ initialPath: path });
    if (path.endsWith('/entries')) await app.openFromEntries();
    else await app.open();
    const editor = nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog');
    editor.props.searchJob('305');
    assert.equal(nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog').props.lookup.loading, true);
    const save = app.button('Save & check');
    assert.equal(save.props.disabled, false);
    await save.props.onClick();
    await app.confirmSummary();
    const writes = app.requests.filter(request => request.body && request.body.action !== 'preview_manual');
    assert.equal(writes.length, 1, path);
    assert.equal(writes[0].body.action, 'save_to_erp');
    assert.equal(writes[0].body.corrections.values.jobCardNo, '305');
    assert.ok(!app.requests.some(request => request.url.includes('job-lookup')));
  }
});

test('serial 305 saves from the workspace with the old order cleared before the preview finishes', async () => {
  const app = harness({ rowChanges: { serialReference: '3073',
    overrides: { values: { orderId: 12 } },
    flags: [{ code: 'sno_discrepancy_doc_vs_erp', severity: 'block' }] } });
  await app.open();
  const label = nodes(app.render()).find(node => node.type === 'label' && text(node).startsWith('Serial / S.No'));
  nodes(label).find(node => node.type === 'input').props.onChange({ target: { value: '305' } });
  const editor = nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog');
  assert.equal(editor.props.fix.orderId, '');
  await app.button('Save & check').props.onClick();
  await app.confirmSummary();
  const saved = app.requests.find(request => request.body?.action === 'save_to_erp');
  assert.equal(saved.body.corrections.values.serialReference, '305');
  assert.equal(saved.body.corrections.values.orderId, null);
});

test('reused challan warning stays visible in the workspace and successful save result', async () => {
  const warning = { code: 'challan_reused_other_invoice', severity: 'visibility',
    reason: 'Warning: challan 1985, 1986 is also used on invoice 2584/2026-27. The other entries belong to different jobs.' };
  const app = harness({ rowChanges: { flags: [warning] },
    saveResponder: async () => Response.json({ state: 'POSTED', version: 4, erpTransactionId: 4000, flags: [warning] }) });
  await app.open();
  const notice = nodes(app.render()).find(node => node.type === 'p' && node.props.role === 'status' && text(node).includes('Warning: challan'));
  assert.ok(notice, 'The warning must be visible without expanding Matching notes');
  await app.button('Save & check').props.onClick();
  await app.confirmSummary();
  const result = nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog').props.result;
  assert.equal(result.success, true);
  assert.ok(result.issues.includes(warning.reason));
});

test('fetch history is reachable from Manage for administrators and hidden for other users', () => {
  const ordinary = harness();
  assert.equal(ordinary.button('Data fetch history'), undefined);
  const app = harness({ admin: true });
  assert.ok(app.button('Data fetch history'));
  app.button('Data fetch history').props.onClick();
  assert.ok(nodes(app.render()).some(node => node.type === 'DispatchFetchHistory'));
  const nav = nodes(app.render()).find(node => node.type === 'nav');
  assert.ok(text(nav).indexOf('Manage') < text(nav).indexOf('Data fetch history'));
});


test('typing job 1411 searches ERP and replaces old orders without retaining the old selection or splits', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = harness({ rowChanges: { flags: [{ code: 'ambiguous_split', severity: 'block' }], suggestedMatch: { orderId: 12 }, candidateOrders: [{ id: 12, jobCardNo: 2142, itemName: 'Old suggestion' }] },
    lookup: async () => ({ confirmed: true, cards: [], orders: [{ id: 99, jobCardNo: 1411, itemName: 'Correct 1411 order' }] }) });
  await app.open();
  const jobInput = () => nodes(app.render()).find(node => node.type === 'input' && node.props.placeholder === 'JOB number');
  jobInput().props.onChange({ target: { value: '1411' } });
  assert.ok(!text(app.render()).includes('Old suggestion'));
  assert.match(text(app.render()), /Searching ERP for Job 1411/);
  const cleanup = app.lookupEffect()();
  t.mock.timers.tick(399);
  assert.equal(app.requests.filter(item => item.url.includes('job-lookup')).length, 0);
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(app.requests.some(item => item.url.endsWith('jobNo=1411')));
  assert.match(text(app.render()), /Correct 1411 order/);
  const choices = nodes(app.render()).filter(node => node.type === 'input' && node.props.name === 'dispatch-order');
  assert.equal(choices.length, 2);
  assert.equal(choices[0].props.checked, false);
  assert.equal(choices[1].props.checked, true);
  const preview = nodes(app.render()).find(node => node.type === 'DispatchErpPreview');
  assert.equal(preview.props.lookup.orders[0].jobCardNo, 1411);
  cleanup();
});

test('obsolete ERP responses cannot replace a newer job search; empty results and failures are explicit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finishOld;
  const app = harness({ rowChanges: { flags: [{ code: 'missing_dispatch_order', severity: 'block' }] }, lookup: url => url.endsWith('1411')
    ? new Promise(resolve => { finishOld = resolve; })
    : Promise.resolve({ confirmed: false, cards: [], orders: [] }) });
  await app.open();
  const typeJob = value => nodes(app.render()).find(node => node.type === 'input' && node.props.placeholder === 'JOB number').props.onChange({ target: { value } });
  typeJob('1411');
  const cleanupOld = app.lookupEffect()();
  t.mock.timers.tick(400);
  typeJob('1412'); cleanupOld();
  const cleanupNew = app.lookupEffect()();
  t.mock.timers.tick(400);
  await new Promise(resolve => setImmediate(resolve));
  finishOld({ confirmed: true, cards: [], orders: [{ id: 99, jobCardNo: 1411, itemName: 'Stale order' }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(text(app.render()), /No exact job card found in ERP for 1412/);
  assert.ok(!text(app.render()).includes('Stale order'));
  cleanupNew();
  globalThis.fetch = async () => Response.json({ error: 'ERP unavailable' }, { status: 502 });
  app.button('Check ERP').props.onClick();
  const cleanupRetry = app.lookupEffect()();
  t.mock.timers.tick(0);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(text(app.render()), /ERP unavailable/);
  cleanupRetry();
});


test('opening an entry looks up JC plus S.No and automatically selects its unique order', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = harness({ rowChanges: { jobReference: '1483', serialReference: '2850', voucherDate: '2026-11-24', partyName: 'PRACHI', flags: [{ code: 'missing_dispatch_order', severity: 'block' }] },
    lookup: async url => new URL(url, 'http://local').searchParams.get('serialNumber') === '2850'
      ? { confirmed: true, status: 'matched', matchedOrderId: 99, cards: [], orders: [{ id: 99, jobCardNo: 1483, itemName: 'SWAR GYAN' }] }
      : { confirmed: true, status: 'order_not_found', matchedOrderId: null, cards: [], orders: [] } });
  await app.open();
  const cleanup = app.lookupEffect()();
  t.mock.timers.tick(400);
  await new Promise(resolve => setImmediate(resolve));
  const request = app.requests.find(item => item.url.includes('job-lookup'));
  const params = new URL(request.url, 'http://local').searchParams;
  assert.equal(params.get('jobNo'), '1483');
  assert.equal(params.get('serialNumber'), '2850');
  assert.equal(params.get('date'), '2026-11-24');
  assert.equal(params.get('partyName'), 'PRACHI');
  const dialog = nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog');
  assert.equal(dialog.props.fix.orderId, '99');
  assert.equal(dialog.props.lookup.status, 'matched');
  assert.ok(!app.requests.some(item => item.body?.action === 'post' || item.body?.action === 'save_to_erp'));
  cleanup();
  dialog.props.setFix(current => ({ ...current, serialReference: '2851' }));
  const cleanupNext = app.lookupEffect()();
  t.mock.timers.tick(400);
  await new Promise(resolve => setImmediate(resolve));
  const nextDialog = nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog');
  assert.equal(nextDialog.props.fix.orderId, '', 'A different S.No cannot retain the previous item order');
  assert.equal(nextDialog.props.lookup.status, 'order_not_found');
  cleanupNext();
});

test('job filter keeps ERP suggestions searchable and accepts JC prefixes and leading zeros', () => {
  const app = harness({ rowChanges: { jobReference: '', processingState: 'REVIEW_REQUIRED', suggestedMatch: { jobCardNo: 1411 } } });
  app.button('Entries').props.onClick();
  const field = () => nodes(app.render()).find(node => node.props?.['aria-label'] === 'Filter by job number');
  for (const value of ['1411', 'JC-1411', '001411']) {
    field().props.onChange({ target: { value } });
    assert.ok(text(app.render()).includes('Item a'), value);
  }
  field().props.onChange({ target: { value: '141' } });
  assert.ok(!text(app.render()).includes('Item a'), 'Numeric filters match the whole job number');
});

test('the typo editor is available before posting and saves a confirmed serial correction separately for recheck', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = { ...row('a'), jobReference: '1501', serialReference: '2882', voucherDate: '2026-11-24', partyName: 'KRIGLER',
    description: 'OUD RUHANI\nitem code:- 12004963', flags: [{ code: 'missing_dispatch_order', severity: 'block', reason: 'Check the serial reference.' }] };
  const app = harness({ rowChanges: original, detail: original, lookup: async url => {
    const params = new URL(url, 'http://local').searchParams;
    assert.equal(params.get('itemCode'), '12004963');
    return params.get('serialNumber') === '2882'
      ? { status: 'serial_mismatch', orders: [], cards: [], suggestedFmsItems: [{ serialNumber: 2886 }] }
      : { status: 'matched', orders: [{ id: 99, jobCardNo: 1501, itemName: 'OUD RUHANI' }], cards: [], matchedOrderId: 99 };
  } });
  await app.open();
  app.button('Edit quantity or other details').props.onClick();
  assert.match(text(app.render()), /This entry cannot be posted because its details do not match ERP/);
  const cleanup = app.lookupEffect()(); t.mock.timers.tick(400);
  await new Promise(resolve => setImmediate(resolve));
  let dialog = nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog');
  assert.equal(dialog.props.lookup.status, 'serial_mismatch');
  assert.equal(dialog.props.fix.serialReference, '2882');
  assert.deepEqual(dialog.props.orders, []);
  // Explicitly confirming the offered ERP serial changes only the correction draft.
  dialog.props.setFix(current => ({ ...current, serialReference: '2886', orderId: '' }));
  cleanup();
  const cleanupNext = app.lookupEffect()(); t.mock.timers.tick(400);
  await new Promise(resolve => setImmediate(resolve));
  dialog = nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog');
  assert.equal(dialog.props.fix.orderId, '99');
  await dialog.props.onRecheck();
  const saved = app.requests.find(request => request.body?.action === 'override');
  assert.equal(saved.body.values.serialReference, '2886');
  assert.equal(saved.body.values.orderId, 99);
  assert.equal(saved.body.processWithUpload, false);
  assert.equal(original.serialReference, '2882');
  assert.ok(!app.requests.some(request => ['post', 'save_to_erp'].includes(request.body?.action)));
  cleanupNext();
});


test('entries, review and received history stay available if the shared connection read fails', async () => {
  for (const path of ['/dispatch/entries', '/dispatch/review-queue', '/dispatch/fetch-history']) {
    const app = harness({ initialPath: path, initialLoading: true, statusFailure: true, admin: true });
    const cleanup = app.initialEffect()();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(text(app.render()), /Connection status is unavailable/);
    assert.doesNotMatch(text(app.render()), /Tally bridge not connected/);
    if (path.endsWith('fetch-history')) assert.ok(nodes(app.render()).some(node => node.type === 'DispatchFetchHistory'));
    else assert.ok(nodes(app.render()).some(node => node.type === 'input' && node.props['aria-label'] === 'Search document or item'));
    cleanup();
  }
});

test('a superseded status failure cannot replace a successful manual refresh', async () => {
  let rejectOld, oldSignal, calls = 0;
  const app = harness({ initialPath: '/dispatch/run-history', initialLoading: true, statusResponder: async (_url, options) => {
    if (++calls === 1) { oldSignal = options.signal; return new Promise((_resolve, reject) => { rejectOld = reject; }); }
    return Response.json({ connections: [], runs: [] });
  } });
  const cleanup = app.initialEffect()();
  await new Promise(resolve => setImmediate(resolve));
  await nodes(app.render()).find(node => node.type === 'button' && text(node).startsWith('Refresh')).props.onClick();
  assert.equal(oldSignal.aborted, false, 'superseding a status read does not abort its browser transport');
  rejectOld(Error('obsolete request timed out'));
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(text(app.render()), /obsolete request timed out/);
  assert.ok(nodes(app.render()).some(node => node.type === 'DispatchSyncHistory'));
  cleanup();
});


test('one save action lives in the review footer and explains whether it posts', async () => {
  const app = harness(); await app.open();
  const tree = nodes(app.render());
  const footer = tree.find(node => node.type === 'footer' && node.props.className === 'dispatch-review-actionbar');
  assert.ok(footer);
  assert.match(text(footer), /posts this item when all checks pass/);
  assert.equal(tree.filter(node => node.type === 'button' && text(node) === 'Save & check').length, 1);
  assert.equal(nodes(footer).filter(node => node.type === 'button' && text(node) === 'Save & check').length, 1);
  assert.doesNotMatch(text(tree.find(node => node.type === 'header' && node.props.className === 'dispatch-selected-entry')), /Save in ERP|Save & check/);
});

test('explicit save on historical source uses guarded ERP save when posting is enabled', async () => {
  const app = harness({ reportOnly: true, writesEnabled: true }); await app.open();
  await app.button('Save & check').props.onClick();
  await app.confirmSummary();
  assert.deepEqual(app.requests.filter(item => item.body && item.body.action !== 'preview_manual').map(item => item.body.action), ['save_to_erp']);
});

test('posting disabled on a live source saves the review without an ERP write', async () => {
  const app = harness({ writesEnabled: false }); await app.open();
  const footer = nodes(app.render()).find(node => node.type === 'footer');
  assert.match(text(footer), /Posting is disabled/);
  await app.button('Save & check').props.onClick();
  await app.confirmSummary();
  assert.deepEqual(app.requests.filter(item => item.body && item.body.action !== 'preview_manual').map(item => item.body.action), ['evaluate']);
});

test('manual save always shows a quantity summary and makes no ERP save request until confirmation', async () => {
  const app = harness(); await app.open();
  await app.button('Save & check').props.onClick();
  assert.deepEqual(app.requests.filter(request => request.body).map(request => request.body.action), ['preview_manual']);
  let summary = nodes(app.render()).find(node => node.type === 'DispatchManualSummary');
  assert.equal(summary.props.summary.canSubmit, true);
  summary.props.onClose();
  assert.equal(app.requests.some(request => request.body?.action === 'save_to_erp'), false);
  await app.button('Save & check').props.onClick();
  await app.confirmSummary();
  const saved = app.requests.find(request => request.body?.action === 'save_to_erp');
  assert.equal(saved.body.summaryToken, 'a'.repeat(64));
});

test('editing an entry invalidates its open quantity summary before any ERP submission', async () => {
  const app = harness(); await app.open();
  await app.button('Approve & submit').props.onClick();
  nodes(app.render()).find(node => node.type === 'DispatchErpSaveDialog').props.setFix(current => ({ ...current, quantity: '19' }));
  await nodes(app.render()).find(node => node.type === 'DispatchManualSummary').props.onConfirm();
  assert.equal(app.requests.some(request => request.body?.action === 'save_to_erp'), false);
  assert.match(text(app.render()), /entry details changed|fresh quantity summary/);
});
