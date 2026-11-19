import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { authenticateMcpToken, approveMcpAuthorization, createMcpAuthorization, createMcpGrant, exchangeMcpToken, issueMcpTokens, mcpHash, mcpMetadata, mcpOrigin, mcpScopes, readMcpBody, registerMcpClient } from '../src/lib/dispatch-mcp-auth.mjs';

function memoryDb() {
  const collections = new Map();
  return { collections, collection(name) {
    if (!collections.has(name)) collections.set(name, new Map());
    const rows = collections.get(name);
    const matches = (row, query) => Object.entries(query).every(([key, value]) => value?.$gt ? row[key] > value.$gt : value === null ? row[key] == null : row[key] === value);
    const find = query => [...rows.values()].find(row => matches(row, query));
    const update = (row, changes, fresh) => {
      if (fresh) Object.assign(row, structuredClone(changes.$setOnInsert || {}));
      Object.assign(row, structuredClone(changes.$set || {}));
      for (const [key, increment] of Object.entries(changes.$inc || {})) row[key] = (row[key] || 0) + increment;
    };
    return {
      async insertOne(row) { assert.ok(!rows.has(row._id)); rows.set(row._id, structuredClone(row)); return { insertedId: row._id }; },
      async findOne(query) { return structuredClone(find(query) || null); },
      async updateOne(query, changes) { const row = find(query); if (!row) return { modifiedCount: 0 }; update(row, changes); return { modifiedCount: 1 }; },
      async findOneAndUpdate(query, changes, options = {}) {
        let row = find(query), fresh = false;
        if (!row && options.upsert) { row = { ...query }; rows.set(row._id, row); fresh = true; }
        if (!row) return null;
        const before = structuredClone(row); update(row, changes, fresh);
        return structuredClone(options.returnDocument === 'before' ? before : row);
      },
    };
  } };
}
const origin = 'https://dispatch.example.com', resource = `${origin}/api/dispatch/mcp`;
const owner = { userId: '7', phone: '+919999999999' };
const request = token => new Request(resource, { headers: { Authorization: `Bearer ${token}` } });
async function authorization(db) {
  const client = await registerMcpClient(db, { client_name: 'ChatGPT', redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'], token_endpoint_auth_method: 'none' });
  const verifier = randomBytes(32).toString('base64url');
  const params = new URLSearchParams({ client_id: client.client_id, redirect_uri: client.redirect_uris[0], response_type: 'code', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), state: 'state-123', resource, scope: 'dispatch:read dispatch:edit' });
  const pending = await createMcpAuthorization(db, params, origin);
  const redirect = new URL(await approveMcpAuthorization(db, pending._id, owner, true));
  return { client, verifier, pending, redirect, input: { grant_type: 'authorization_code', client_id: client.client_id, code: redirect.searchParams.get('code'), redirect_uri: client.redirect_uris[0], code_verifier: verifier, resource } };
}

test('OAuth discovery uses the same issuer and audience; production requires a configured HTTPS origin', () => {
  assert.throws(() => mcpOrigin(new Request('https://example.com'), { NODE_ENV: 'production' }), /Set DISPATCH/);
  assert.equal(mcpOrigin(new Request('http://localhost:3000'), { NODE_ENV: 'development' }), 'http://localhost:3000');
  assert.equal(mcpOrigin(new Request('https://preview.example'), { NODE_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'production.example.com' }), 'https://production.example.com');
  assert.throws(() => mcpOrigin(new Request(origin), { NODE_ENV: 'production', DISPATCH_MCP_PUBLIC_URL: 'http://localhost' }), /Invalid/);
  assert.equal(mcpMetadata(origin).authorization.issuer, mcpMetadata(origin).resource.authorization_servers[0]);
  assert.equal(mcpMetadata(origin).resource.resource, resource);
  assert.deepEqual(mcpScopes(), ['dispatch:read', 'dispatch:edit']);
  assert.throws(() => mcpScopes(['dispatch:read', 'admin']), /Invalid/);
});

test('OAuth requires exact registered redirects, admin consent, PKCE, audience and one-time codes', async () => {
  const db = memoryDb(), flow = await authorization(db);
  assert.equal(flow.redirect.searchParams.get('state'), 'state-123');
  assert.equal(flow.redirect.searchParams.get('iss'), origin);
  await assert.rejects(approveMcpAuthorization(db, flow.pending._id, owner, true), /already used/);
  await assert.rejects(exchangeMcpToken(db, { ...flow.input, code_verifier: randomBytes(32).toString('base64url') }, resource, async () => true), /Invalid/);
  const tokens = await exchangeMcpToken(db, flow.input, resource, async () => true);
  assert.equal(tokens.scope, 'dispatch:read dispatch:edit');
  await assert.rejects(exchangeMcpToken(db, flow.input, resource, async () => true), /Invalid/);
  const grant = await authenticateMcpToken(db, request(tokens.access_token), resource, async () => true);
  assert.deepEqual(grant.scopes, ['dispatch:read', 'dispatch:edit']);
  await assert.rejects(authenticateMcpToken(db, request(tokens.access_token), `${origin}/other`, async () => true), /revoked/);
  const stored = [...db.collections.get('dispatch_mcp_tokens').values()];
  assert.ok(stored.every(row => !JSON.stringify(row).includes(tokens.access_token) && !JSON.stringify(row).includes(tokens.refresh_token)));
  const other = await registerMcpClient(db, { redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] });
  await assert.rejects(createMcpAuthorization(db, new URLSearchParams({ client_id: other.client_id, redirect_uri: 'https://evil.example/callback' }), origin), /redirect/);
});

