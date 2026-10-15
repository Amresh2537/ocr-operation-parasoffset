import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server.js';
import { createSessionJwt } from '../src/lib/jwt-session.mjs';
import { canonicalIndianPhone } from '../src/lib/phone.mjs';
import { effectiveWorkspaceAccess, workspaceRequestAllowed, WORKSPACE_MODES } from '../src/lib/workspace-access-rules.mjs';
import { workspaceAccess } from '../src/lib/workspace-access.mjs';
import { createWorkspaceProxy } from '../src/lib/workspace-proxy.mjs';
import { accessChangeSchema, saveUserAccess, accessUserView, erpAccessUsers } from '../src/lib/access-administration.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const env = { ERP_ADMIN_PHONES: '9580380165', DISPATCH_ENABLED: 'true' };
const owner = { userId: 'owner', phone: '919580380165', displayName: 'Primary admin' };
const member = { userId: 'person', phone: '919876543210', displayName: 'Team member' };
const users = [owner, member].map(user => ({ ...user, name: user.displayName, role: 'user', erpActive: true }));
function accessDb(state = {}) {
  const db = memorySaveDb(state), collection = db.collection.bind(db);
  db.collection = name => {
    const base = collection(name), findOneAndUpdate = base.findOneAndUpdate.bind(base);
    base.findOneAndUpdate = async (query, update, options) => {
      if (update.$push?.history?.$each) {
        const previous = await base.findOne(query);
        const history = [...(previous?.history || []), ...update.$push.history.$each].slice(update.$push.history.$slice);
        return findOneAndUpdate(query, { ...update, $set: { ...update.$set, history }, $push: {} }, options);
      }
      return findOneAndUpdate(query, update, options);
    };
    return base;
  };
  return db;
}
const change = (overrides = {}) => accessChangeSchema.parse({ phone: '9876543210', enabled: true, admin: false, modes: ['plates'], version: 0, ...overrides });
const grant = overrides => ({ _id: member.phone, enabled: true, admin: false, modes: ['plates'], version: 1, ...overrides });

test('phone forms normalize to one permission identity and malformed grants are rejected', () => {
  for (const phone of ['9876543210', '+91 98765 43210', '00919876543210']) assert.equal(change({ phone }).phone, member.phone);
  for (const input of [{ phone: '123' }, { modes: ['all'] }, { admin: 'true' }, { version: -1 }]) assert.equal(accessChangeSchema.safeParse({ ...change(), ...input }).success, false);
});

test('users start with no workspace access; ERP role and mode-cookie claims cannot grant access', async () => {
  const db = accessDb();
  const access = await workspaceAccess({ user: { ...member, role: 'admin', modes: ['pdf', 'plates'], admin: true } }, { db, env });
  assert.equal(access.admin, false); assert.deepEqual(access.modes, []);
  assert.deepEqual(effectiveWorkspaceAccess(null, null, env).modes, []);
});

test('the configured primary admin remains protected even when its stored record is disabled', async () => {
  const access = effectiveWorkspaceAccess(owner, { enabled: false, admin: false, modes: [] }, env);
  assert.equal(access.owner, true); assert.equal(access.admin, true); assert.deepEqual(access.modes, WORKSPACE_MODES);
  const db = accessDb();
  await assert.rejects(saveUserAccess({ db, actor: owner, input: change({ phone: owner.phone, enabled: false }), users, env }), /primary administrator/);
  assert.equal(db.state.workspace_access?.length || 0, 0);
});

test('workspace grants and admin delegation are independent of ERP roles; disabled users lose all privileges', () => {
  assert.deepEqual(effectiveWorkspaceAccess(member, grant(), env).modes, ['plates']);
  const admin = effectiveWorkspaceAccess(member, grant({ admin: true }), env);
  assert.equal(admin.admin, true); assert.deepEqual(admin.modes, WORKSPACE_MODES);
  assert.deepEqual(effectiveWorkspaceAccess(member, grant({ enabled: false, admin: true }), env).modes, []);
  assert.equal(effectiveWorkspaceAccess(member, grant({ enabled: false, admin: true }), env).admin, false);
  assert.ok(!effectiveWorkspaceAccess(owner, null, { ...env, DISPATCH_ENABLED: 'false' }).modes.includes('dispatch'));
});

