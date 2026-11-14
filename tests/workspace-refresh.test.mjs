import test from 'node:test';
import assert from 'node:assert/strict';
import { createReadRequestDeduper, mergeQueueSnapshot, mergeWorkspaceSnapshot, workspaceUrlForView, queueRowsChanged, loadWorkspaceWithSummary } from '../src/lib/workspace-refresh.mjs';

test('a stalled summary cannot delay full data or overwrite it when it finally arrives', async () => {
  let finishSummary;
  const summaries = [];
  const full = { entries: [{ id: 'ready' }] };
  const result = loadWorkspaceWithSummary(url => url.endsWith('queue')
    ? new Promise(resolve => { finishSummary = resolve; }) : Promise.resolve(full), value => summaries.push(value));
  assert.equal(await result, full);
  finishSummary({ files: ['stale'] });
  await Promise.resolve();
  assert.deepEqual(summaries, []);
});

test('queue data renders while history loads; summary errors do not hide full-read errors', async () => {
  let finishFull;
  const summaries = [];
  const result = loadWorkspaceWithSummary(url => url.endsWith('queue')
    ? Promise.resolve({ files: ['ready'] }) : new Promise(resolve => { finishFull = resolve; }), value => summaries.push(value));
  await Promise.resolve();
  assert.deepEqual(summaries, [{ files: ['ready'] }]);
  finishFull({ entries: [] });
  await result;
  await assert.rejects(loadWorkspaceWithSummary(async () => { throw Error('Offline'); }, () => {}), /Offline/);
});

test('concurrent reads share only a pending request; completion, rejection and mutations stay fresh', async () => {
  let release, calls = 0;
  const read = createReadRequestDeduper(() => { calls++; return new Promise(resolve => { release = resolve; }); });
  const first = read('/workspace'), second = read('/workspace');
  assert.equal(first, second);
  await Promise.resolve(); assert.equal(calls, 1);
  release({ version: 1 }); await first;
  const third = read('/workspace'); await Promise.resolve(); assert.equal(calls, 2);
  release({ version: 2 }); assert.deepEqual(await third, { version: 2 });
  let failures = 0;
  const fail = createReadRequestDeduper(async () => { failures++; throw Error('Unavailable'); });
  await Promise.allSettled([fail('/workspace'), fail('/workspace')]);
  assert.equal(failures, 1);
  await assert.rejects(fail('/workspace')); assert.equal(failures, 2);
  let writes = 0;
  const write = createReadRequestDeduper(async () => ++writes);
  await Promise.all([write('/save', { method: 'POST' }), write('/save', { method: 'POST' })]);
  assert.equal(writes, 2);
});

test('cancellable reads keep separate lifetimes and request options keep separate reads', async () => {
  let calls = 0;
  const read = createReadRequestDeduper(async () => ++calls);
  const controller = new AbortController();
  await Promise.all([read('/workspace'), read('/workspace', { signal: controller.signal }), read('/workspace', { cache: 'no-store' })]);
  assert.equal(calls, 3);
});

test('unchanged polls retain object identity and review state, changed polls merge selected provider and progress', () => {
  const current = { configured: { erpLoggedIn: true, ai: { activeProvider: 'openai', connections: { openai: { enabled: true, model: 'a', models: [{ id: 'a' }] } } } },
    files: [{ id: 'pdf', status: 'QUEUED', entryCount: 3 }], stats: { queued: 1 }, entries: [{ id: 'review' }], skills: { readingInstructions: 'custom' }, completed: { count: 32 } };
  const snapshot = { configured: { erpLoggedIn: true, ai: { activeProvider: 'openai', connections: { openai: { enabled: true, model: 'a' } } } }, files: structuredClone(current.files), stats: { queued: 1 } };
  assert.equal(mergeQueueSnapshot(current, snapshot), current);
  snapshot.configured.ai.activeProvider = 'anthropic';
  snapshot.configured.ai.connections.anthropic = { enabled: true, model: 'b' };
  snapshot.files[0].entryCount = 4;
  const next = mergeQueueSnapshot(current, snapshot);
  assert.equal(next.configured.ai.activeProvider, 'anthropic');
  assert.equal(next.files[0].entryCount, 4);
  for (const key of ['entries', 'skills', 'completed']) assert.equal(next[key], current[key]);
});

