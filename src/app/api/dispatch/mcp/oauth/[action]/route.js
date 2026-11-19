import { database } from '@/lib/mongodb';
import { createMcpAuthorization, exchangeMcpToken, mcpHash, mcpOrigin, readMcpBody, registerMcpClient } from '@/lib/dispatch-mcp-auth.mjs';
import { dispatchMcpOwnerAllowed } from '@/lib/dispatch-mcp-admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };
function failure(error) { return Response.json({ error: error.status && error.status < 500 ? 'invalid_request' : 'temporarily_unavailable', error_description: error.status && error.status < 500 ? error.message : 'Connector authorization service unavailable.' }, { status: error.status || 503, headers }); }

export async function GET(request, { params }) {
  try {
    if ((await params).action !== 'authorize') return Response.json({ error: 'Not found.' }, { status: 404 });
    const origin = mcpOrigin(request);
    const db = await database({ ensureIndexes: false, interactive: true });
    const pending = await createMcpAuthorization(db, new URL(request.url).searchParams, origin);
    return Response.redirect(`${origin}/dispatch/mcp-connectors?authorization=${pending._id}`, 303);
  } catch (error) { return failure(error); }
}
export async function POST(request, { params }) {
  try {
    const { action } = await params;
    const origin = mcpOrigin(request), resource = `${origin}/api/dispatch/mcp`;
    const input = await readMcpBody(request);
    const db = await database({ ensureIndexes: false, interactive: true });
    if (action === 'register') return Response.json(await registerMcpClient(db, input), { status: 201, headers });
    if (action === 'token') return Response.json(await exchangeMcpToken(db, input, resource, owner => dispatchMcpOwnerAllowed(owner, db)), { headers });
    if (action === 'revoke') {
      if (typeof input.client_id !== 'string' || !/^[a-f\d-]{36}$/i.test(input.client_id) || typeof input.token !== 'string') return Response.json({ error: 'invalid_request' }, { status: 400, headers });
      const token = await db.collection('dispatch_mcp_tokens').findOne({ _id: mcpHash(input.token || '') });
      if (token) await db.collection('dispatch_mcp_grants').updateOne({ _id: token.grantId, clientId: input.client_id, resource, revokedAt: null }, { $set: { revokedAt: new Date() } });
      return new Response(null, { status: 200, headers });
    }
    return Response.json({ error: 'Not found.' }, { status: 404, headers });
  } catch (error) { return failure(error); }
}
