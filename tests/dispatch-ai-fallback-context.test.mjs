import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

test('Claude receives the native FMS posting preview and does not require a dispatch order or unrelated customer rows', async () => {
  const row = { companyKey: 'paras', voucherTypeName: 'Delivery Challan', voucherNumber: 'POPL/1/26-27', voucherDate: '2026-11-30',
    partyName: 'Client', itemName: 'PRINTED BOOKS', description: 'ELEPHANT\nJOB 90 S.No 101', jobReference: '90', serialReference: '101',
    quantity: 10, unit: 'Nos', flags: [{ code: 'missing_dispatch_order', reason: 'Legacy missing order hold.' }] };
  const entry = { id: 1, jobNo: 90, jobCardId: 100, serialNumber: 101, partyName: 'Client', itemName: 'ELEPHANT', qty: '100', date: '01/11/2026' };
  let unrelatedOrders = [];
  const { runDispatchAiFallback } = await applicationModule('src/lib/dispatch-ai-fallback.js', {
    dispatchWritesEnabled: () => true,
    lookupCandidatesForLine: async () => ({ orders: unrelatedOrders, jobEntries: [entry] }),
    listDispatchTransactions: async () => [],
    runDispatchAiReview: async (_db, io) => io.context(row),
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-processing.js', 'src/lib/ai-generation.js', 'src/lib/ai-settings.js', 'src/lib/dispatch-ai-review.mjs']));
  const db = memorySaveDb();
  const context = await runDispatchAiFallback(db);
  assert.equal(context.input.serverRulesPreview.state, 'READY_TO_POST');
  assert.match(context.input.serverRulesPreview.note, /without a dispatch order/);
  assert.equal(context.input.fmsItems[0].serialNumber, 101);
  unrelatedOrders = Array.from({ length: 60 }, (_, index) => ({ id: index + 1, jobCardNo: 90, partyName: 'Another buyer', itemName: `Unrelated ${index}` }));
  const filtered = await runDispatchAiFallback(db);
  assert.equal(filtered.truncated, false);
  assert.deepEqual(filtered.input.orders, []);
});
