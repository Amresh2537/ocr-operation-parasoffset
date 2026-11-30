import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const row = { _id: '123456789012345678901234', voucherNumber: '2409/2026-27', partyName: 'RAMSONS INDUSTRIES', itemName: 'PRINTED BOX', description: 'PREMIUM BOTTLE BOX', quantity: 2640, amount: 44880, version: 3, processingState: 'REVIEW_REQUIRED', source: { rawXmlUrl: 'private-raw-source-url' }, sourceOriginal: { secret: 'must-not-leave-server' }, events: [{ secret: 'internal-audit' }] };
let writes = 0;
const { handleDispatchMcp } = await applicationModule('src/lib/dispatch-mcp-server.js', {
  evaluateDispatchLine: async () => { writes++; return row; },
  saveDispatchOverride: async () => { writes++; return row; },
  postDispatchLine: async () => { writes++; return row; },
  verifyDispatchLine: async () => { writes++; return row; },
  findErpJobCards: async () => [], findFmsEntries: async () => [], listDispatchOrders: async () => [], listDispatchTransactions: async () => [],
}, new Set(['src/lib/dispatch-processing.js', 'src/lib/dispatch-erp-client.js']));
const db = { collection: () => ({ findOne: async () => row, insertOne: async () => ({ insertedId: 'audit' }), updateOne: async () => ({ modifiedCount: 1 }),
  countDocuments: async () => 1,
  find: () => ({ sort() { return this; }, skip() { return this; }, limit() { return this; }, toArray: async () => [row] }),
}) };
const grant = scopes => ({ _id: 'connection', name: 'Claude', owner: { userId: '7' }, scopes });
async function rpc(method, params, scopes = ['dispatch:read'], context = {}) {
  const response = await handleDispatchMcp(new Request('https://example.com/api/dispatch/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }), { db, grant: grant(scopes), ...context });
  assert.equal(response.status, 200);
  return response.json();
}
test('official MCP transport initializes and advertises only granted tools', async () => {
  const init = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result.serverInfo.name, 'paras-dispatch');
  const read = (await rpc('tools/list', {})).result.tools.map(tool => tool.name);
  assert.ok(read.includes('dispatch_get_entry'));
  assert.ok(read.includes('dispatch_automation_status'));
  assert.ok(!read.includes('dispatch_set_automation'));
  assert.ok(!read.includes('dispatch_process_pending'));
  assert.ok(read.includes('dispatch_posting_summary'));
  assert.ok(read.includes('dispatch_list_learning_rules'));
  assert.ok(read.includes('dispatch_preview_learning'));
  assert.ok(read.includes('dispatch_list_posting_rules'));
  assert.ok(read.includes('dispatch_list_standing_instructions'));
  assert.ok(read.includes('dispatch_preview_standing_instructions'));
  assert.ok(!read.includes('dispatch_set_standing_instruction'));
  assert.ok(!read.includes('dispatch_set_posting_rule'));
  assert.ok(!read.includes('dispatch_teach_learning_rule'));
  assert.ok(!read.includes('dispatch_set_learning_rule'));
  assert.ok(!read.includes('dispatch_save_correction'));
  assert.ok(read.includes('dispatch_preview_erp_correction'));
  assert.ok(!read.includes('dispatch_apply_erp_correction'));
  const edit = (await rpc('tools/list', {}, ['dispatch:read', 'dispatch:edit'])).result.tools.map(tool => tool.name);
  assert.ok(edit.includes('dispatch_save_correction'));
  assert.ok(edit.includes('dispatch_set_posting_rule'));
  assert.ok(edit.includes('dispatch_set_standing_instruction'));
  assert.ok(edit.includes('dispatch_teach_learning_rule'));
  assert.ok(edit.includes('dispatch_set_learning_rule'));
  assert.ok(!edit.includes('dispatch_post_entry'));
  assert.ok(!edit.includes('dispatch_set_automation'));
  assert.ok(!edit.includes('dispatch_process_pending'));
  const full = (await rpc('tools/list', {}, ['dispatch:read', 'dispatch:edit', 'dispatch:post'])).result.tools.map(tool => tool.name);
  assert.ok(full.includes('dispatch_set_automation'));
  assert.ok(full.includes('dispatch_process_pending'));
  const postOnly = (await rpc('tools/list', {}, ['dispatch:read', 'dispatch:post'])).result.tools.map(tool => tool.name);
  assert.ok(!postOnly.includes('dispatch_set_automation'));
  assert.ok(!postOnly.includes('dispatch_process_pending'));
  assert.ok(!edit.includes('dispatch_apply_erp_correction'));
  assert.ok((await rpc('tools/list', {}, ['dispatch:read', 'dispatch:post'])).result.tools.some(tool => tool.name === 'dispatch_post_entry'));
  assert.ok((await rpc('tools/list', {}, ['dispatch:read', 'dispatch:post'])).result.tools.some(tool => tool.name === 'dispatch_apply_erp_correction'));
});

test('cloud tools schedule explicitly enabled automation and process a customer without changing the policy', async t => {
  const previous = { company: process.env.TALLY_COMPANY_NAME, writes: process.env.DISPATCH_WRITE_ENABLED };
  process.env.TALLY_COMPANY_NAME = 'PARAS'; process.env.DISPATCH_WRITE_ENABLED = 'true';
  t.after(() => {
    for (const [key, value] of [['TALLY_COMPANY_NAME', previous.company], ['DISPATCH_WRITE_ENABLED', previous.writes]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const saved = memorySaveDb();
  let scheduled = 0, stepped = 0;
  const context = { db: saved, scheduleProcessing: () => { scheduled++; }, pendingServices: {
    startReceivedPush: async () => ({ runId: 'customer', status: 'RUNNING' }),
    stepReceivedPush: async () => { stepped++; return { status: 'COMPLETED', totals: { posted: 1, held: 2 } }; },
  } };
  const scopes = ['dispatch:read', 'dispatch:edit', 'dispatch:post'];
  const args = { companyKey: 'paras', enabled: true, version: 0, note: 'Explicit company-wide authorization' };
  const response = await rpc('tools/call', { name: 'dispatch_set_automation', arguments: args }, scopes, context);
  assert.ok(!response.result.isError);
  assert.equal(response.result.structuredContent.processingScheduled, true);
  assert.equal(response.result.structuredContent.completed, false);
  assert.equal(scheduled, 1);
  const stale = await rpc('tools/call', { name: 'dispatch_set_automation', arguments: args }, scopes, context);
  assert.equal(stale.result.isError, true);
  assert.equal(scheduled, 1);
  const processed = await rpc('tools/call', { name: 'dispatch_process_pending', arguments: { companyKey: 'paras', buyer: 'SURBHI AGENCIES' } }, scopes, context);
  assert.equal(processed.result.structuredContent.run.totals.held, 2);
  assert.equal(processed.result.structuredContent.morePending, false);
  assert.equal(stepped, 1);
  const denied = await rpc('tools/call', { name: 'dispatch_process_pending', arguments: { companyKey: 'paras', buyer: 'SURBHI AGENCIES' } }, ['dispatch:read', 'dispatch:edit'], context);
  assert.ok(denied.error || denied.result?.isError);
  assert.equal(stepped, 1);
});

test('get, search and correction responses expose effective challan/S.No/DN links while retaining source evidence privately', async () => {
  Object.assign(row, { challanNo: '', serialReference: '2686', linkedDnNos: '', invoiceContext: { dispatchDocumentNumber: '1971' },
    overrides: { values: { serialReference: '2693', linkedDnNos: 'POPL/1402/26-27' }, note: 'Private audit note' } });
  try {
    for (const [name, args, scopes] of [
      ['dispatch_get_entry', { id: row._id }, ['dispatch:read']],
      ['dispatch_search_entries', {}, ['dispatch:read']],
      ['dispatch_save_correction', { id: row._id, version: 3, values: { serialReference: '2693' }, note: 'Correct printed S.No' }, ['dispatch:read', 'dispatch:edit']],
    ]) {
      const response = await rpc('tools/call', { name, arguments: args }, scopes);
      assert.ok(!response.result.isError);
      const result = response.result.structuredContent.rows?.[0] || response.result.structuredContent;
      assert.equal(result.challanNo, '1971');
      assert.equal(result.dispatchDocumentNumber, '1971');
      assert.equal(result.serialReference, '2693');
      assert.equal(result.linkedDnNos, 'POPL/1402/26-27');
      assert.doesNotMatch(response.result.content[0].text, /Private audit note|must-not-leave-server/);
    }
    assert.equal(row.serialReference, '2686');
  } finally {
    for (const field of ['challanNo', 'serialReference', 'linkedDnNos', 'invoiceContext', 'overrides']) delete row[field];
  }
});

test('MCP read-back shows real Sheet allocation and identity blockers without exposing raw source evidence', async () => {
  row.tallySheetEvidence = { references: { allocationRequired: true }, reason: 'Item identities differ.', privateRaw: 'must-not-leave-source' };
  row.tallySheetPendingReconciliation = true;
  try {
    const response = await rpc('tools/call', { name: 'dispatch_get_entry', arguments: { id: row._id } });
    const status = response.result.structuredContent.postingStatus;
    assert.equal(status.state, 'BLOCKED');
    assert.ok(status.blockers.some(blocker => blocker.code === 'source_identity_conflict'));
    assert.ok(status.blockers.some(blocker => blocker.code === 'source_allocation_missing'));
    assert.doesNotMatch(response.result.content[0].text, /must-not-leave-source|privateRaw/);
  } finally {
    delete row.tallySheetEvidence;
    delete row.tallySheetPendingReconciliation;
  }
});
test('tool results expose business fields but never raw source links or internal documents', async () => {
  const response = await rpc('tools/call', { name: 'dispatch_get_entry', arguments: { id: row._id } });
  const text = response.result.content[0].text;
  assert.equal(response.result.structuredContent.partyName, 'RAMSONS INDUSTRIES');
  assert.match(text, /RAMSONS INDUSTRIES/);
  assert.doesNotMatch(text, /must-not-leave-server|private-raw-source-url|internal-audit/);
  const corrected = await rpc('tools/call', { name: 'dispatch_save_correction', arguments: { id: row._id, version: 3, values: { orderId: 1 }, note: 'Confirmed matching order' } }, ['dispatch:read', 'dispatch:edit']);
  assert.doesNotMatch(corrected.result.content[0].text, /must-not-leave-server|private-raw-source-url|internal-audit/);
});

test('get and search expose the actual pending ERP reason instead of a generic verification message', async () => {
  const previous = row.processingState;
  row.processingState = 'VERIFICATION_REQUIRED';
  row.lastTechnicalError = 'ERP transaction 3660 remains nonbillable; billing eligibility needs correction.';
  try {
    for (const [name, args] of [['dispatch_get_entry', { id: row._id }], ['dispatch_search_entries', {}]]) {
      const response = await rpc('tools/call', { name, arguments: args });
      const result = response.result.structuredContent.rows?.[0] || response.result.structuredContent;
      assert.equal(result.lastTechnicalError, row.lastTechnicalError);
      assert.equal(result.postingStatus.reason, row.lastTechnicalError);
      assert.equal(result.postingStatus.state, 'VERIFYING');
      assert.doesNotMatch(response.result.content[0].text, /private-raw-source-url|must-not-leave-server/);
    }
  } finally { row.processingState = previous; delete row.lastTechnicalError; }
});
test('read-only tokens cannot invoke edit or ERP-post tools; malformed identifiers never reach handlers', async () => {
  writes = 0;
  const denied = await rpc('tools/call', { name: 'dispatch_post_entry', arguments: { id: row._id, version: 3 } });
  assert.ok(denied.error || denied.result?.isError);
  const malformed = await rpc('tools/call', { name: 'dispatch_recheck_entry', arguments: { id: '{$ne:null}' } }, ['dispatch:read', 'dispatch:edit']);
  assert.ok(malformed.error || malformed.result?.isError);
  assert.equal(writes, 0);
});
test('ERP lookup accepts legacy JOB/date and document searches with explicit inconclusive results', async () => {
  for (const args of [{ job: '1148', date: '2026-10-17' }, { challanNo: '1498' }, { dnNo: 'POPL/1235/26-27' }, { invoiceNo: '2472/2026-27' }, { serialNumber: '2693', date: '2026-10-17' }]) {
    const response = await rpc('tools/call', { name: 'dispatch_lookup_erp_job', arguments: args });
    assert.ok(!response.result.isError);
    assert.equal(response.result.structuredContent.status, 'not_found_by_lookup');
    assert.deepEqual(response.result.structuredContent.transactions, []);
    assert.match(response.result.structuredContent.notes.join(' '), /never proof/);
  }
  const invalid = await rpc('tools/call', { name: 'dispatch_lookup_erp_job', arguments: {} });
  assert.equal(invalid.result.isError, true);
});