test('queue detects page results completed between ticks even without observing EXTRACTING', () => {
  const previous = [{ id: 'pdf', status: 'QUEUED', entryCount: 3, completedPages: [1] }];
  assert.equal(queueRowsChanged(previous, structuredClone(previous)), false);
  assert.equal(queueRowsChanged(previous, [{ ...previous[0], entryCount: 4 }]), true);
  assert.equal(queueRowsChanged(previous, [{ ...previous[0], completedPages: [1, 2] }]), true);
  assert.equal(queueRowsChanged([{ id: 'pdf', status: 'EXTRACTING' }], [{ id: 'pdf', status: 'FAILED' }]), true);
  assert.equal(queueRowsChanged([], [{ id: 'new', status: 'QUEUED' }]), false);
});

test('row-heavy views keep full rows; settings and group views request summaries', () => {
  for (const view of ['queue', 'save-report']) assert.equal(workspaceUrlForView(view), '/api/imports');
  assert.equal(workspaceUrlForView('mapping'), '/api/imports');
  for (const view of ['overview', 'connections', 'skills', 'learned-rules']) assert.equal(workspaceUrlForView(view), '/api/imports?entries=none');
});

test('warm row-heavy tabs share their resource but By group always escapes full history', () => {
  const views = ['overview', 'queue', 'mapping', 'by-group', 'save-report', 'learned-rules', 'connections', 'skills'];
  const urls = views.map(view => workspaceUrlForView(view, true));
  assert.equal(workspaceUrlForView('by-group', true), '/api/imports?entries=metadata');
  assert.deepEqual([...new Set(urls.filter(url => !url.includes('entries=metadata')))], ['/api/imports']);
  // A direct visit to settings can still load just the small initial summary.
  assert.equal(workspaceUrlForView('connections', false), '/api/imports?entries=none');
});

test('a direct Documents visit loads saved rows after showing the PDF summary', async () => {
  const file = { id: 'latest-pdf', status: 'EXTRACTED', entryCount: 1 };
  const row = { id: 'saved-row', fileId: file.id, jobName: 'Latest job' };
  let current = { entries: [], files: [] };
  let finishRows;
  const url = workspaceUrlForView('queue');
  const loaded = loadWorkspaceWithSummary(path => {
    if (path === '/api/imports?entries=queue') return Promise.resolve({ files: [file], stats: {} });
    if (path === '/api/imports') return new Promise(resolve => { finishRows = resolve; });
    throw Error(`Documents requested a response without rows: ${path}`);
  }, summary => { current = mergeQueueSnapshot(current, summary); }, url);
  await Promise.resolve();
  assert.equal(current.files[0].entryCount, 1);
  finishRows({ files: [file], entries: [row] });
  current = mergeWorkspaceSnapshot(current, await loaded, url);
  assert.deepEqual(current.entries.filter(entry => entry.fileId === file.id), [row]);
});

test('summary navigation retains loaded rows, while a fresh full response replaces them', () => {
  const current = { entries: [{ id: 'saved', status: 'SAVED' }], files: [{ id: 'pdf' }] };
  const summary = { entries: [], files: [{ id: 'new-pdf' }], completed: { count: 1 } };
  const merged = mergeWorkspaceSnapshot(current, summary, '/api/imports?entries=none');
  assert.equal(merged.entries, current.entries);
  assert.deepEqual(merged.files, summary.files);
  const fresh = { ...summary, entries: [{ id: 'fresh', status: 'MATCHED' }] };
  assert.equal(mergeWorkspaceSnapshot(merged, fresh, '/api/imports').entries, fresh.entries);
});
