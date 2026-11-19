import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

export const MCP_SCOPES = ['dispatch:read', 'dispatch:edit', 'dispatch:post'];
export const mcpHash = value => createHash('sha256').update(String(value)).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
export const mcpError = (message, status = 400) => Object.assign(new Error(message), { status });
export async function ensureMcpIndexes(db) {
  await Promise.all([
    ...['dispatch_mcp_tokens', 'dispatch_mcp_codes', 'dispatch_mcp_authorizations', 'dispatch_mcp_limits'].map(name => db.collection(name).createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })),
    db.collection('dispatch_mcp_grants').createIndex({ createdAt: -1 }),
  ]);
}
export function mcpOrigin(request, env = process.env) {
  const value = env.DISPATCH_MCP_PUBLIC_URL || (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : '') || (env.NODE_ENV !== 'production' ? new URL(request.url).origin : '');
  if (!value) throw mcpError('Set DISPATCH_MCP_PUBLIC_URL to this application’s public HTTPS origin.', 503);
  const url = new URL(value);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash
    || url.protocol !== 'https:' && !(env.NODE_ENV !== 'production' && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw mcpError('Invalid MCP public origin.', 503);
  return url.origin;
}
export function mcpScopes(value = 'dispatch:read dispatch:edit') {
  const scopes = [...new Set(Array.isArray(value) ? value : String(value).split(/\s+/).filter(Boolean))];
  if (!scopes.includes('dispatch:read') || scopes.some(scope => !MCP_SCOPES.includes(scope))) throw mcpError('Invalid dispatch permission scope.');
  return scopes;
}
export function mcpMetadata(origin) {
  return {
    resource: { resource: `${origin}/api/dispatch/mcp`, authorization_servers: [origin], scopes_supported: MCP_SCOPES, bearer_methods_supported: ['header'], resource_name: 'Paras Dispatch' },
    authorization: { issuer: origin, authorization_endpoint: `${origin}/api/dispatch/mcp/oauth/authorize`, token_endpoint: `${origin}/api/dispatch/mcp/oauth/token`, registration_endpoint: `${origin}/api/dispatch/mcp/oauth/register`, revocation_endpoint: `${origin}/api/dispatch/mcp/oauth/revoke`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], scopes_supported: MCP_SCOPES, authorization_response_iss_parameter_supported: true },
  };
}
export function validMcpRedirect(value) {
  try { const u = new URL(value); return !u.username && !u.password && !u.hash && (u.protocol === 'https:' || u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)); } catch { return false; }
}
export async function readMcpBody(request) {
  const reader = request.body?.getReader();
  if (!reader) throw mcpError('Request body required.');
  const parts = []; let bytes = 0;
  try { while (true) { const { done, value } = await reader.read(); if (done) break; bytes += value.byteLength; if (bytes > 32768) { await reader.cancel(); throw mcpError('Request body too large.', 413); } parts.push(value); } }
  finally { reader.releaseLock(); }
  const raw = Buffer.concat(parts).toString('utf8');
  try {
    const value = request.headers.get('content-type')?.includes('application/x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(raw)) : JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Object required');
    return value;
  }
  catch { throw mcpError('Invalid request body.'); }
}
export async function registerMcpClient(db, input) {
  if (!Array.isArray(input.redirect_uris) || !input.redirect_uris.length || input.redirect_uris.length > 5
    || input.redirect_uris.some(uri => typeof uri !== 'string' || uri.length > 2000 || !validMcpRedirect(uri))
    || input.token_endpoint_auth_method && input.token_endpoint_auth_method !== 'none') throw mcpError('Valid redirect_uris and public-client authentication are required.');
  const bucket = `registration:${Math.floor(Date.now() / 3600000)}`;
  const rate = await db.collection('dispatch_mcp_limits').findOneAndUpdate({ _id: bucket }, { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(Date.now() + 7200000) } }, { upsert: true, returnDocument: 'after' });
  if (rate.count > 100) throw mcpError('Client registration limit reached. Try later.', 429);
  const client = { _id: randomUUID(), name: String(input.client_name || 'MCP client').slice(0, 120), redirectUris: [...new Set(input.redirect_uris)], createdAt: new Date() };
  await db.collection('dispatch_mcp_clients').insertOne(client);
  return { client_id: client._id, client_name: client.name, redirect_uris: client.redirectUris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] };
}
export async function createMcpAuthorization(db, params, origin) {
  const client = await db.collection('dispatch_mcp_clients').findOne({ _id: params.get('client_id') });
  const redirectUri = params.get('redirect_uri');
  if (!client || !client.redirectUris.includes(redirectUri)) throw mcpError('Unknown OAuth client or redirect URI.');
  if (params.get('response_type') !== 'code' || params.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(params.get('code_challenge') || '')) throw mcpError('Authorization code flow with PKCE S256 is required.');
  const resource = `${origin}/api/dispatch/mcp`;
  if (params.get('resource') && params.get('resource') !== resource) throw mcpError('Invalid resource audience.');
  const state = params.get('state') || '';
  if (state.length > 2000) throw mcpError('OAuth state too long.');
  const pending = { _id: randomUUID(), clientId: client._id, clientName: client.name, redirectUri, challenge: params.get('code_challenge'), scopes: mcpScopes(params.get('scope') || undefined), state, resource, issuer: origin, createdAt: new Date(), expiresAt: new Date(Date.now() + 600000), consumedAt: null };
  await db.collection('dispatch_mcp_authorizations').insertOne(pending);
  return pending;
}
export async function approveMcpAuthorization(db, id, owner, allow) {
  const pending = await db.collection('dispatch_mcp_authorizations').findOneAndUpdate({ _id: id, consumedAt: null, expiresAt: { $gt: new Date() } }, { $set: { consumedAt: new Date() } }, { returnDocument: 'before' });
  if (!pending) throw mcpError('Authorization expired or already used.');
  const redirect = new URL(pending.redirectUri);
  if (pending.state) redirect.searchParams.set('state', pending.state);
  redirect.searchParams.set('iss', pending.issuer);
  if (!allow) { redirect.searchParams.set('error', 'access_denied'); return redirect.href; }
  const grant = await createMcpGrant(db, { owner, name: pending.clientName, scopes: pending.scopes, clientId: pending.clientId, resource: pending.resource, days: 90 });
  const code = secret();
  await db.collection('dispatch_mcp_codes').insertOne({ _id: mcpHash(code), clientId: pending.clientId, redirectUri: pending.redirectUri, challenge: pending.challenge, grantId: grant._id, resource: pending.resource, expiresAt: new Date(Date.now() + 300000), consumedAt: null });
  redirect.searchParams.set('code', code);
  return redirect.href;
}
export async function createMcpGrant(db, { owner, name, scopes, resource, clientId = null, days = 90 }) {
  const grant = { _id: randomUUID(), owner: { userId: owner.userId ?? owner.id, phone: owner.phone }, name: String(name || 'Dispatch connector').slice(0, 120), scopes: mcpScopes(scopes), resource, clientId, createdAt: new Date(), expiresAt: new Date(Date.now() + days * 86400000), revokedAt: null };
  await db.collection('dispatch_mcp_grants').insertOne(grant);
  return grant;
}
export async function issueMcpTokens(db, grant, { personal = false } = {}) {
  const access = secret(), refresh = personal ? null : secret();
  const expiresAt = personal ? grant.expiresAt : new Date(Math.min(Date.now() + 3600000, +grant.expiresAt));
  await db.collection('dispatch_mcp_tokens').insertOne({ _id: mcpHash(access), grantId: grant._id, kind: 'access', expiresAt, createdAt: new Date() });
  if (refresh) await db.collection('dispatch_mcp_tokens').insertOne({ _id: mcpHash(refresh), grantId: grant._id, kind: 'refresh', expiresAt: new Date(Math.min(Date.now() + 30 * 86400000, +grant.expiresAt)), consumedAt: null, createdAt: new Date() });
  return { access_token: access, token_type: 'Bearer', expires_in: Math.max(0, Math.floor((+expiresAt - Date.now()) / 1000)), ...(refresh ? { refresh_token: refresh } : {}), scope: grant.scopes.join(' ') };
}
export async function exchangeMcpToken(db, input, resource, checkOwner) {
  if (typeof input.client_id !== 'string' || !/^[a-f\d-]{36}$/i.test(input.client_id)
    || input.resource !== undefined && typeof input.resource !== 'string'
    || input.grant_type === 'authorization_code' && typeof input.redirect_uri !== 'string') throw mcpError('Invalid OAuth client or resource.');
  let grantId;
  if (input.grant_type === 'authorization_code') {
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(input.code_verifier || '')) throw mcpError('Invalid PKCE verifier.');
    const challenge = createHash('sha256').update(input.code_verifier).digest('base64url');
    const code = await db.collection('dispatch_mcp_codes').findOne({ _id: mcpHash(input.code || ''), clientId: input.client_id, redirectUri: input.redirect_uri, resource, consumedAt: null, expiresAt: { $gt: new Date() } });
    if (!code || !timingSafeEqual(Buffer.from(challenge), Buffer.from(code.challenge))) throw mcpError('Invalid or expired authorization code.');
    const claimed = await db.collection('dispatch_mcp_codes').updateOne({ _id: code._id, consumedAt: null }, { $set: { consumedAt: new Date() } });
    if (claimed.modifiedCount !== 1) throw mcpError('Authorization code already used.');
    grantId = code.grantId;
  } else if (input.grant_type === 'refresh_token') {
    const token = await db.collection('dispatch_mcp_tokens').findOne({ _id: mcpHash(input.refresh_token || ''), kind: 'refresh', expiresAt: { $gt: new Date() } });
    if (!token) throw mcpError('Invalid or expired refresh token.');
    // Verify client ownership before consuming a refresh token.
    const grant = await db.collection('dispatch_mcp_grants').findOne({ _id: token.grantId, clientId: input.client_id, resource, revokedAt: null, expiresAt: { $gt: new Date() } });
    if (!grant) throw mcpError('Invalid client or revoked connection.');
    if (token.consumedAt) {
      await db.collection('dispatch_mcp_grants').updateOne({ _id: grant._id, revokedAt: null }, { $set: { revokedAt: new Date(), revocationReason: 'refresh_token_reuse' } });
      throw mcpError('Refresh token reuse detected. Reconnect this client.');
    }
    const claimed = await db.collection('dispatch_mcp_tokens').updateOne({ _id: token._id, consumedAt: null }, { $set: { consumedAt: new Date() } });
    if (claimed.modifiedCount !== 1) throw mcpError('Refresh token already used.');
    grantId = token.grantId;
  } else throw mcpError('Unsupported grant_type.');
  const grant = await db.collection('dispatch_mcp_grants').findOne({ _id: grantId, clientId: input.client_id, resource, revokedAt: null, expiresAt: { $gt: new Date() } });
  if (!grant || input.resource && input.resource !== resource || !await checkOwner(grant.owner)) throw mcpError('Connection is revoked, expired or no longer authorized.', 403);
  return issueMcpTokens(db, grant);
}
export async function authenticateMcpToken(db, request, resource, checkOwner) {
  const bearer = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1];
  if (!bearer) throw mcpError('MCP bearer authorization required.', 401);
  const token = await db.collection('dispatch_mcp_tokens').findOne({ _id: mcpHash(bearer), kind: 'access', expiresAt: { $gt: new Date() } });
  const grant = token && await db.collection('dispatch_mcp_grants').findOne({ _id: token.grantId, resource, revokedAt: null, expiresAt: { $gt: new Date() } });
  if (!grant || !await checkOwner(grant.owner)) throw mcpError('MCP connection is expired, revoked or no longer authorized.', 401);
  return grant;
}
