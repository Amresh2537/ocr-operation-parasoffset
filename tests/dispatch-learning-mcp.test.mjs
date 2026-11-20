import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

let posts = 0;
const { handleDispatchMcp } = await applicationModule('src/lib/dispatch-mcp-server.js', {
  listDispatchOrders: async () => [{ id: 12, jobCardNo: 1118, itemName: 'PREMIUM BOTTLE CARTON', partyName: 'Buyer' }],
  postDispatchLine: async () => { posts++; throw Error('Teaching must not post to ERP'); },
}, new Set(['src/lib/dispatch-processing.js', 'src/lib/dispatch-erp-client.js']));
function setup() {
  const example = { _id: new ObjectId(), companyKey: 'paras', partyName: 'Buyer', itemName: 'PRINTED BOX', description: 'PBC BOX',
    version: 3, processingState: 'REVIEW_REQUIRED', overrides: { values: { jobCardNo: '1118', orderId: 12 } } };
  const next = { ...example, _id: new ObjectId(), overrides: undefined };
  const db = memorySaveDb({ dispatch_lines: [example, next] });
  const input = { id: String(example._id), version: 3, kind: 'product_alias', sourceText: 'PBC BOX', note: 'Our buyer calls the premium bottle carton PBC BOX.' };
  async function call(name, args, scopes = ['dispatch:read', 'dispatch:edit']) {
    const response = await handleDispatchMcp(new Request('https://example.com/api/dispatch/mcp', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    }), { db, grant: { _id: 'connection', name: 'test', owner: { userId: 'admin' }, scopes } });
    assert.equal(response.status, 200);
    return response.json();
  }
  return { db, example, next, input, call };
}

test('MCP teaches, lists, previews and disables persistent learning with audit, review default and no ERP posts', async () => {
  const { db, next, input, call } = setup();
  const taught = await call('dispatch_teach_learning_rule', input);
  assert.equal(taught.result.isError, undefined, JSON.stringify(taught));
  const rule = taught.result.structuredContent;
  assert.equal(rule.mode, 'review');
  assert.equal(rule.targetItemName, 'PREMIUM BOTTLE CARTON');
  const listed = await call('dispatch_list_learning_rules', {});
  assert.equal(listed.result.structuredContent.rules.length, 1);
  assert.equal(listed.result.structuredContent.rules[0].createdBy, undefined);
  const preview = await call('dispatch_preview_learning', { id: String(next._id) }, ['dispatch:read']);
  assert.equal(preview.result.structuredContent.reviewRequired, true);
  assert.equal(preview.result.structuredContent.hints.productName, 'PREMIUM BOTTLE CARTON');
  assert.equal(next.description, 'PBC BOX');
  const disabled = await call('dispatch_set_learning_rule', { ruleId: rule.id, version: 1, active: false });
  assert.equal(disabled.result.structuredContent.active, false);
  assert.equal(db.state.dispatch_mcp_audit.length, 4);
  assert.ok(db.state.dispatch_mcp_audit.every(row => row.status === 'FINISHED'));
  assert.equal(posts, 0);
});

test('read-only clients cannot teach or enable learning rules, and malformed rules are rejected', async () => {
  const { db, input, call } = setup();
  const denied = await call('dispatch_teach_learning_rule', input, ['dispatch:read']);
  assert.ok(denied.error || denied.result?.isError);
  const malformed = await call('dispatch_teach_learning_rule', { ...input, kind: 'execute_code' });
  assert.ok(malformed.error || malformed.result?.isError);
  const enableDenied = await call('dispatch_set_learning_rule', { ruleId: 'a'.repeat(64), version: 1, active: true, mode: 'automatic' }, ['dispatch:read']);
  assert.ok(enableDenied.error || enableDenied.result?.isError);
  assert.equal(db.state.dispatch_learning_rules?.length || 0, 0);
  assert.equal(posts, 0);
});

test('MCP reports stale example and rule edits without changing a saved learning', async () => {
  const { db, example, input, call } = setup();
  const stale = await call('dispatch_teach_learning_rule', { ...input, version: 2 });
  assert.equal(stale.result.isError, true);
  assert.match(stale.result.structuredContent.error, /Example changed/);
  const taught = await call('dispatch_teach_learning_rule', input);
  const rule = taught.result.structuredContent;
  const changed = await call('dispatch_set_learning_rule', { ruleId: rule.id, version: 1, active: true, mode: 'automatic' });
  assert.equal(changed.result.structuredContent.mode, 'automatic');
  const rejected = await call('dispatch_set_learning_rule', { ruleId: rule.id, version: 1, active: false });
  assert.equal(rejected.result.isError, true);
  assert.equal(db.state.dispatch_learning_rules[0].active, true);
  assert.equal(example.version, 3);
});
