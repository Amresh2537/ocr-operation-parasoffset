import { database } from '@/lib/mongodb';
import { authenticateMcpToken, mcpOrigin } from '@/lib/dispatch-mcp-auth.mjs';
import { dispatchMcpOwnerAllowed } from '@/lib/dispatch-mcp-admin';
import { handleDispatchMcp } from '@/lib/dispatch-mcp-server';
import { scheduleReceivedProcessing } from '@/lib/dispatch-hosted-worker';
import { startReceivedPush, stepReceivedPush } from '@/lib/dispatch-received-push';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

async function handle(request) {
  let origin;
  try {
    origin = mcpOrigin(request);
    const suppliedOrigin = request.headers.get('origin');
    const allowed = [origin, 'https://chatgpt.com', 'https://claude.ai'];
    if (suppliedOrigin && !allowed.includes(suppliedOrigin)) return Response.json({ error: 'Untrusted MCP request origin.' }, { status: 403 });
    if (!/^Bearer [A-Za-z0-9_-]{43}$/i.test(request.headers.get('authorization') || '')) return Response.json({ error: 'MCP connection authorization required.' }, { status: 401, headers: { 'Cache-Control': 'no-store', 'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` } });
    const db = await database({ ensureIndexes: false, interactive: true });
    const grant = await authenticateMcpToken(db, request, `${origin}/api/dispatch/mcp`, owner => dispatchMcpOwnerAllowed(owner, db));
    const rate = await db.collection('dispatch_mcp_limits').findOneAndUpdate({ _id: `rpc:${grant._id}:${Math.floor(Date.now() / 60000)}` }, { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(Date.now() + 120000) } }, { upsert: true, returnDocument: 'after' });
    if (rate.count > 120) return Response.json({ error: 'Connector request limit reached.' }, { status: 429, headers: { 'Retry-After': '60' } });
    const response = await handleDispatchMcp(request, { db, grant, scheduleProcessing: scheduleReceivedProcessing,
      pendingServices: { startReceivedPush, stepReceivedPush } });
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch (error) {
    const status = error.status === 401 ? 401 : error.status === 400 ? 400 : 503;
    return Response.json({ error: status === 401 ? 'MCP connection authorization required.' : 'MCP service unavailable. Check connector settings.' }, { status, headers: { 'Cache-Control': 'no-store', ...(status === 401 && origin ? { 'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"` } : {}) } });
  }
}
export const GET = handle;
export const POST = handle;
export const DELETE = handle;