test('permission saves retain actor/history, update immediately, and reject unknown ERP numbers and stale edits', async () => {
  const db = accessDb();
  const first = await saveUserAccess({ db, actor: owner, input: change(), users, env });
  assert.equal(first.phone, member.phone); assert.equal(first.version, 1); assert.deepEqual(first.modes, ['plates']);
  assert.equal(first.history[0].actor.phone, owner.phone);
  await assert.rejects(saveUserAccess({ db, actor: owner, input: change(), users, env }), error => error.status === 409);
  const second = await saveUserAccess({ db, actor: owner, input: change({ version: 1, admin: true }), users, env });
  assert.equal(second.admin, true); assert.equal(second.history.length, 2); assert.equal(second.version, 2);
  const fresh = await workspaceAccess({ user: member }, { db, env }); assert.equal(fresh.admin, true);
  await assert.rejects(saveUserAccess({ db, actor: owner, input: change({ phone: '9123456789' }), users, env }), /not registered/);
});

test('concurrent permission changes cannot overwrite each other and history stays bounded', async () => {
  const db = accessDb({ workspace_access: [grant({ history: Array.from({ length: 50 }, () => ({ at: new Date(), actor: owner, after: { enabled: true, admin: false, modes: ['plates'] } })) })] });
  const inputs = [change({ version: 1, modes: ['pdf'] }), change({ version: 1, admin: true })];
  const results = await Promise.allSettled(inputs.map(input => saveUserAccess({ db, actor: owner, input, users, env })));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.status, 409);
  assert.equal(db.state.workspace_access[0].history.length, 50);
});

test('the API boundary enforces each workspace and administrator-only APIs for signed users', async () => {
  const previous = process.env.ERP_SESSION_SECRET;
  const secret = 'access-test-independent-session-secret-at-least-32'; process.env.ERP_SESSION_SECRET = secret;
  const db = accessDb({ workspace_access: [grant()] });
  const proxy = createWorkspaceProxy(session => workspaceAccess(session, { db, env }));
  const token = createSessionJwt(member, secret);
  const request = (path, method = 'GET') => new NextRequest(`https://test.invalid${path}`, { method, headers: { cookie: `paras_erp_session=${token}` } });
  try {
    for (const path of ['/api/plates/imports', '/api/plates/imports/123/save', '/api/plates/automation']) assert.equal((await proxy(request(path, 'POST'))).headers.get('x-middleware-next'), '1');
    for (const path of ['/api/imports', '/api/entries/123/save', '/api/drive/scan', '/api/dispatch/lines/123', '/api/admin/access', '/api/auth/google']) assert.equal((await proxy(request(path))).status, 403, path);
    assert.equal((await proxy(request('/api/ai', 'POST'))).status, 403);
    assert.equal((await proxy(request('/api/access'))).headers.get('x-middleware-next'), '1');
    assert.equal((await proxy(request('/api/mode', 'POST'))).headers.get('x-middleware-next'), '1');
    db.state.workspace_access[0].enabled = false;
    assert.equal((await proxy(request('/api/plates/imports'))).status, 403, 'same JWT loses access immediately');
    db.state.workspace_access[0].enabled = true; db.state.workspace_access[0].admin = true;
    assert.equal((await proxy(request('/api/admin/access', 'PUT'))).headers.get('x-middleware-next'), '1');
    db.state.workspace_access[0].admin = false;
    assert.equal((await proxy(request('/api/admin/access', 'PUT'))).status, 403, 'delegated admin revocation takes effect immediately');
  } finally { if (previous === undefined) delete process.env.ERP_SESSION_SECRET; else process.env.ERP_SESSION_SECRET = previous; }
});

