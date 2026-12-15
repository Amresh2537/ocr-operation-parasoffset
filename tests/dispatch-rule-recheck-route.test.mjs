import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

test('client rule checks require login, validate cursors and use the authenticated actor and posting switch', async () => {
  let allowed = false, loggedIn = false, calls = 0, inputSeen, actorSeen, servicesSeen;
  const app = await applicationModule('src/app/api/dispatch/recheck-rules/route.js', {
    canAccessDispatch: async () => allowed,
    erpSession: async () => loggedIn ? { user: { userId: 'reviewer' } } : null,
    database: async () => { calls++; return {}; },
    recheckClientRules: async (_db, input, actor, services) => { inputSeen = input; actorSeen = actor; servicesSeen = services; return { done: true, results: [] }; },
    evaluateDispatchLine: async () => {}, postDispatchLine: async () => {}, prepareReviewedInvoiceBilling: async () => {},
    dispatchWritesEnabled: () => true,
    errorResponse: () => Response.json({ error: 'Invalid request' }, { status: 400 }),
  }, new Set(['src/lib/mode.js', 'src/lib/erp.js', 'src/lib/mongodb.js', 'src/lib/dispatch-rule-recheck.mjs',
    'src/lib/dispatch-processing.js', 'src/lib/dispatch-erp-client.js', 'src/lib/dispatch-invoice-billing.js', 'src/lib/http.js']));
  const input = { id: '111111111111111111111111', phase: 'deliveries' };
  const post = body => app.POST(new Request('http://local/api/dispatch/recheck-rules', { method: 'POST', body: JSON.stringify(body) }));
  assert.equal((await post(input)).status, 403);
  allowed = true;
  assert.equal((await post(input)).status, 401);
  loggedIn = true;
  for (const invalid of [{ ...input, phase: 'unknown' }, { ...input, actor: { userId: 'forged' } }, { ...input, after: 'bad' }])
    assert.equal((await post(invalid)).status, 400);
  assert.equal(calls, 0);
  assert.equal((await post(input)).status, 200);
  assert.deepEqual(inputSeen, input);
  assert.equal(actorSeen.userId, 'reviewer');
  assert.equal(actorSeen.type, 'user');
  assert.equal(servicesSeen.writesEnabled, true);
});
