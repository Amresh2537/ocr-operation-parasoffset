import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server.js";
import { canonicalIndianPhone, indianNationalPhoneInput } from "../src/lib/phone.mjs";
import { createSessionJwt } from "../src/lib/jwt-session.mjs";
import { sessionSecret } from "../src/lib/session-secret.mjs";
import { createWorkspaceProxy } from "../src/lib/workspace-proxy.mjs";
const proxy = createWorkspaceProxy(async () => ({ admin: false, modes: ["pdf"] }));

const secret = "test-only-proxy-secret-with-more-than-32-characters";

function apiRequest(path, { method = "GET", token = "", headers = {} } = {}) {
  const requestHeaders = new Headers(headers);
  if (token) requestHeaders.set("cookie", `paras_erp_session=${token}`);
  return new NextRequest(`https://desk.paras.test${path}`, { method, headers: requestHeaders });
}

test("normalizes Indian mobile numbers with or without country code", async () => {
  const expected = "919876543210";
  assert.equal(canonicalIndianPhone("9876543210"), expected);
  assert.equal(canonicalIndianPhone("919876543210"), expected);
  assert.equal(canonicalIndianPhone("+91 98765 43210"), expected);
  assert.equal(canonicalIndianPhone("0091-98765-43210"), expected);
  assert.equal(indianNationalPhoneInput("9876543210"), "9876543210");
  assert.equal(indianNationalPhoneInput("919876543210"), "9876543210");
  assert.equal(indianNationalPhoneInput("+91 98765 43210"), "9876543210");
});

test("rejects invalid and non-Indian phone formats", async () => {
  assert.equal(canonicalIndianPhone("1234567890"), "");
  assert.equal(canonicalIndianPhone("19876543210"), "");
  assert.equal(canonicalIndianPhone("91987654321"), "");
  assert.equal(canonicalIndianPhone(""), "");
});

test("fails closed in production when the independent session secret is missing", async () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousSecret = process.env.ERP_SESSION_SECRET;
  const previousServiceKey = process.env.ERP_AUTH_SERVICE_KEY;
  process.env.NODE_ENV = "production";
  delete process.env.ERP_SESSION_SECRET;
  process.env.ERP_AUTH_SERVICE_KEY = "service-key-is-not-a-production-session-secret";
  try { assert.throws(() => sessionSecret(), /required in production/); }
  finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previousNodeEnv;
    if (previousSecret === undefined) delete process.env.ERP_SESSION_SECRET; else process.env.ERP_SESSION_SECRET = previousSecret;
    if (previousServiceKey === undefined) delete process.env.ERP_AUTH_SERVICE_KEY; else process.env.ERP_AUTH_SERVICE_KEY = previousServiceKey;
  }
});

test("blocks protected APIs when the OTP session cookie is absent or forged", async () => {
  process.env.ERP_SESSION_SECRET = secret;
  const missing = (await proxy(apiRequest("/api/imports")));
  assert.equal(missing.status, 401);
  assert.equal((await missing.json()).error, "Paras ERP OTP login required.");

  const forged = (await proxy(apiRequest("/api/imports", { token: "not.a.valid-jwt" })));
  assert.equal(forged.status, 401);
});

test("allows protected APIs only with a valid signed OTP session", async () => {
  process.env.ERP_SESSION_SECRET = secret;
  const token = createSessionJwt({ userId: 42, phone: "919876543210" }, secret);
  const response = (await proxy(apiRequest("/api/imports", { token })));
  assert.equal(response.headers.get("x-middleware-next"), "1");
});

test("keeps only OTP bootstrap and token-authenticated bridge endpoints public", async () => {
  process.env.ERP_SESSION_SECRET = secret;
  assert.equal((await proxy(apiRequest("/api/erp/auth/send-otp", { method: "POST" }))).headers.get("x-middleware-next"), "1");
  assert.equal((await proxy(apiRequest("/api/erp/auth/verify-otp", { method: "POST" }))).headers.get("x-middleware-next"), "1");
  assert.equal((await proxy(apiRequest("/api/dispatch/bridge/ingest", { method: "POST" }))).headers.get("x-middleware-next"), "1");
  assert.equal((await proxy(apiRequest("/api/dispatch/bridge/maintenance", { method: "POST" }))).headers.get("x-middleware-next"), "1");
  assert.equal((await proxy(apiRequest("/api/dispatch/bridge/heartbeat", { method: "POST" }))).headers.get("x-middleware-next"), "1");
  assert.equal((await proxy(apiRequest("/api/entries/507f1f77bcf86cd799439011/reject", { method: "POST" }))).status, 401);
});

test("blocks cross-site mutation attempts before OTP verification", async () => {
  process.env.ERP_SESSION_SECRET = secret;
  const response = (await proxy(apiRequest("/api/erp/auth/verify-otp", {
    method: "POST",
    headers: { origin: "https://attacker.example", "sec-fetch-site": "cross-site" },
  })));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "Cross-site request blocked.");
});

test('dispatch scheduler authenticates at the proxy without a browser session and rejects forged cron credentials', async t => {
  const before = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'dispatch-cron-test-secret-with-more-than-32-characters';
  t.after(() => { if (before === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = before; });
  const path = '/api/automation/dispatch';
  assert.equal((await proxy(apiRequest(path))).status, 401);
  assert.equal((await proxy(apiRequest(path, { headers: { Authorization: 'Bearer forged' } }))).status, 401);
  const valid = { Authorization: `Bearer ${process.env.CRON_SECRET}` };
  assert.equal((await proxy(apiRequest(path, { headers: valid }))).headers.get('x-middleware-next'), '1');
  assert.equal((await proxy(apiRequest(path, { method: 'POST', headers: valid }))).status, 401);
});
