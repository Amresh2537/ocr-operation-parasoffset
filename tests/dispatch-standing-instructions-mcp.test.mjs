import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const { handleDispatchMcp } = await applicationModule('src/lib/dispatch-mcp-server.js', { requireAiConnection: async () => ({ provider: 'anthropic', model: 'test-claude' }) },
  new Set(['src/lib/dispatch-processing.js', 'src/lib/dispatch-erp-client.js', 'src/lib/ai-settings.js']));
async function call(db, name, args, scopes = ['dispatch:read', 'dispatch:edit']) {
  const response = await handleDispatchMcp(new Request('https://example.com/api/dispatch/mcp', { method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  }), { db, grant: { _id: 'connection', name: 'Claude', owner: { userId: 'owner' }, scopes } });
  assert.equal(response.status, 200);
  return (await response.json()).result;
}

test('MCP saves, lists, previews and disables standing instructions with version and permission checks', async () => {
  const id = '123456789012345678901234';
  const db = memorySaveDb({ dispatch_lines: [{ _id: id, companyKey: 'paras', voucherNumber: 'INV1', version: 1,
    proposedPayloads: [{ dispatchType: 'Invoice', dispatchQty: '10', invoiceNo: 'INV1', rate: '12', jobValue: '120' }] }] });
  const input = { companyKey: 'paras', ruleId: 'require-po', version: 0, instruction: 'Require a purchase order before posting.',
    mode: 'enforced', active: true, actions: [{ kind: 'require_fields', fields: ['poNumber'], message: 'Purchase order required.' }], note: 'User standing instruction' };
  const denied = await call(db, 'dispatch_set_standing_instruction', input, ['dispatch:read']);
  assert.ok(denied.isError);
  assert.equal(db.state.dispatch_standing_instructions?.length || 0, 0);
  const saved = await call(db, 'dispatch_set_standing_instruction', input);
  assert.equal(saved.structuredContent.version, 1);
  assert.equal(saved.structuredContent.execution, 'backend_enforced');
  const listed = await call(db, 'dispatch_list_standing_instructions', { companyKey: 'paras' });
  assert.equal(listed.structuredContent.rules.length, 2);
  const preview = await call(db, 'dispatch_preview_standing_instructions', { id });
  assert.match(preview.structuredContent.flags[0].reason, /Purchase order required/);
  assert.equal(preview.structuredContent.freshErpValidated, false);
  const entry = await call(db, 'dispatch_get_entry', { id });
  assert.equal(entry.structuredContent.standingInstructions[0].ruleId, 'require-po');
  const stale = await call(db, 'dispatch_set_standing_instruction', input);
  assert.ok(stale.isError);
  const disabled = await call(db, 'dispatch_set_standing_instruction', { ...input, version: 1, active: false });
  assert.equal(disabled.structuredContent.version, 2);
  assert.equal((await call(db, 'dispatch_preview_standing_instructions', { id })).structuredContent.flags.length, 0);
});

test('MCP advertises support and tells Claude to add backend support before processing unsupported instructions', async () => {
  const db = memorySaveDb();
  const capabilities = await call(db, 'dispatch_rule_capabilities', {});
  assert.ok(capabilities.structuredContent.standingInstructionActions.includes('non_job_dispatch'));
  assert.equal(capabilities.structuredContent.dedicatedRuleTools.quantityTolerance, 'dispatch_set_posting_rule');
  assert.equal(capabilities.structuredContent.unsupported.processingBlocked, true);
  const instruction = 'For new school launches, include a short explanation of any unusual packaging in the review.';
  const saved = await call(db, 'dispatch_set_standing_instruction', { companyKey: '*', ruleId: 'school-launch-guidance', version: 0,
    instruction, mode: 'guidance', active: true, note: 'Explicit instruction from the user' });
  assert.equal(saved.structuredContent.execution, 'assistant_guidance_only');
  assert.equal(saved.structuredContent.requiresBackendSupport, true);
  assert.equal(saved.structuredContent.processingBlocked, true);
  assert.match(saved.structuredContent.nextAction, /First add support/);
  const listed = await call(db, 'dispatch_list_standing_instructions', {});
  assert.equal(listed.structuredContent.rules.find(rule => rule.ruleId === 'school-launch-guidance').instruction, instruction);
});

test('MCP preview holds matching unsupported guidance even before a payload exists', async () => {
  const id = '123456789012345678901234';
  const db = memorySaveDb({ dispatch_lines: [{ _id: id, companyKey: 'paras', partyName: 'Client', proposedPayloads: [] }] });
  await call(db, 'dispatch_set_standing_instruction', { companyKey: 'paras', ruleId: 'unsupported-packing', version: 0,
    instruction: 'Apply a new packing rule that needs backend support.', mode: 'guidance', active: true,
    conditions: [{ field: 'partyName', operator: 'equals', value: 'Client' }], note: 'User requested processing rule' });
  const preview = await call(db, 'dispatch_preview_standing_instructions', { id });
  assert.equal(preview.structuredContent.flags[0].code, 'unsupported_standing_instruction');
  assert.match(preview.structuredContent.flags[0].reason, /First add support/);
});

test('MCP cannot enable automatic ERP fallback without posting permission, and an editor can stop it', async t => {
  const previous = process.env.TALLY_COMPANY_NAME; process.env.TALLY_COMPANY_NAME = 'PARAS';
  t.after(() => { if (previous === undefined) delete process.env.TALLY_COMPANY_NAME; else process.env.TALLY_COMPANY_NAME = previous; });
  const db = memorySaveDb();
  const input = { enabled: true, autoPost: true, dailyLimit: 20, version: 0 };
  const denied = await call(db, 'dispatch_set_ai_fallback', input);
  assert.ok(denied.isError);
  assert.equal(db.state.dispatch_settings?.length || 0, 0);
  const saved = await call(db, 'dispatch_set_ai_fallback', input, ['dispatch:read', 'dispatch:edit', 'dispatch:post']);
  assert.equal(saved.structuredContent.enabled, true);
  const status = await call(db, 'dispatch_ai_fallback_status', {});
  assert.equal(status.structuredContent.policy.autoPost, true);
  assert.equal(status.structuredContent.policy.dailyLimit, 20);
  const stopped = await call(db, 'dispatch_set_ai_fallback', { ...input, enabled: false, version: 1 });
  assert.equal(stopped.structuredContent.enabled, false);
});
