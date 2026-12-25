import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const id = '111111111111111111111111', token = 'a'.repeat(64);
async function setup() {
  const calls = [];
  const row = { _id: id, version: 1, processingState: 'READY_TO_POST' };
  const { POST } = await applicationModule('src/app/api/dispatch/lines/[id]/route.js', {
    canAccessDispatch: async () => true,
    erpSession: async () => ({ user: { userId: 7 } }),
    database: async () => ({}),
    prepareReviewedInvoiceBilling: async () => { calls.push('billing'); return row; },
    previewManualDispatchLine: async () => { calls.push('preflight'); return { token, canSubmit: true, mode: 'NEW_INVOICE' }; },
    submitManualDispatchLine: async () => { calls.push('submit'); return { ...row, processingState: 'POSTED', erpTransactionId: 8 }; },
  }, new Set(['src/lib/mongodb.js', 'src/lib/mode.js', 'src/lib/erp.js', 'src/lib/dispatch-processing.js', 'src/lib/dispatch-invoice-billing.js']));
  const send = body => POST(new Request('http://local/line', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  return { calls, send };
}

test('save timing distinguishes database, preflight and submission without including document values', async () => {
  const { calls, send } = await setup();
  const response = await send({ action: 'save_to_erp', version: 1, summaryToken: token, manualApproval: true });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).state, 'POSTED');
  assert.deepEqual(calls, ['billing', 'preflight', 'submit']);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.match(response.headers.get('Server-Timing'), /^session;dur=\d+\.\d, db_setup;dur=\d+\.\d, billing;dur=\d+\.\d, preflight;dur=\d+\.\d, submit;dur=\d+\.\d, total;dur=\d+\.\d$/);
});

test('stale save still fails before submission and retains completed phase timings', async () => {
  const { calls, send } = await setup();
  const response = await send({ action: 'save_to_erp', version: 1, summaryToken: 'b'.repeat(64), manualApproval: true });
  assert.equal(response.status, 409);
  assert.deepEqual(calls, ['billing', 'preflight']);
  assert.match(response.headers.get('Server-Timing'), /preflight;dur=/);
  assert.doesNotMatch(response.headers.get('Server-Timing'), /submit;dur=/);
});
