import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

let allowed = true, loggedIn = true, calls = [];
const services = {
  canAccessDispatch: async () => allowed,
  erpSession: async () => loggedIn ? { user: { userId: 'reviewer' } } : null,
  database: async options => { calls.push(['database', options]); return {}; },
  getInvoiceOperations: async () => { calls.push(['read']); return { editable: true, charges: [] }; },
  saveInvoiceOperations: async (_db, id, input, actor) => { calls.push(['save', id, input, actor]); return { saved: true, erpWrites: 0 }; },
  errorResponse: error => Response.json({ error: error.message }, { status: error.status || 400 }),
};
const app = await applicationModule('src/app/api/dispatch/lines/[id]/operations/route.js', services,
  new Set(['src/lib/mode.js', 'src/lib/erp.js', 'src/lib/mongodb.js', 'src/lib/http.js', 'src/lib/dispatch-invoice-operations.js']));
const id = '111111111111111111111111', options = { params: Promise.resolve({ id }) };
const body = () => ({ token: 'a'.repeat(64), allocations: [{ chargeId: '222222222222222222222222', shares: [{ lineId: id, amount: '126.00' }] }] });
const post = input => app.POST(new Request('http://local/api/dispatch/lines/id/operations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }), options);

test('operations billing requires dispatch access and a signed-in operator before touching data', async () => {
  calls = []; allowed = false;
  assert.equal((await app.GET(new Request('http://local'), options)).status, 403);
  assert.equal((await post(body())).status, 403);
  assert.equal(calls.length, 0);
  allowed = true; loggedIn = false;
  assert.equal((await post(body())).status, 401);
  assert.equal(calls.length, 0);
  loggedIn = true;
});

test('operation preview only reads; saving binds the session actor and cannot supply quantity or posting flags', async () => {
  calls = [];
  assert.equal((await app.GET(new Request('http://local'), options)).status, 200);
  assert.deepEqual(calls.map(call => call[0]), ['database', 'read']);
  for (const invalid of [
    { ...body(), dispatchQty: 999 }, { ...body(), approved: true }, { ...body(), actor: { userId: 'someone-else' } },
    { ...body(), allocations: [{ chargeId: '222222222222222222222222', shares: [{ lineId: id, amount: '-1' }] }] },
  ]) {
    calls = []; assert.equal((await post(invalid)).status, 400); assert.equal(calls.length, 0);
  }
  assert.equal((await post(body())).status, 200);
  assert.deepEqual(calls.at(-1)[3], { type: 'user', userId: 'reviewer' });
  assert.equal(calls.at(-1)[2].note, '');
});
