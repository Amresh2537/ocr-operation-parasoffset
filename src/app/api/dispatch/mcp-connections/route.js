import { database } from '@/lib/mongodb';
import { requireDispatchMcpAdmin } from '@/lib/dispatch-mcp-admin';
import { approveMcpAuthorization, createMcpGrant, ensureMcpIndexes, issueMcpTokens, mcpOrigin, mcpScopes, readMcpBody } from '@/lib/dispatch-mcp-auth.mjs';
import { errorResponse } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(request) {
  try {
    const db = await database({ ensureIndexes: false, interactive: true });
    await requireDispatchMcpAdmin(db);
    await ensureMcpIndexes(db);
    let origin = null, configurationError = null;
    try { origin = mcpOrigin(request); } catch (error) { configurationError = error.message; }
    const grants = await db.collection('dispatch_mcp_grants').find({}, { projection: { name: 1, scopes: 1, createdAt: 1, expiresAt: 1, revokedAt: 1 } }).sort({ createdAt: -1 }).limit(100).toArray();
    const id = new URL(request.url).searchParams.get('authorization');
    const pending = id && await db.collection('dispatch_mcp_authorizations').findOne({ _id: id, consumedAt: null, expiresAt: { $gt: new Date() } }, { projection: { clientName: 1, redirectUri: 1, scopes: 1, expiresAt: 1 } });
    return Response.json({ endpoint: origin ? `${origin}/api/dispatch/mcp` : null, remoteReady: Boolean(origin?.startsWith('https://')), configurationError, connections: grants.map(({ _id, ...row }) => ({ id: _id, ...row })), pending: pending ? { id: pending._id, name: pending.clientName, callbackOrigin: new URL(pending.redirectUri).origin, scopes: pending.scopes } : null, authorizationExpired: Boolean(id && !pending) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
export async function POST(request) {
  try {
    const db = await database({ ensureIndexes: false, interactive: true });
    const owner = await requireDispatchMcpAdmin(db);
    const input = await readMcpBody(request);
    const origin = mcpOrigin(request);
    if (input.action === 'authorize' && typeof input.id === 'string' && typeof input.allow === 'boolean') return Response.json({ redirect: await approveMcpAuthorization(db, input.id, owner, input.allow) }, { headers: { 'Cache-Control': 'no-store' } });
    if (input.action === 'create-token') {
      const grant = await createMcpGrant(db, { owner, name: input.name, scopes: mcpScopes(input.scopes), resource: `${origin}/api/dispatch/mcp` });
      const tokens = await issueMcpTokens(db, grant, { personal: true });
      return Response.json({ id: grant._id, token: tokens.access_token, expiresAt: grant.expiresAt }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (input.action === 'revoke' && typeof input.id === 'string') {
      await db.collection('dispatch_mcp_grants').updateOne({ _id: input.id, revokedAt: null }, { $set: { revokedAt: new Date(), revokedBy: owner.userId } });
      return Response.json({ revoked: true });
    }
    return Response.json({ error: 'Invalid connector action.' }, { status: 400 });
  } catch (error) { return errorResponse(error, 400); }
}
