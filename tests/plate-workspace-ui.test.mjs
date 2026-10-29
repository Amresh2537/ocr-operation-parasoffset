import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url), root = new URL('../', import.meta.url);
const { transform, loadBindings } = require('next/dist/build/swc');
await loadBindings();
let active;
globalThis.__plateUi = { useState: initial => active.useState(initial), useEffect: fn => active.effects.push(fn), useCallback: fn => fn, useRef: initial => active.useRef(initial), useRouter: () => active.router,
  startPlateAutomation: options => { active.automation = options; return () => {}; } };
let source = readFileSync(new URL('src/components/PlateDashboard.js', root), 'utf8')
  .replace(/['"]@\/lib\/plate-list.mjs['"]/g, JSON.stringify(new URL('../src/lib/plate-list.mjs', import.meta.url).href))
  .replace(/['"]@\/lib\/client-request.mjs['"]/g, JSON.stringify(new URL('../src/lib/client-request.mjs', import.meta.url).href))
  .replace("import { useCallback, useEffect, useRef, useState } from 'react';", 'const { useCallback, useEffect, useRef, useState } = globalThis.__plateUi;')
  .replace("import { useRouter } from 'next/navigation';", 'const { useRouter } = globalThis.__plateUi;')
  .replace(/import (\w+) from ['"](?:@\/components\/[^'"]+|next\/image|next\/link)['"];/g, (_, name) => `const ${name} = '${name}';`)
  .replace("'@/lib/plate-progress.mjs'", JSON.stringify(new URL('src/lib/plate-progress.mjs', root).href))
  .replace("'@/lib/plate-rules.mjs'", JSON.stringify(new URL('src/lib/plate-rules.mjs', root).href))
  .replace("'@/lib/plate-erp-rules.mjs'", JSON.stringify(new URL('src/lib/plate-erp-rules.mjs', root).href))
  .replace("'@/lib/drive-folder-selection.mjs'", JSON.stringify(new URL('src/lib/drive-folder-selection.mjs', root).href))
  .replace("import { startPlateAutomation } from '@/lib/plate-automation-client.mjs';", 'const { startPlateAutomation } = globalThis.__plateUi;');
const compiled = await transform(source, { filename: 'PlateDashboard.jsx', jsc: { target: 'es2022', parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } } }, module: { type: 'es6' } });
const code = compiled.code.replaceAll('"react/jsx-runtime"', JSON.stringify(pathToFileURL(require.resolve('react/jsx-runtime')).href));
const Dashboard = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default;
const originalFetch = globalThis.fetch, originalWindow = globalThis.window;
after(() => { globalThis.fetch = originalFetch; globalThis.window = originalWindow; delete globalThis.__plateUi; });
const visible = node => node == null || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(visible) : node.props?.hidden ? [] : [node, ...visible(node.props?.children)];
const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join('') : typeof node !== 'object' ? String(node) : text(node.props?.children);
const row = (id, component) => ({ rowId: id, page: 1, rawText: component, jobNumber: '1226', jobDescription: 'Surbhi THF 1kg', component, sets: 1, colours: 5, writtenPlates: null, size: '790 x 1030', specifications: 'CD CP32mm 175#', workDate: '2026-09-30', action: 'made', uncertainties: [], included: true, cardKey: '', itemKey: '', reviewNote: '' });
const pending = { id: 'pending', name: 'Pending register.jpg', mimeType: 'image/jpeg', status: 'review', version: 1, rows: [row('one', 'Front'), row('two', 'Back')] };
const saved = { ...pending, id: 'saved', name: 'Published register.jpg', status: 'approved', erpStatus: 'saved', approvedAt: '2026-09-30T10:00:00Z', approvedBy: { displayName: 'Reviewer' }, erpUpdatedAt: '2026-09-30T10:00:00Z', erpResults: [{ rowId: 'one', status: 'saved', batchId: 11 }, { rowId: 'two', status: 'saved', batchId: 12 }] };
const flush = () => new Promise(resolve => setImmediate(resolve));
function harness(records = [pending, saved], saveResult, matchResult, automation = null, processResults = ['completed', 'idle'], summaryLists = false) {
  const states = [], effects = [], calls = [], refs = []; let index, refIndex;
  const props = { view: 'registers', session: { admin: true, user: { displayName: 'Reviewer' } } };
  const ctx = {
    useRef(initial) { return refs[refIndex++] ||= { current: initial }; },
    effects, router: { push: url => { props.view = new URL(url, 'http://local').searchParams.get('view'); }, replace() {}, refresh() {} },
    useState(initial) { const slot = index++; if (!(slot in states)) states[slot] = typeof initial === 'function' ? initial() : initial; return [states[slot], update => { states[slot] = typeof update === 'function' ? update(states[slot]) : update; }]; },
  };
  let liveRecord = structuredClone(records[0]);
  globalThis.fetch = async (url, options) => {
    calls.push({ url, method: options?.method || 'GET', body: options?.body ? JSON.parse(options.body) : null });
    if (url === '/api/plates/imports?summary=1') return Response.json({ imports: summaryLists ? records.map(record => ({ id: record.id, name: record.name, status: record.status, erpStatus: record.erpStatus, version: record.version, erpResults: record.erpResults, summary: true, rows: record.rows.map(({ rowId }) => ({ rowId })) })) : structuredClone(records), plateWritesEnabled: true, automation });
    if (/^\/api\/plates\/imports\/[^/]+$/.test(url)) return Response.json({ import: structuredClone(records.find(record => url.endsWith('/' + record.id))) });
    if (url === '/api/plates/connections') return Response.json({ configured: { ai: { enabled: true, model: 'test-model' }, plateWritesEnabled: true, driveAuth: true } });
    if (url === '/api/plates/automation') {
      const payload = JSON.parse(options.body);
      if (payload.stage === 'scan') return Response.json({ status: 'completed', added: 1 });
      let result = processResults.shift() || 'idle';
      if (typeof result === 'function') result = await result();
      return result instanceof Error ? Response.json({ error: result.message }, { status: 400 })
        : Response.json(typeof result === 'string' ? { status: result } : result);
    }
    if (url === '/api/plates/match') return Response.json({ matches: JSON.parse(options.body).rows.map(() => (matchResult || { candidates: [], selection: { autoSelected: false, confidence: 0 } })) });
    if (url.endsWith('/review')) {
      const payload = JSON.parse(options.body), ids = payload.rowIds || payload.rows.map(row => row.rowId);
      const approvedRowIds = [...new Set([...(liveRecord.approvedRowIds || []), ...(payload.approve ? ids : [])])];
      liveRecord = { ...liveRecord, rows: payload.rows, approvedRowIds, status: payload.rows.every(row => approvedRowIds.includes(row.rowId)) ? 'approved' : 'review', version: liveRecord.version + 1, erpStatus: 'pending' };
      return Response.json({ import: liveRecord });
    }
    if (url.endsWith('/save')) {
      if (saveResult) return Response.json(saveResult, { status: saveResult.error ? 502 : 200 });
      const ids = options.body ? JSON.parse(options.body).rowIds : liveRecord.rows.map(row => row.rowId);
      const receipts = liveRecord.rows.filter(row => ids.includes(row.rowId)).map(row => ({ rowId: row.rowId, status: row.action === 'cancelled' || !row.included ? 'skipped' : 'saved', batchId: 11 }));
      liveRecord.erpResults = [...(liveRecord.erpResults || []).filter(item => !ids.includes(item.rowId)), ...receipts];
      const allDone = liveRecord.rows.every(row => liveRecord.erpResults.some(item => item.rowId === row.rowId));
      liveRecord = { ...liveRecord, status: allDone ? 'approved' : 'review', erpStatus: allDone ? 'saved' : 'partial' };
      return Response.json({ import: liveRecord, erpStatus: liveRecord.erpStatus, savedCount: receipts.filter(item => item.status === 'saved').length, total: receipts.filter(item => item.status === 'saved').length });
    }
    throw new Error(`Unexpected test request: ${url}`);
  };
  const confirmations = [];
  const h = {
    calls, confirmations, confirmResult: true,
    get automation() { return ctx.automation; },
    runEffects() { this.render(); for (const effect of [...effects]) effect(); },
    syncReview() { this.render(); effects[0](); },
    render() { index = 0; refIndex = 0; effects.length = 0; active = ctx; return Dashboard(props); },
    nodes() { return visible(this.render()); },
    button(label) { const found = this.nodes().find(node => node.type === 'button' && text(node).includes(label)); assert.ok(found, `Missing button ${label}`); return found; },
    async submit(label) {
      const done = this.button(label).props.onClick(); await flush();
      const confirm = this.nodes().find(node => node.type === 'button' && text(node) === 'Confirm submission');
      if (confirm) {
        confirmations.push(text(this.nodes().find(node => node.type === 'dialog')));
        this.nodes().find(node => node.type === 'button' && text(node) === (this.confirmResult ? 'Confirm submission' : 'Cancel')).props.onClick();
      }
      await done;
    },
    async mount() { this.render(); for (const effect of [...effects]) effect(); await flush(); await flush(); },
  };
  globalThis.window = { confirm: message => { confirmations.push(message); return h.confirmResult; } };
  return h;
}
test('pending and saved remain separate after a fresh page load; history cannot be resubmitted', async () => {
  const h = harness(); await h.mount();
  assert.ok(h.nodes().some(node => text(node) === pending.name));
  assert.ok(!h.nodes().some(node => text(node).includes(saved.name)));
  h.button('Saved registers').props.onClick();
  assert.ok(!h.nodes().some(node => text(node).includes(pending.name)));
  h.button(saved.name).props.onClick();
  assert.ok(h.nodes().some(node => text(node) === 'Register points'));
  assert.ok(!h.nodes().some(node => node.type === 'button' && text(node).includes('Save plates to ERP')));
  h.button('Job 1226 · Front').props.onClick();
  assert.equal(h.nodes().find(node => node.type === 'fieldset').props.disabled, true);
  assert.ok(h.nodes().some(node => text(node).includes('ERP batch #11')));
});
test('opening a register shows points; opening one point shows only its details and preserves corrections when switching', async () => {
  const h = harness(); await h.mount(); h.button(pending.name).props.onClick();
  assert.equal(h.nodes().filter(node => node.props?.className === 'plate-point').length, 2);
  assert.equal(h.nodes().filter(node => node.type === 'article').length, 0);
  h.button('Job 1226 · Front').props.onClick();
  assert.equal(h.nodes().filter(node => node.type === 'article').length, 1);
  const description = h.nodes().find(node => node.type === 'label' && text(node).startsWith('Job description'));
  visible(description).find(node => node.type === 'input').props.onChange({ target: { value: 'Corrected description' } });
  h.button('Next').props.onClick();
  assert.ok(h.nodes().some(node => node.type === 'h3' && text(node).includes('Back')));
  h.button('Previous').props.onClick();
  const corrected = h.nodes().find(node => node.type === 'label' && text(node).startsWith('Job description'));
  assert.equal(visible(corrected).find(node => node.type === 'input').props.value, 'Corrected description');
  h.button('All points').props.onClick();
  assert.equal(h.nodes().filter(node => node.type === 'article').length, 0);
  assert.ok(h.nodes().some(node => text(node) === 'Corrected description'));
});
test('successful publication removes the open register from pending and makes it available in saved', async () => {
  const approved = { ...pending, status: 'approved', erpStatus: 'pending', approvedAt: saved.approvedAt, approvedBy: saved.approvedBy };
  const published = { ...approved, erpStatus: 'saved', erpResults: saved.erpResults };
  const h = harness([approved], { import: published, erpStatus: 'saved', savedCount: 2, total: 2 }); await h.mount(); h.button(approved.name).props.onClick();
  await h.submit('Confirm & submit all pending');
  assert.ok(h.nodes().some(node => text(node) === 'No pending registers'));
  assert.ok(!h.nodes().some(node => text(node).includes(approved.name)));
  h.button('Saved registers').props.onClick();
  assert.ok(h.nodes().some(node => text(node) === approved.name));
  assert.equal(h.calls.filter(call => call.url.endsWith('/save')).length, 1);
});
test('partial or failed publication stays pending and remains available for recovery', async () => {
  for (const result of [{ error: 'ERP unavailable' }, { import: { ...pending, status: 'approved', erpStatus: 'unknown' }, erpStatus: 'unknown', savedCount: 0, total: 2 }, { import: { ...pending, status: 'approved', erpStatus: 'partial' }, erpStatus: 'partial', savedCount: 1, total: 2 }]) {
    const approved = { ...pending, status: 'approved', erpStatus: 'pending', approvedAt: saved.approvedAt, approvedBy: saved.approvedBy };
    const h = harness([approved], result); await h.mount(); h.button(approved.name).props.onClick(); await h.submit('Confirm & submit all pending');
    assert.ok(h.nodes().some(node => node.type === 'h2' && text(node) === approved.name));
    h.button('← Pending registers').props.onClick();
    assert.ok(h.nodes().some(node => text(node) === approved.name));
    h.button('Saved registers').props.onClick();
    assert.ok(h.nodes().some(node => text(node) === 'No saved registers yet'));
  }
});

test('failed matching opens manual controls and offers a batch retry for all unmatched points', async () => {
  const h = harness([pending], null, { candidates: [], selection: { autoSelected: false, confidence: 0, aiStatus: 'failed', reason: 'AI output incomplete' } });
  await h.mount(); h.button(pending.name).props.onClick(); await flush();
  h.button('Job 1226 · Front').props.onClick();
  const details = h.nodes().find(node => node.type === 'details' && text(node).includes('Change ERP job / item'));
  assert.equal(details.props.open, true);
  h.button('Retry AI for 2 unmatched points').props.onClick(); await flush();
  const retry = h.calls.findLast(call => call.url === '/api/plates/match');
  assert.equal(retry.body.retryAi, true);
  assert.equal(retry.body.rows.length, 2);
});

test('a plate row with no AI candidates supports a manual card and exact item selection', async () => {
  const h = harness([pending]);
  await h.mount(); h.button(pending.name).props.onClick(); await flush();
  h.button('Job 1226 · Front').props.onClick();
  const select = h.nodes().find(node => node.type === 'PlateJobCardSelect');
  assert.deepEqual(select.props.candidates, []);
  const card = { cardKey: 'manual:2026', cardId: '42', jobCardNumber: 42, financialYear: '2026-27', jobName: 'Manual card', items: [{ key: 'fms:17', name: 'Exact cover', score: 0 }] };
  select.props.onSelect(card);
  assert.equal(h.nodes().find(node => node.type === 'PlateJobCardSelect').props.value, card.cardKey);
  const item = h.nodes().find(node => node.type === 'select' && visible(node).some(child => child.type === 'option' && child.props.value === 'fms:17'));
  assert.ok(item);
  assert.equal(item.props.value, '', 'Changing cards clears the previous item');
  item.props.onChange({ target: { value: 'fms:17' } });
  assert.ok(h.nodes().some(node => node.type === 'strong' && text(node) === 'Exact cover'));
  h.button('Refresh suggestion').props.onClick(); await flush();
  assert.equal(h.nodes().find(node => node.type === 'PlateJobCardSelect').props.value, card.cardKey);
  assert.ok(h.nodes().some(node => node.type === 'strong' && text(node) === 'Exact cover'), 'An empty AI refresh preserves manual selection and items');
});
test('AI suggestion is selected first; a later AI response preserves the complete manual choice', async () => {
  const aiCard = { cardKey: 'ai:2026', jobCardNumber: 1226, financialYear: '2026-27', jobName: 'AI title', items: [{ key: 'ai-item', name: 'AI cover', score: .95 }] };
  const suggestion = { candidates: [aiCard], selection: { autoSelected: true, method: 'ai', aiStatus: 'completed', confidence: 95, cardKey: aiCard.cardKey, itemKey: 'ai-item' } };
  const h = harness([pending], null, suggestion);
  await h.mount(); h.button(pending.name).props.onClick(); await flush();
  h.button('Job 1226 · Front').props.onClick();
  const combo = () => h.nodes().find(node => node.type === 'PlateJobCardSelect');
  assert.equal(combo().props.value, aiCard.cardKey, 'AI is the initial selection');
  assert.ok(h.nodes().some(node => node.type === 'strong' && text(node) === 'AI cover'));
  const manual = { ...aiCard, cardKey: 'manual:2026', jobCardNumber: 42, items: [{ key: 'manual-item', name: 'Manual cover', score: 0 }] };
  combo().props.onSelect(manual);
  const itemSelect = () => h.nodes().find(node => node.type === 'select' && visible(node).some(child => child.type === 'option' && child.props.value === 'manual-item'));
  itemSelect().props.onChange({ target: { value: 'manual-item' } });
  const previousFetch = globalThis.fetch;
  let finish;
  globalThis.fetch = (url, options) => url === '/api/plates/match'
    ? new Promise(resolve => { finish = resolve; }) : previousFetch(url, options);
  h.button('Refresh suggestion').props.onClick();
  assert.equal(h.button('Confirm & submit this row').props.disabled, false, 'A complete manual selection does not wait for AI');
  finish(Response.json({ matches: [suggestion] })); await flush();
  assert.equal(combo().props.value, manual.cardKey);
  assert.equal(itemSelect().props.value, 'manual-item');
  assert.ok(h.nodes().some(node => node.type === 'strong' && text(node) === 'Manual cover'));
});

test('single-confirmation UI removes point checkboxes and keeps missing quantity visible', async () => {
  const record = { ...pending, rows: [{ ...pending.rows[0], cardKey: '42:2026', itemKey: 'fms:17', sets: null, uncertainties: ['Cropped description'] }] };
  const h = harness([record]); await h.mount(); h.button(record.name).props.onClick(); await flush();
  h.button('Job 1226 · Front').props.onClick();
  assert.ok(!h.nodes().some(node => node.props?.className === 'plate-reviewed'));
  const issues = h.nodes().find(node => node.props?.className === 'plate-issues');
  assert.match(text(issues), /Enter plate quantity/);
  assert.ok(!text(issues).includes('Cropped description'));
  const details = h.nodes().find(node => node.type === 'details' && text(node).includes('Original transcription'));
  assert.ok(text(details).includes('Cropped description'));
});

test('one confirm and submit click confirms all five points and submits ERP exactly once', async () => {
  const record = { ...pending, rows: Array.from({ length: 5 }, (_, index) => ({ ...row(`point-${index}`, `Form ${index}`), reviewed: false, uncertainties: ['Faint text'], cardKey: '42:2026', itemKey: 'fms:17', ...(index === 4 ? { action: 'cancelled', sets: null, colours: null, cardKey: '', itemKey: '' } : {}) })) };
  const h = harness([record]); await h.mount(); h.button(record.name).props.onClick(); await flush();
  const button = h.button('Confirm & submit all pending');
  assert.equal(button.props.disabled, false);
  await h.submit('Confirm & submit all pending');
  const request = h.calls.find(call => call.url.endsWith('/review'));
  assert.ok(request, 'Approval should reach the API');
  assert.equal(request.body.approve, true);
  assert.equal(request.body.confirmed, true);
  assert.equal(h.confirmations.length, 1);
  assert.match(h.confirmations[0], /Submit 20 plates across 4 items/);
  assert.equal(request.body.rows.length, 5);
  assert.equal(request.body.rows[4].action, 'cancelled');
  assert.ok(h.nodes().some(node => text(node).includes('Register saved in ERP')));
  assert.equal(h.calls.filter(call => call.url.endsWith('/save')).length, 1);
  assert.ok(h.calls.findIndex(call => call.url.endsWith('/review')) < h.calls.findIndex(call => call.url.endsWith('/save')));
});

test('correcting an invalid date in either format reaches approval and submission', async () => {
  for (const workDate of ['26-10-2026', '5 / 7 / 2026', '2026 - 7 - 5']) {
    const record = { ...pending, rows: [{ ...pending.rows[0], workDate: 'unclear', cardKey: '42:2026', itemKey: 'fms:17' }] };
    const h = harness([record]); await h.mount(); h.button(record.name).props.onClick(); await flush();
    h.button('Job 1226 · Front').props.onClick();
    await h.submit('Confirm & submit this row');
    assert.ok(h.nodes().some(node => text(node).includes('Confirm register date')));
    assert.ok(!h.calls.some(call => call.url.endsWith('/review') || call.url.endsWith('/save')));
    h.button('OK').props.onClick();
    const input = h.nodes().find(node => node.type === 'input' && node.props.placeholder === 'DD-MM-YYYY / DD/MM/YYYY / YYYY-MM-DD');
    input.props.onChange({ target: { value: workDate } });
    await h.submit('Confirm & submit this row');
    assert.equal(h.calls.find(call => call.url.endsWith('/review')).body.rows[0].workDate, workDate);
    assert.equal(h.calls.filter(call => call.url.endsWith('/save')).length, 1);
  }
});

test('calendar correction replaces missing or malformed dates and submits the selected value', async () => {
  for (const workDate of [null, '26-10-26', '05/07/2026']) {
    const record = { ...pending, rows: [{ ...pending.rows[0], workDate, cardKey: '42:2026', itemKey: 'fms:17' }] };
    const h = harness([record]); await h.mount(); h.button(record.name).props.onClick(); await flush();
    h.button('Job 1226 · Front').props.onClick();
    const calendar = h.nodes().find(node => node.type === 'input' && node.props.type === 'date' && node.props.min === '2000-01-01');
    assert.equal(calendar.props.value, workDate === '05/07/2026' ? '2026-07-05' : '');
    calendar.props.onChange({ target: { value: '2026-10-26' } });
    const textInput = h.nodes().find(node => node.type === 'input' && node.props.placeholder === 'DD-MM-YYYY / DD/MM/YYYY / YYYY-MM-DD');
    assert.equal(textInput.props.value, '2026-10-26');
    await h.submit('Confirm & submit this row');
    assert.equal(h.calls.find(call => call.url.endsWith('/review')).body.rows[0].workDate, '2026-10-26');
    assert.equal(h.calls.filter(call => call.url.endsWith('/save')).length, 1);
  }
});

test('single submission stops before ERP save when required quantity is missing', async () => {
  const record = { ...pending, rows: [{ ...pending.rows[0], sets: null, writtenPlates: null, cardKey: '42:2026', itemKey: 'fms:17' }] };
  const h = harness([record]); await h.mount(); h.button(record.name).props.onClick(); await flush();
  await h.submit('Confirm & submit all pending');
  assert.ok(h.nodes().some(node => text(node).includes('Enter plate quantity')));
  assert.ok(!h.calls.some(call => call.url.endsWith('/review') || call.url.endsWith('/save')));
  assert.equal(h.confirmations.length, 0);
  assert.ok(h.nodes().some(node => text(node) === 'Register points'));
  assert.ok(h.nodes().some(node => text(node).includes('Nothing submitted.')));
});

test('cancelling the one register confirmation keeps the page and makes no submission calls', async () => {
  const record = { ...pending, rows: [{ ...pending.rows[0], cardKey: '42:2026', itemKey: 'fms:17' }] };
  const h = harness([record]); await h.mount(); h.button(record.name).props.onClick(); await flush();
  h.confirmResult = false;
  await h.submit('Confirm & submit all pending');
  assert.equal(h.confirmations.length, 1);
  assert.ok(!h.calls.some(call => call.url.endsWith('/review') || call.url.endsWith('/save')));
  assert.ok(h.nodes().some(node => text(node) === 'Register points'));
});
test('one ready row submits while an incomplete sibling stays pending; saved shows only the completed row', async () => {
  const record = { ...pending, rows: [{ ...pending.rows[0], cardKey: '42:2026', itemKey: 'fms:17' }, { ...pending.rows[1], sets: null }] };
  const h = harness([record]); await h.mount(); h.button(record.name).props.onClick(); await flush();
  h.button('Job 1226 · Front').props.onClick();
  await h.submit('Confirm & submit this row');
  assert.deepEqual(h.calls.find(call => call.url.endsWith('/review')).body.rowIds, ['one']);
  assert.deepEqual(h.calls.find(call => call.url.endsWith('/save')).body.rowIds, ['one']);
  assert.ok(h.nodes().some(node => node.type === 'button' && text(node).includes('Job 1226 · Back')));
  assert.ok(!h.nodes().some(node => node.type === 'button' && text(node).includes('Job 1226 · Front')));
  h.button('← Pending registers').props.onClick();
  assert.ok(h.nodes().some(node => text(node) === record.name));
  h.button('Saved registers').props.onClick(); h.button(record.name).props.onClick();
  assert.ok(h.nodes().some(node => node.type === 'button' && text(node).includes('Job 1226 · Front')));
  assert.ok(!h.nodes().some(node => node.type === 'button' && text(node).includes('Job 1226 · Back')));
  h.button('Job 1226 · Front').props.onClick();
  assert.equal(h.nodes().find(node => node.type === 'fieldset').props.disabled, true);
  assert.ok(!h.nodes().some(node => node.type === 'button' && text(node).includes('Confirm & submit')));
  assert.ok(!h.nodes().some(node => node.type === 'button' && text(node).includes('Save plates to ERP')));
});

test('validation errors appear in a popup and do not change the selected point', async () => {
  const record = { ...pending, rows: [{ ...pending.rows[0], sets: null }] };
  const h = harness([record]); await h.mount(); h.button(record.name).props.onClick(); await flush();
  h.button('Job 1226 · Front').props.onClick();
  await h.button('Confirm & submit this row').props.onClick();
  const popup = h.nodes().find(node => node.type === 'dialog');
  assert.ok(popup);
  assert.match(text(popup), /Nothing submitted/);
  assert.ok(!h.nodes().some(node => node.props?.className === 'login-error'));
  h.button('OK').props.onClick();
  assert.ok(!h.nodes().some(node => node.type === 'dialog'));
  assert.ok(h.nodes().some(node => node.type === 'h3' && text(node).includes('Front')));
});
test('confirmation popup waits for the user before sending approval or ERP requests', async () => {
  const record = { ...pending, rows: [{ ...pending.rows[0], cardKey: '42:2026', itemKey: 'fms:17' }] };
  const h = harness([record]); await h.mount(); h.button(record.name).props.onClick(); await flush();
  const operation = h.button('Confirm & submit all pending').props.onClick(); await flush();
  assert.ok(h.nodes().some(node => node.type === 'dialog' && text(node).includes('Confirm submission')));
  assert.ok(!h.calls.some(call => call.url.endsWith('/review') || call.url.endsWith('/save')));
  h.nodes().find(node => node.type === 'button' && text(node) === 'Cancel').props.onClick(); await operation;
  assert.ok(!h.calls.some(call => call.url.endsWith('/review') || call.url.endsWith('/save')));
});

test('saved plate folder restarts automatic work and polling preserves unsaved corrections', async () => {
  const automation = { folder: 'https://drive.google.com/drive/folders/plate-folder', queued: 1 };
  const h = harness([pending], null, null, automation); await h.mount(); h.runEffects(); await flush();
  assert.ok(h.automation); assert.equal(h.automation.aiReady, true);
  assert.ok(h.nodes().some(node => text(node).includes('every 5 minutes')));
  h.button(pending.name).props.onClick(); h.button('Job 1226 · Front').props.onClick();
  const description = h.nodes().find(node => node.type === 'label' && text(node).startsWith('Job description'));
  visible(description).find(node => node.type === 'input').props.onChange({ target: { value: 'My unsaved correction' } });
  h.syncReview();
  h.automation.onSnapshot({ imports: [{ ...pending, version: 2, rows: [row('one', 'Server replacement')] }], plateWritesEnabled: true, automation });
  assert.ok(h.nodes().some(node => node.type === 'input' && node.props.value === 'My unsaved correction'));
  assert.ok(!h.calls.some(call => call.url.endsWith('/save') || call.url.endsWith('/review')));
});

test('automatic extraction updates an open untouched uploaded register when it completes', async () => {
  const automation = { folder: 'https://drive.google.com/drive/folders/plate-folder', queued: 1 };
  const uploaded = { ...pending, status: 'uploaded', version: 0, rows: [] };
  const h = harness([uploaded], null, null, automation); await h.mount(); h.runEffects(); await flush();
  h.button(uploaded.name).props.onClick(); h.syncReview();
  h.automation.onSnapshot({ imports: [pending], plateWritesEnabled: true, automation });
  assert.equal(h.nodes().filter(node => node.props?.className === 'plate-point').length, 2);
});

test('register screen replaces Drive link and manual uploads with one Fetch & process action', async () => {
  const automation = { folder: 'https://drive.google.com/drive/folders/plate-folder', queued: 1 };
  const h = harness([pending], null, null, automation); await h.mount();
  const panel = h.nodes().find(node => node.type === 'section' && text(node).includes('Fetch plate registers'));
  assert.equal(visible(panel).filter(node => node.type === 'button').length, 1);
  assert.ok(!visible(panel).some(node => node.type === 'input'));
  assert.equal(h.button('Fetch & process').props.disabled, false);
  await h.button('Fetch & process').props.onClick();
  assert.deepEqual(h.calls.filter(call => call.url === '/api/plates/automation').map(call => call.body), [
    { stage: 'scan', retryDownloads: true }, { stage: 'process' }, { stage: 'process' },
  ]);
  assert.ok(h.nodes().some(node => text(node).includes('1 new file fetched. 1 register extracted.')));
  assert.ok(!h.calls.some(call => call.method === 'POST' && call.url === '/api/plates/imports?summary=1'));
  assert.ok(!h.calls.some(call => call.url.endsWith('/save') || call.url.endsWith('/review')));
});

test('Fetch & process requires the settings folder and shows an ongoing extraction without starting another batch', async () => {
  const unconfigured = harness(); await unconfigured.mount();
  assert.equal(unconfigured.button('Fetch & process').props.disabled, true);
  let release;
  const automation = { folder: 'https://drive.google.com/drive/folders/plate-folder' };
  const h = harness([pending], null, null, automation, [() => new Promise(resolve => { release = resolve; })]); await h.mount();
  const operation = h.button('Fetch & process').props.onClick(); await flush();
  assert.equal(h.button('Fetching & processing…').props.disabled, true);
  release({ status: 'busy' }); await operation;
  assert.ok(h.nodes().some(node => text(node).includes('extraction are already running')));
  assert.equal(h.calls.filter(call => call.url === '/api/plates/automation' && call.body.stage === 'process').length, 1);
});

test('Fetch & process refreshes the queue after extraction failure and never reports success', async () => {
  const automation = { folder: 'https://drive.google.com/drive/folders/plate-folder' };
  const h = harness([pending], null, null, automation, [new Error('AI extraction failed')]); await h.mount();
  await h.button('Fetch & process').props.onClick();
  assert.ok(h.nodes().some(node => node.type === 'dialog' && text(node).includes('AI extraction failed')));
  assert.equal(h.calls.filter(call => call.url === '/api/plates/imports?summary=1').length, 2);
});


test('lightweight plate lists fetch only the selected register before showing editable points', async () => {
  const h = harness([pending, saved], undefined, undefined, null, [], true);
  await h.mount();
  assert.equal(h.calls.filter(call => /^\/api\/plates\/imports\/[^/]+$/.test(call.url)).length, 0);
  await h.button('Pending register.jpg').props.onClick();
  assert.equal(h.calls.filter(call => call.url === '/api/plates/imports/pending').length, 1);
  assert.equal(h.calls.filter(call => call.url === '/api/plates/imports/saved').length, 0);
  assert.ok(h.nodes().some(node => node.type === 'button' && text(node).includes('Job 1226') && text(node).includes('Front')));
});

test('failed plate detail loading clears busy state and keeps the register list available', async () => {
  const h = harness([pending, saved], undefined, undefined, null, [], true);
  await h.mount();
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = (url, options) => url === '/api/plates/imports/pending'
    ? Promise.resolve(Response.json({ error: 'Detail unavailable' }, { status: 503 })) : fetchBefore(url, options);
  await h.button('Pending register.jpg').props.onClick();
  assert.ok(h.nodes().some(node => text(node).includes('Detail unavailable')));
  assert.equal(h.button('Pending register.jpg').props.disabled, false);
});
