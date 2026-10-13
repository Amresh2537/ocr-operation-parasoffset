import { NextResponse } from "next/server.js";
import { verifySessionJwt } from "./lib/jwt-session.mjs";
import { sessionSecret } from "./lib/session-secret.mjs";
import { automationAuthorized } from "./lib/pdf-automation-auth.mjs";

const SESSION_COOKIE = "paras_erp_session";
const PUBLIC_API_PATHS = new Set([
  "/api/erp/auth/send-otp",
  "/api/erp/auth/verify-otp",
  "/api/erp/auth/session",
  "/api/erp/auth/logout",
]);

function isUnsafeMethod(method) {
  return !["GET", "HEAD", "OPTIONS"].includes(method);
}

function isCrossSiteMutation(request) {
  if (!isUnsafeMethod(request.method)) return false;
  if (request.headers.get("sec-fetch-site") === "cross-site") return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).origin !== request.nextUrl.origin; }
  catch { return true; }
}

export function proxy(request) {
  const pathname = request.nextUrl.pathname;

  if (pathname === '/api/automation/pdf') {
    return request.method === 'GET' && automationAuthorized(request)
      ? NextResponse.next()
      : Response.json({ error: 'Unauthorized trigger.' }, { status: 401 });
  }

  // The local Tally agent has its own constant-time bearer-token guard.
  if (["/api/dispatch/bridge/ingest", "/api/dispatch/bridge/maintenance", "/api/dispatch/bridge/heartbeat", "/api/dispatch/bridge/command"].includes(pathname)) return NextResponse.next();

  if (isCrossSiteMutation(request)) {
    return Response.json({ error: "Cross-site request blocked." }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  if (PUBLIC_API_PATHS.has(pathname)) return NextResponse.next();

  try {
    const token = request.cookies.get(SESSION_COOKIE)?.value || "";
    if (verifySessionJwt(token, sessionSecret())) return NextResponse.next();
  } catch {
    // Missing/invalid server configuration must never fail open.
  }

  return Response.json({ error: "Paras ERP OTP login required." }, { status: 401, headers: { "Cache-Control": "no-store" } });
}

export const config = { matcher: "/api/:path*" };