test('refresh rotation cannot be consumed by another client; revocation and owner access changes stop tokens', async () => {
  const db = memoryDb(), flow = await authorization(db);
  const tokens = await exchangeMcpToken(db, flow.input, resource, async () => true);
  const refresh = { grant_type: 'refresh_token', client_id: flow.client.client_id, refresh_token: tokens.refresh_token, resource };
  await assert.rejects(exchangeMcpToken(db, { ...refresh, client_id: { $ne: null } }, resource, async () => true), /Invalid OAuth/);
  await assert.rejects(exchangeMcpToken(db, { ...refresh, client_id: '00000000-0000-0000-0000-000000000000' }, resource, async () => true), /client/);
  const rotated = await exchangeMcpToken(db, refresh, resource, async () => true);
  const grant = await authenticateMcpToken(db, request(rotated.access_token), resource, async () => true);
  await assert.rejects(authenticateMcpToken(db, request(rotated.access_token), resource, async () => false), /authorized/);
  await db.collection('dispatch_mcp_grants').updateOne({ _id: grant._id }, { $set: { revokedAt: new Date() } });
  await assert.rejects(authenticateMcpToken(db, request(rotated.access_token), resource, async () => true), /revoked/);
});

test('reuse of a rotated refresh token revokes its connection and all access tokens', async () => {
  const db = memoryDb(), flow = await authorization(db);
  const tokens = await exchangeMcpToken(db, flow.input, resource, async () => true);
  const refresh = { grant_type: 'refresh_token', client_id: flow.client.client_id, refresh_token: tokens.refresh_token, resource };
  const rotated = await exchangeMcpToken(db, refresh, resource, async () => true);
  await assert.rejects(exchangeMcpToken(db, refresh, resource, async () => true), /reuse detected/);
  await assert.rejects(authenticateMcpToken(db, request(rotated.access_token), resource, async () => true), /revoked/);
});

test('personal bearer tokens expire and are never stored in plaintext', async () => {
  const db = memoryDb();
  const grant = await createMcpGrant(db, { owner, name: 'Claude', scopes: ['dispatch:read'], resource });
  const tokens = await issueMcpTokens(db, grant, { personal: true });
  assert.equal(tokens.refresh_token, undefined);
  assert.equal((await authenticateMcpToken(db, request(tokens.access_token), resource, async () => true)).name, 'Claude');
  db.collections.get('dispatch_mcp_tokens').get(mcpHash(tokens.access_token)).expiresAt = new Date(0);
  await assert.rejects(authenticateMcpToken(db, request(tokens.access_token), resource, async () => true), /expired/);
});

test('redirect schemes and oversized public OAuth requests are rejected', async () => {
  const db = memoryDb();
  for (const uri of ['javascript:alert(1)', 'http://evil.example', 'https://user:pass@example.com/cb', 'https://example.com/#fragment']) await assert.rejects(registerMcpClient(db, { redirect_uris: [uri] }), /redirect/);
  await assert.rejects(readMcpBody(new Request(resource, { method: 'POST', body: 'x'.repeat(32769) })), /too large/);
});
