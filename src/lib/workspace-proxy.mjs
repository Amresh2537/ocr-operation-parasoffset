import { NextResponse } from 'next/server.js';
import { verifySessionJwt } from './jwt-session.mjs';
import { sessionSecret } from './session-secret.mjs';
import { automationAuthorized } from './pdf-automation-auth.mjs';
import { workspaceRequestAllowed } from './workspace-access-rules.mjs';

const publicPaths = new Set(['/api/erp/auth/send-otp', '/api/erp/auth/verify-otp', '/api/erp/auth/session', '/api/erp/auth/logout']);
const bridgePaths = new Set(['/api/dispatch/bridge/ingest', '/api/dispatch/bridge/maintenance', '/api/dispatch/bridge/heartbeat', '/api/dispatch/bridge/command', '/api/dispatch/bridge/storage']);
const deny = (error, status) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

export function createWorkspaceProxy(getAccess) {
  return async function authorize(request) {
    const pathname = request.nextUrl.pathname;
    // ERP pulls have a separate read-only key. Never allow that key to bypass
    // the OTP/access checks on other ERP or dispatch endpoints.
    if (pathname === '/api/erp/dispatch/missing-references') {
      const key = process.env.DISPATCH_REPORT_API_KEY;
      if (!key || key.length < 32) return deny('Report API is not configured.', 503);
      return request.method === 'GET' && automationAuthorized(request, key)
        ? NextResponse.next() : deny('Valid bearer API key required.', 401);
    }
    // These endpoints authenticate with scoped MCP bearer tokens or PKCE OAuth,
    // rather than the browser OTP cookie. Management remains behind OTP/admin.
    if (pathname === '/api/dispatch/mcp' || /^\/api\/dispatch\/mcp\/oauth\/(authorize|register|token|revoke)$/.test(pathname)) return NextResponse.next();
    if (['/api/automation/pdf', '/api/automation/plates', '/api/automation/dispatch'].includes(pathname)) {
      return request.method === 'GET' && automationAuthorized(request) ? NextResponse.next() : deny('Unauthorized trigger.', 401);
    }
    // Local agents have independent constant-time token guards in their routes.
    if (bridgePaths.has(pathname)) return NextResponse.next();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      const origin = request.headers.get('origin');
      let crossSite = request.headers.get('sec-fetch-site') === 'cross-site';
      if (origin) { try { crossSite ||= new URL(origin).origin !== request.nextUrl.origin; } catch { crossSite = true; } }
      if (crossSite) return deny('Cross-site request blocked.', 403);
    }
    if (publicPaths.has(pathname)) return NextResponse.next();
    let session;
    try { session = verifySessionJwt(request.cookies.get('paras_erp_session')?.value || '', sessionSecret()); } catch { /* fail closed */ }
    if (!session) return deny('Paras ERP OTP login required.', 401);
    try {
      const access = await getAccess(session);
      return workspaceRequestAllowed(pathname, request.method, access) ? NextResponse.next() : deny('You do not have access to this workspace. Contact an administrator.', 403);
    } catch { return deny('User access could not be verified. Please try again.', 503); }
  };
}