test('a database failure blocks protected access instead of granting fallback permissions', async () => {
  const old = process.env.ERP_SESSION_SECRET, secret = 'access-test-independent-session-secret-at-least-32'; process.env.ERP_SESSION_SECRET = secret;
  try {
    const proxy = createWorkspaceProxy(async () => { throw Error('database unavailable'); });
    const response = await proxy(new NextRequest('https://test.invalid/api/plates/imports', { headers: { cookie: `paras_erp_session=${createSessionJwt(member, secret)}` } }));
    assert.equal(response.status, 503); assert.ok(!(await response.text()).includes('database unavailable'));
    assert.equal((await workspaceAccess({ user: owner }, { env })).admin, true);
  } finally { if (old === undefined) delete process.env.ERP_SESSION_SECRET; else process.env.ERP_SESSION_SECRET = old; }
});

test('all workspace API families reject a user assigned only a different workspace', () => {
  const paths = { pdf: ['/api/imports', '/api/imports/id/pdf', '/api/entries/groups/submit', '/api/workspace-skills', '/api/learned-rules', '/api/drive/scan'], plates: ['/api/plates/imports/id/source', '/api/plates/tally', '/api/plates/connections'], dispatch: ['/api/dispatch/bridge/status', '/api/dispatch/job-lookup'] };
  for (const allowed of WORKSPACE_MODES) for (const [mode, routes] of Object.entries(paths)) for (const path of routes) assert.equal(workspaceRequestAllowed(path, 'POST', { admin: false, modes: [allowed] }), mode === allowed, path);
});

let session, admin, db, usersRead;
const services = {
  erpSession: async () => session,
  isErpAdminSession: async () => admin,
  database: async () => db,
  erpAccessUsers: async () => { usersRead++; return users; },
  accessChangeSchema, accessUserView: (user, record) => accessUserView(user, record, env),
  saveUserAccess: options => saveUserAccess({ ...options, env }),
  errorResponse: (error, status) => Response.json({ error: error.message }, { status: error.status || status }),
};
const route = await applicationModule('src/app/api/admin/access/route.js', services, new Set(['src/lib/erp.js', 'src/lib/mongodb.js', 'src/lib/access-administration.mjs', 'src/lib/http.js']));
const put = input => route.PUT(new Request('https://test.invalid/api/admin/access', { method: 'PUT', body: JSON.stringify(input) }));
test('admin routes independently reject anonymous/non-admin callers before reading ERP or grants', async () => {
  usersRead = 0; db = accessDb(); session = null; admin = false;
  assert.equal((await route.GET()).status, 401); assert.equal((await put(change())).status, 401);
  session = { user: member };
  assert.equal((await route.GET()).status, 403); assert.equal((await put(change())).status, 403);
  assert.equal(usersRead, 0);
});

test('an administrator can list ERP users, assign access by normalized number, and promote a new administrator', async () => {
  usersRead = 0; db = accessDb(); session = { user: owner }; admin = true;
  const list = await route.GET(); assert.equal(list.status, 200); assert.equal(list.headers.get('cache-control'), 'no-store');
  assert.equal((await list.json()).users.find(user => user.phone === owner.phone).owner, true);
  const response = await put({ ...change(), phone: '9876543210', admin: true });
  assert.equal(response.status, 200); assert.equal((await response.json()).user.admin, true);
  assert.equal((await put({ ...change(), phone: owner.phone, admin: false })).status, 403);
});

test('ERP user lookup only reads data and never returns credentials or unnecessary user fields', async () => {
  const savedFetch = globalThis.fetch, key = process.env.ERP_AUTH_SERVICE_KEY;
  process.env.ERP_AUTH_SERVICE_KEY = 'test-key-not-for-output';
  globalThis.fetch = async (url, options) => { assert.ok(url.endsWith('/api/users')); assert.equal(options.headers['x-service-key'], 'test-key-not-for-output'); assert.equal(options.redirect, 'error'); return Response.json([{ id: 'one', name: 'Person', phone: '+91 9876543210', role: 'admin', isActive: true, email: 'private@example.invalid', privateData: 'not-needed' }]); };
  try { const result = await erpAccessUsers(); assert.equal(result[0].phone, canonicalIndianPhone(member.phone)); assert.equal('email' in result[0], false); assert.equal('privateData' in result[0], false); }
  finally { globalThis.fetch = savedFetch; if (key === undefined) delete process.env.ERP_AUTH_SERVICE_KEY; else process.env.ERP_AUTH_SERVICE_KEY = key; }
});
