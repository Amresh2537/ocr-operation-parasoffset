import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import WorkflowFeedback from '../src/components/WorkflowFeedback.js';
import { workflowActivity, withWorkflowActivity, runBulkSaveBatches, documentWorkflow } from '../src/lib/workflow-progress.mjs';
test('queue skeleton/spinner and bulk 3/10 progress render accessibly; idle UI is empty', () => {
  assert.equal(renderToStaticMarkup(createElement(WorkflowFeedback, {})), '');
  for (const props of [{ queueLoading: true }, { queueLoading: true, blocking: false }]) {
    const queue = renderToStaticMarkup(createElement(WorkflowFeedback, props));
    assert.match(queue, /Loading queue/); assert.match(queue, /role="status"/);
    assert.match(queue, /class="workflow-feedback"/);
    assert.match(queue, /class="queue-skeleton"/);
    assert.doesNotMatch(queue, /class="workflow-inline"/);
  }
  const progress = renderToStaticMarkup(createElement(WorkflowFeedback, { activity: 'Saving', progress: { completed: 3, total: 10 } }));
  assert.match(progress, /3\/10/); assert.match(progress, /<progress value="3" max="10"/);
});
test('document processing is inline while ERP save and verification retain their action feedback', () => {
  for (const url of ['/api/imports/1/extract', '/api/drive/scan']) {
    assert.equal(documentWorkflow(url), true);
    const markup = renderToStaticMarkup(createElement(WorkflowFeedback, { activity: workflowActivity(url), blocking: false }));
    assert.match(markup, /workflow-inline/);
    assert.doesNotMatch(markup, /class="workflow-feedback"/);
  }
  for (const url of ['/api/entries/1/save', '/api/entries/1/verify']) {
    assert.equal(documentWorkflow(url), false);
    assert.match(renderToStaticMarkup(createElement(WorkflowFeedback, { activity: workflowActivity(url) })), /class="workflow-feedback"/);
  }
});
test('loader centers in the desktop workspace and adapts to mobile with reduced-motion support', () => {
  const css = readFileSync(new URL('../src/app/globals.css', import.meta.url), 'utf8');
  assert.match(css, /\.shell \{ --sidebar-width:250px;[^}]*grid-template-columns:var\(--sidebar-width\)/);
  assert.match(css, /\.workflow-feedback \{[^}]*position:fixed;[^}]*inset:0 0 0 var\(--sidebar-width\);[^}]*place-items:center/);
  assert.match(css, /@media \(max-width:900px\) \{ \.workflow-feedback \{ inset:104px 0 0/);
  assert.match(css, /@media \(prefers-reduced-motion:reduce\) \{ \.workflow-spinner,\.workflow-orbit,\.skeleton-row \{ animation:none/);
});
test('import/save/verify loaders stay active through action and clear on both success and failure', async () => {
  for (const [url, expected] of [['/api/imports/pre-extracted', /Importing JSON/], ['/api/entries/1/save', /readback/], ['/api/entries/1/verify', /Verifying/]]) {
    const states = []; const label = workflowActivity(url); assert.match(label, expected);
    await withWorkflowActivity(label, async () => { assert.equal(states.at(-1), label); }, value => states.push(value));
    assert.equal(states.at(-1), '');
    await assert.rejects(withWorkflowActivity(label, async () => { throw new Error('Mock failure'); }, value => states.push(value)));
    assert.equal(states.at(-1), '');
  }
});
test('bulk progress advances only after returned batches, including partial failures; transport failure stops further work', async () => {
  const ids = Array.from({ length: 10 }, (_, i) => String(i)); const progress = []; const batches = [];
  await runBulkSaveBatches(ids, async batch => { batches.push(batch); return { results: batch.map(id => ({ id, status: id === '1' ? 'CONFIRMATION_REQUIRED' : 'SAVED' })) }; }, state => progress.push(state.completed));
  assert.deepEqual(batches.map(batch => batch.length), [3, 3, 3, 1]); assert.deepEqual(progress, [0, 3, 6, 9, 10]);
  let calls = 0;
  await assert.rejects(runBulkSaveBatches(ids, async () => { if (++calls === 2) throw new Error('Disconnected'); return {}; }, () => {})); assert.equal(calls, 2);
});
