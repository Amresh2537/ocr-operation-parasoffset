import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolveCompletedRows } from '../src/lib/completed-work.mjs';
import { prefetchLatestGroups, clearGroupPrefetch } from '../src/lib/group-prefetch.mjs';
const require = createRequire(import.meta.url), root = new URL('../', import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let active;
globalThis.__pendingUiHooks = Object.fromEntries(['useState', 'useRef', 'useEffect', 'useLayoutEffect', 'useCallback'].map(name => [name, (...args) => active[name](...args)]));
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
    useLayoutEffect(callback, deps) { return this.useEffect(callback, deps); },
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

test('By group Ignore requires final confirmation; Cancel keeps the entry pending', async () => {
  const group = { key: 'ignore', jobCardNumber: 118, pending: 1, fileName: 'unknown-machine.pdf' };
  const row = { id: 'ignore-row', status: 'PENDING_REVIEW', page: 1, sourceRow: 'Row 1', quantity: 20 };
  let ignored = false;
  globalThis.fetch = async (url, options) => {
    if (options?.method === 'POST') {
      assert.equal(url, '/api/entries/ignore-row/ignore');
      ignored = true;
      return Response.json({ status: 'IGNORED' });
    }
    return Response.json(url === '/api/entries/groups' ? { groups: ignored ? [] : [group] } : { rows: ignored ? [] : [row] });
  };
  const h = harness(ErpGroups, { configured: { erpLoggedIn: true, pdfWriteMode: 'live' }, onReview: () => assert.fail('Ignore needs no ERP review'), revision: 0 });
  try {
    await h.settle();
    const button = nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Ignore');
    assert.equal(button.props.disabled, false);
    await button.props.onClick();
    assert.equal(ignored, false);
    assert.match(text(h.render()), /Row 1/);
    let modal = nodes(h.render()).find(node => node.type === 'IgnoreConfirmation');
    assert.equal(modal.props.source.id, row.id);
    modal.props.onClose();
    assert.equal(nodes(h.render()).some(node => node.type === 'IgnoreConfirmation'), false);
    assert.equal(ignored, false);
    await button.props.onClick();
    modal = nodes(h.render()).find(node => node.type === 'IgnoreConfirmation');
    await modal.props.onConfirm();
    await h.settle();
    assert.equal(ignored, true);
    assert.doesNotMatch(text(h.render()), /Row 1/);
  } finally { h.dispose(); }
});

test('Combine releases its busy state after the write, without waiting for slow group refreshes', async () => {
  const group = { key:'combine', jobCardNumber:1299, pending:2, fileName:'printing.pdf' };
  const rows = [100,200].map((quantity,i) => ({ id:`combine-${i}`, quantity, page:1, sourceRow:`Page 1 Section A Row ${i+1}`, status:'PENDING_REVIEW' }));
  let combined = false;
  const deferred = [];
  globalThis.fetch = async (url, options) => {
    if (options?.method === 'POST') { assert.equal(url, '/api/entries/section-total'); combined = true; return Response.json({ id:rows[0].id, quantity:300 }); }
    const body = url === '/api/entries/groups' ? { groups:[group] } : { rows };
    if (combined) return new Promise(resolve => deferred.push(() => resolve(Response.json(body))));
    return Response.json(body);
  };
  const h = harness(ErpGroups, { configured:{ erpLoggedIn:true, pdfWriteMode:'live' }, revision:0 });
  try {
    await h.settle();
    const panel = nodes(h.render()).find(node => node.type === 'SectionTotal');
    await panel.props.onCombine({ rows:rows.map(row => ({ id:row.id })) });
    assert.equal(combined, true);
    assert.equal(nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Refresh').props.disabled, false);
    assert.deepEqual(nodes(h.render()).find(node => node.type === 'SectionTotal').props.rows, []);
    deferred.forEach(done => done());
    await h.settle();
  } finally { h.dispose(); }
});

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
    assert.doesNotMatch(text(h.render()), /Completed entries/);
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

test('By group retains the last completed group and keeps stale pending detail read-only', async () => {
  let finished = false;
  globalThis.fetch = async url => {
    if (url === '/api/entries/groups') return Response.json({
      groups: finished ? [{ key: 'a', jobCardNumber: 1182, pending: 0, saved: 1, fileName: 'printing (6).pdf', completed: { records: [{ id: 'saved', completionId: 4731, savedBy: 'MIS', quantity: 4500 }] } }] : [{ key: 'a', jobCardNumber: 1182, pending: 1, fileName: 'printing (6).pdf' }],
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
    assert.match(text(tree), /Completed group/);
    assert.match(text(tree), /ERP completion 4731/);
    assert.doesNotMatch(text(tree), /Pending row/);
    assert.ok(nodes(tree).some(node => node.type === 'Link' && node.props.href === '/pdf/save-report'));
  } finally { h.dispose(); }
});

test('accepted group save releases controls and shows Saving while group/workspace refresh is still pending', async () => {
  const group = { key: 'fast', jobCardNumber: 1182, pending: 1, fileName: 'new.pdf', status: 'Confirmed' };
  const row = { id: 'row-fast', status: 'MATCHED', groupMappingConfirmed: true, submitEligible: true, sourceRow: 'Page 1 Row 1', page: 1, quantity: 100 };
  let accepted = false, refreshReads = 0;
  const deferred = [];
  globalThis.fetch = async (url, options) => {
    if (options?.method === 'POST') {
      assert.equal(url, '/api/entries/save-queue'); accepted = true;
      return Response.json({ queued: 1, results: [{ id: row.id, jobId: 'job-fast', status: 'QUEUED' }] });
    }
    if (accepted && url.startsWith('/api/entries/groups')) { refreshReads++; return new Promise(resolve => deferred.push(() => resolve(Response.json(url.includes('?key=') ? { rows: [{ ...row, queueStatus: 'QUEUED', submitEligible: false }] } : { groups: [{ ...group, status: 'Saving' }] })))); }
    return Response.json(url === '/api/entries/groups' ? { groups: [group] } : { rows: [row] });
  };
  const h = harness(ErpGroups, { configured: { erpLoggedIn: true, pdfWriteMode: 'live' }, revision: 0, onChanged: () => new Promise(() => {}) });
  try {
    await h.settle();
    const save = nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Save row');
    await save.props.onClick();
    assert.equal(accepted, true); assert.equal(refreshReads, 2, 'List and selected rows refresh concurrently');
    const tree = h.render();
    assert.match(text(tree), /Saving/);
    assert.equal(nodes(tree).find(node => node.type === 'button' && text(node) === 'Refresh').props.disabled, false, 'Save acknowledgement is not held by slow GETs');
    assert.equal(nodes(tree).find(node => node.type === 'button' && text(node) === 'Review row').props.disabled, true, 'Queued row cannot be submitted twice');
    deferred.forEach(done => done());
    await h.settle();
  } finally { h.dispose(); }
});

test('verified save clears the Saving row before slow group reads finish and stale detail cannot bring it back', async () => {
  const originalInterval = globalThis.setInterval, originalClear = globalThis.clearInterval;
  let poll;
  globalThis.setInterval = callback => { poll = callback; return 1; };
  globalThis.clearInterval = () => {};
  const group = { key: 'progress', jobCardNumber: 1182, pending: 1, fileName: 'new.pdf', status: 'Saving' };
  const row = { id: 'row-progress', status: 'MATCHED', queueStatus: 'QUEUED', submitEligible: false, sourceRow: 'Page 1 Row 1', page: 1, quantity: 100 };
  let slow = false;
  const deferred = [];
  globalThis.fetch = async (url, options) => {
    assert.notEqual(options?.method, 'POST', 'Group progress must not send a duplicate worker resume');
    if (url === '/api/entries/save-queue') return Response.json({ results: [], entries: [{ ...row, status: 'SAVED', completionId: 77, saveQueue: { status: 'SAVED' } }] });
    const body = url === '/api/entries/groups' ? { groups: [group] } : { rows: [row] };
    return slow ? new Promise(resolve => deferred.push(() => resolve(Response.json(body)))) : Response.json(body);
  };
  const h = harness(ErpGroups, { configured: { erpLoggedIn: true, pdfWriteMode: 'live' }, revision: 0 });
  try {
    await h.settle(); assert.match(text(h.render()), /Page 1 Row 1/);
    slow = true;
    const tick = poll(); await new Promise(resolve => setImmediate(resolve));
    assert.doesNotMatch(text(h.render()), /Page 1 Row 1/, 'Verified completion updates immediately from durable queue snapshot');
    deferred.forEach(done => done()); await tick; await h.settle();
    assert.doesNotMatch(text(h.render()), /Page 1 Row 1/, 'Older queued detail must not overwrite verified completion');
  } finally { h.dispose(); globalThis.setInterval = originalInterval; globalThis.clearInterval = originalClear; }
});

test('returning to a group adopts its pending refresh with a new selection ticket', async () => {
  const groups = [{ key: 'a', jobCardNumber: 1, pending: 1, fileName: 'a.pdf' }, { key: 'b', jobCardNumber: 2, pending: 1, fileName: 'b.pdf' }];
  let aReads = 0, resolveA;
  const row = name => ({ id: name, status: 'PENDING_REVIEW', page: 1, sourceRow: name });
  globalThis.fetch = async url => {
    if (url === '/api/entries/groups') return Response.json({ groups });
    if (url.includes('key=a')) {
      aReads++;
      if (aReads === 2) return new Promise(resolve => { resolveA = resolve; });
      return Response.json({ rows: [row('Initial A row')] });
    }
    return Response.json({ rows: [row('B row')] });
  };
  const h = harness(ErpGroups, { configured: { erpLoggedIn: true, pdfWriteMode: 'live' }, revision: 0 });
  const choose = number => nodes(h.render()).find(node => node.type === 'button' && text(node).startsWith(`JC ${number}`)).props.onClick();
  try {
    await h.settle();
    const refresh = nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Refresh').props.onClick();
    await new Promise(resolve => setImmediate(resolve));
    choose(2); await h.settle(); assert.match(text(h.render()), /B row/);
    choose(1); await h.settle();
    resolveA(Response.json({ rows: [row('Fresh adopted A row')] }));
    await refresh; await h.settle();
    assert.equal(aReads, 2, 'The in-flight network request is shared');
    assert.match(text(h.render()), /Fresh adopted A row/);
    assert.doesNotMatch(text(h.render()), /Loading pending group rows/);
  } finally { h.dispose(); }
});

test('group-row timeout ends the loader and retry fetches fresh data', async () => {
  const group = { key: 'retry', jobCardNumber: 1256, pending: 1, fileName: 'post press 10-10-2026.pdf' };
  let reads = 0;
  globalThis.fetch = async url => {
    if (url === '/api/entries/groups') return Response.json({ groups: [group] });
    if (++reads === 1) throw new DOMException('signal timed out', 'TimeoutError');
    return Response.json({ rows: [{ id: 'ready', status: 'PENDING_REVIEW', sourceRow: 'Loaded after retry', page: 1 }] });
  };
  const h = harness(ErpGroups, { configured: { erpLoggedIn: true }, revision: 0 });
  try {
    await h.settle();
    const tree = h.render();
    assert.match(text(tree), /Pending group rows could not be loaded/);
    assert.doesNotMatch(text(tree), /Loading pending group rows/);
    await nodes(tree).find(node => node.type === 'button' && text(node) === 'Retry loading group rows').props.onClick();
    await h.settle();
    assert.match(text(h.render()), /Loaded after retry/);
    assert.equal(reads, 2);
  } finally { h.dispose(); }
});

test('a failed group list never claims there is no pending work and can be retried', async () => {
  let listReads = 0;
  globalThis.fetch = async url => {
    if (url === '/api/entries/groups') {
      if (++listReads === 1) throw new Error('Group request timed out. Retry loading the group.');
      return Response.json({ groups: [{ key: 'recovered', jobCardNumber: 891, pending: 1, fileName: 'register.pdf' }] });
    }
    return Response.json({ rows: [{ id: 'fresh', status: 'PENDING_REVIEW', sourceRow: 'Recovered row', page: 1 }] });
  };
  const h = harness(ErpGroups, { configured: { erpLoggedIn: true }, revision: 0 });
  try {
    await h.settle();
    let tree = h.render();
    assert.match(text(tree), /Groups could not be loaded/);
    assert.doesNotMatch(text(tree), /No pending entries|Completed entries are available/);
    await nodes(tree).find(node => node.type === 'button' && text(node) === 'Retry loading groups').props.onClick();
    await h.settle();
    tree = h.render();
    assert.match(text(tree), /JC 891/);
    assert.match(text(tree), /Recovered row/);
    assert.doesNotMatch(text(tree), /Groups could not be loaded|Group request timed out/);
  } finally { h.dispose(); }
});

test('latest groups and their rows are usable while older pages are still loading',async()=>{
  let releaseOlder;
  const oldPage=new Promise(resolve=>{releaseOlder=resolve;});
  const latest={key:'latest',sourceFileId:'new-file',jobCardNumber:891,pending:1,fileName:'newest.pdf'};
  const older={key:'older',sourceFileId:'old-file',jobCardNumber:773,pending:1,fileName:'older.pdf'};
  let backgroundSignal;
  globalThis.fetch=async(url,options)=>{
    if(url==='/api/entries/groups')return Response.json({groups:[latest],nextCursor:'older-page',loadedFileIds:['new-file']});
    if(url.includes('?cursor=')){backgroundSignal=options.signal;return oldPage;}
    return Response.json({rows:[{id:'latest-row',status:'PENDING_REVIEW',sourceRow:'Newest row ready',page:1}]});
  };
  const h=harness(ErpGroups,{configured:{erpLoggedIn:true},revision:0});
  try{
    await h.settle();
    assert.match(text(h.render()),/Newest row ready/);
    assert.match(text(h.render()),/Loading older groups in the background/);
    assert.doesNotMatch(text(h.render()),/No pending entries/);
    releaseOlder(Response.json({groups:[older],nextCursor:null,loadedFileIds:['old-file']}));
    await h.settle();
    const tree=h.render();
    assert.match(text(tree),/JC 773/);
    assert.match(text(tree),/Newest row ready/);
    assert.match(text(nodes(tree).find(n=>n.type==='button'&&n.props['aria-pressed']===true)), /JC 891/);
    assert.doesNotMatch(text(tree),/Loading older groups in the background/);
  }finally{h.dispose();assert.equal(backgroundSignal.aborted,false,'completed background transport is detached before view cleanup');}
});

test('hover-prefetched list and selected rows render without duplicate reads',async()=>{
  clearGroupPrefetch();const calls=[];
  globalThis.fetch=async url=>{
    calls.push(url);
    return Response.json(url==='/api/entries/groups'?{groups:[{key:'warm',jobCardNumber:891,pending:1}],nextCursor:null}:{rows:[{id:'warm-row',status:'PENDING_REVIEW',sourceRow:'Preloaded row',page:1}]});
  };
  await prefetchLatestGroups();await new Promise(resolve=>setImmediate(resolve));
  const h=harness(ErpGroups,{configured:{erpLoggedIn:true},revision:0});
  try{
    await h.settle();assert.match(text(h.render()),/Preloaded row/);
    assert.deepEqual(calls,['/api/entries/groups','/api/entries/groups?key=warm']);
  }finally{h.dispose();clearGroupPrefetch();}
});

test('By group shows all unfinished groups latest-first and keeps completed groups below', async () => {
  const groups = [
    { key: 'saving', sourceAddedAt: 600, jobCardNumber: 600, pending: 1, status: 'Saving' },
    { key: 'old-pending', sourceAddedAt: 200, jobCardNumber: 200, pending: 1, status: 'Needs decision' },
    { key: 'latest-pending', sourceAddedAt: 500, jobCardNumber: 500, pending: 1, status: 'Has issues' },
    { key: 'done', sourceAddedAt: 700, jobCardNumber: 700, pending: 0, saved: 1, status: 'Saved' },
  ];
  globalThis.fetch = async url => Response.json(url === '/api/entries/groups' ? { groups } : { rows: [] });
  const h = harness(ErpGroups, { configured: { erpLoggedIn: true }, revision: 0 });
  try {
    await h.settle();
    const choices = nodes(h.render()).filter(node => node.type === 'button' && node.props['data-group-key']);
    assert.deepEqual(choices.map(node => node.props['data-group-key']), ['saving', 'latest-pending', 'old-pending', 'done']);
    assert.equal(choices.find(node => node.props['aria-pressed']).props['data-group-key'], 'saving');
  } finally { h.dispose(); }
});

test('saving an older group retains the full loaded list during paging and advances to its next neighbour', async () => {
  const latest = { key: 'latest', sourceFileId: 'new-file', sourceAddedAt: 300, jobCardNumber: 300, pending: 1 };
  const middle = { key: 'middle', sourceFileId: 'middle-file', sourceAddedAt: 200, jobCardNumber: 200, pending: 1 };
  const older = { key: 'older', sourceFileId: 'old-file', sourceAddedAt: 100, jobCardNumber: 100, pending: 1 };
  let saved = false, releaseOlder;
  const laterPage = new Promise(resolve => { releaseOlder = resolve; });
  globalThis.fetch = async (url, options) => {
    if (options?.method === 'POST') { saved = true; return Response.json({ results: [{ id: 'middle-row', status: 'SAVED', completionId: 77 }] }); }
    if (url === '/api/entries/groups') return Response.json({ groups: [latest], nextCursor: 'older-page', loadedFileIds: ['new-file'] });
    if (url.includes('?cursor=')) return saved ? laterPage : Response.json({ groups: [middle, older], nextCursor: null, loadedFileIds: ['middle-file', 'old-file'] });
    const key = new URL(url, 'http://local').searchParams.get('key');
    return Response.json({ rows: saved && key === 'middle' ? [] : [{ id: `${key}-row`, status: 'MATCHED', reviewed: true, submitEligible: true, page: 1, sourceRow: `Row ${key}` }] });
  };
  const h = harness(ErpGroups, { configured: { erpLoggedIn: true, pdfWriteMode: 'live' }, revision: 0 });
  const choices = () => nodes(h.render()).filter(node => node.type === 'button' && node.props['data-group-key']);
  const selectedKey = () => choices().find(node => node.props['aria-pressed'])?.props['data-group-key'];
  try {
    await h.settle();
    choices().find(node => node.props['data-group-key'] === 'middle').props.onClick();
    await h.settle();
    await nodes(h.render()).find(node => node.type === 'button' && text(node) === 'Submit group to ERP').props.onClick();
    await h.settle();
    assert.deepEqual(choices().map(node => node.props['data-group-key']), ['latest', 'middle', 'older']);
    assert.equal(selectedKey(), 'middle', 'Do not jump to the newest PDF while the old page refreshes');
    releaseOlder(Response.json({ groups: [{ ...middle, pending: 0, saved: 1, status: 'Saved' }, older], nextCursor: null, loadedFileIds: ['middle-file', 'old-file'] }));
    await h.settle();
    assert.deepEqual(choices().map(node => node.props['data-group-key']), ['latest', 'older', 'middle']);
    assert.equal(selectedKey(), 'older');
    assert.match(text(h.render()), /Row older/);
  } finally { releaseOlder(Response.json({ groups: [], nextCursor: null })); h.dispose(); }
});

test('a failed older page preserves loaded work and retry resumes the same cursor',async()=>{
  let olderReads=0;const cursorUrls=[];
  globalThis.fetch=async url=>{
    if(url==='/api/entries/groups')return Response.json({groups:[{key:'new',jobCardNumber:891,pending:1,fileName:'newest.pdf'}],nextCursor:'resume-here'});
    if(url.includes('?cursor=')){cursorUrls.push(url);if(++olderReads===1)throw new Error('Older page timed out');return Response.json({groups:[{key:'old',jobCardNumber:773,pending:1,fileName:'older.pdf'}],nextCursor:null});}
    return Response.json({rows:[{id:'new-row',status:'PENDING_REVIEW',sourceRow:'Still usable',page:1}]});
  };
  const h=harness(ErpGroups,{configured:{erpLoggedIn:true},revision:0});
  try{
    await h.settle();let tree=h.render();
    assert.match(text(tree),/Still usable/);assert.match(text(tree),/Older groups could not be loaded/);
    await nodes(tree).find(n=>n.type==='button'&&text(n)==='Retry older groups').props.onClick();
    await h.settle();tree=h.render();
    assert.match(text(tree),/JC 773/);assert.match(text(tree),/Still usable/);
    assert.doesNotMatch(text(tree),/Older groups could not be loaded/);
    assert.equal(cursorUrls.length,2);assert.equal(cursorUrls[0],cursorUrls[1]);
  }finally{h.dispose();}
});

test('refresh cancels the old background queue and ignores its late page',async()=>{
  let initial=0,release;let oldSignal;
  const stale=new Promise(resolve=>{release=resolve;});
  globalThis.fetch=async(url,options)=>{
    if(url==='/api/entries/groups')return Response.json(++initial===1?{groups:[{key:'first',jobCardNumber:891,pending:1}],nextCursor:'old-queue'}:{groups:[{key:'replacement',jobCardNumber:773,pending:1}],nextCursor:null});
    if(url.includes('?cursor=')){oldSignal=options.signal;return stale;}
    return Response.json({rows:[{id:'visible-row',status:'PENDING_REVIEW',sourceRow:'Current selection',page:1}]});
  };
  const h=harness(ErpGroups,{configured:{erpLoggedIn:true},revision:0});
  try{
    await h.settle();
    await nodes(h.render()).find(n=>n.type==='button'&&text(n)==='Refresh').props.onClick();
    await h.settle();
    assert.equal(oldSignal.aborted,true);
    release(Response.json({groups:[{key:'stale',jobCardNumber:999,pending:1}],nextCursor:null}));
    await h.settle();
    assert.match(text(h.render()),/JC 773/);
    assert.doesNotMatch(text(h.render()),/JC 999|JC 891/);
  }finally{h.dispose();}
});

 test('By group keeps completed groups visible below unfinished groups and completed history is read-only', async () => {
  const completed = { count: 1, authors: ['MIS'], records: [{ id: 'saved', completionId: 4731, savedBy: 'MIS', page: 1, quantity: 950 }] };
  globalThis.fetch = async url => Response.json(url === '/api/entries/groups' ? {
    groups: [{ key: 'done', jobCardNumber: 1173, pending: 0, saved: 1, completed, status: 'Saved' }, { key: 'mixed', jobCardNumber: 768, pending: 1, saved: 1, completed, status: 'Needs decision' }], completed,
  } : { rows: [], completed });
  const h = harness(ErpGroups, { configured: { erpLoggedIn: true, pdfWriteMode: 'live' }, revision: 0 });
  try {
    await h.settle();
    const tree = h.render();
    assert.match(text(tree), /JC 1173/);
    const completedChoice = nodes(tree).find(node => node.type === 'button' && node.props['data-group-key'] === 'done');
    assert.match(text(completedChoice), /Saved/);
    assert.match(text(tree), /JC 768 · 1 Pending/);
    const submit = nodes(tree).find(node => node.type === 'button' && text(node) === 'Submit group to ERP');
    assert.equal(submit.props.disabled, true);
    completedChoice.props.onClick();
    await h.settle();
    const savedView = h.render();
    assert.match(text(savedView), /Completed group/);
    assert.match(text(savedView), /ERP completion 4731/);
    assert.equal(nodes(savedView).find(node => node.type === 'button' && text(node) === 'Submit group to ERP').props.disabled, true);
    assert.ok(!nodes(savedView).some(node => node.type === 'button' && text(node) === 'Save to ERP'));
  } finally { h.dispose(); }
 });
