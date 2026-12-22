import "server-only";
import { erpUserName } from "./saved-user-display.mjs";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { requireEnv } from "./config";
import { createSessionJwt, JWT_MAX_AGE_SECONDS, verifySessionJwt } from "./jwt-session.mjs";
import { canonicalIndianPhone } from "./phone.mjs";
import { sessionSecret } from "./session-secret.mjs";
import { database } from "./mongodb";
import { erpAuthFailureMessage } from "./auth-errors.mjs";
import { claimOtpSend } from "./otp-send-limit.mjs";
import { workspaceAccess } from './workspace-access.mjs';

const SESSION_COOKIE = "paras_erp_session";
const OTP_COOKIE = "paras_erp_otp";
const APP_NAME = "Production Data Entry App";
const SESSION_MAX_AGE = JWT_MAX_AGE_SECONDS;
const OTP_MAX_AGE_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

const cookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/",
  priority: "high",
};

function baseUrl() {
  return (process.env.ERP_BASE_URL || "https://parasfms.replit.app").replace(/\/$/, "");
}

function encryptionKey() {
  return createHash("sha256").update(`paras-erp-otp:${sessionSecret()}`).digest();
}

function seal(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
}

function unseal(value) {
  try {
    const data = Buffer.from(value, "base64url");
    if (data.length < 29) return null;
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8"));
  } catch {
    return null;
  }
}

function redact(value) {
  let text = String(value ?? "");
  [process.env.ERP_AUTH_SERVICE_KEY, process.env.ERP_SCHEDULE_API_KEY]
    .filter(Boolean)
    .forEach((item) => { text = text.split(item).join("[REDACTED]"); });
  return text.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]").slice(0, 1000);
}

async function parseResponse(response) {
  const raw = await response.text();
  let body = null;
  try { body = JSON.parse(raw); } catch { /* upstream may return an empty/non-JSON error */ }
  return { code: response.status, body, excerpt: redact(raw), truncated: raw.length > 1000 };
}

async function authRequest(path, payload) {
  const key = requireEnv("ERP_AUTH_SERVICE_KEY");
  let response;
  try {
    response = await fetch(`${baseUrl()}/api/external-auth/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-service-key": key },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20_000),
      redirect: "manual",
      cache: "no-store",
    });
  } catch {
    throw new Error("ERP auth service could not be reached.");
  }
  const result = await parseResponse(response);
  if (result.code < 200 || result.code >= 300 || !result.body) {
    const error = new Error(erpAuthFailureMessage(path, result.code, result.body));
    error.status = result.code === 429 ? 429 : result.code === 403 ? 403 : 400;
    throw error;
  }
  return result.body;
}

export async function sendErpOtp(phone) {
  const normalized = canonicalIndianPhone(phone);
  if (!normalized) throw new Error("Enter a valid Indian WhatsApp number, with or without +91.");
  const cookieStore = await cookies();
  const previous = unseal(cookieStore.get(OTP_COOKIE)?.value || "");
  if (previous?.sentAt && Date.now() - previous.sentAt < 60_000) {
    throw new Error("Wait 60 seconds before requesting another OTP.");
  }
  const db = await database();
  const sentAt = new Date();
  const recent = await db.collection("auth_challenges").findOne({ phone: normalized, sentAt: { $gt: new Date(sentAt.getTime() - 60_000) } });
  if (recent) throw new Error("Wait 60 seconds before requesting another OTP.");
  await claimOtpSend(db, normalized, sentAt);
  const result = await authRequest("send-otp", { phone: normalized, appName: APP_NAME });
  if (result.success !== true) throw new Error("ERP auth service did not confirm OTP delivery.");
  const challengeId = randomUUID();
  await db.collection("auth_challenges").insertOne({
    _id: challengeId,
    phone: normalized,
    sentAt,
    expiresAt: new Date(sentAt.getTime() + OTP_MAX_AGE_MS),
    attempts: 0,
    consumedAt: null,
  });
  cookieStore.set(OTP_COOKIE, seal({ challengeId, phone: normalized, sentAt: sentAt.getTime() }), { ...cookieOptions, maxAge: OTP_MAX_AGE_MS / 1000 });
}

export async function verifyErpOtp(otp) {
  const value = String(otp ?? "").trim();
  if (!/^[0-9]{4,8}$/.test(value)) throw new Error("Enter the numeric OTP.");
  const cookieStore = await cookies();
  const pending = unseal(cookieStore.get(OTP_COOKIE)?.value || "");
  if (!pending?.phone || !/^[0-9a-f-]{36}$/i.test(String(pending.challengeId || ""))) throw new Error("Send an OTP first.");
  const age = Date.now() - Number(pending.sentAt);
  if (!Number.isFinite(age) || age < -30_000 || age > OTP_MAX_AGE_MS) {
    cookieStore.delete(OTP_COOKIE);
    throw new Error("The OTP request expired. Send a new OTP.");
  }
  // Atomically consume an attempt on the server before contacting the ERP.
  // The count cannot be reset by restoring an older browser cookie.
  const db = await database();
  const claimed = await db.collection("auth_challenges").findOneAndUpdate(
    { _id: pending.challengeId, phone: pending.phone, consumedAt: null, expiresAt: { $gt: new Date() }, attempts: { $lt: OTP_MAX_ATTEMPTS } },
    { $inc: { attempts: 1 }, $set: { lastAttemptAt: new Date() } },
    { returnDocument: "after" },
  );
  if (!claimed) {
    cookieStore.delete(OTP_COOKIE);
    throw new Error("The OTP expired or reached its attempt limit. Send a new OTP.");
  }
  const result = await authRequest("verify-otp", { phone: pending.phone, otp: value });
  if (typeof result.token !== "string" || !result.token || result.token.length > 7000) {
    throw new Error("ERP auth service did not return a valid login token.");
  }
  const returnedPhone = canonicalIndianPhone(result.user?.phone);
  const samePhone = returnedPhone.length === pending.phone.length
    && timingSafeEqual(Buffer.from(returnedPhone), Buffer.from(pending.phone));
  if (!result.user?.userId || !samePhone) throw new Error("ERP login identity did not match the requested phone.");
  const displayName = erpUserName(result.user);
  if (displayName) await db.collection("erp_user_display_names").updateOne({ _id: String(result.user.userId) }, { $set: { displayName, updatedAt: new Date() } }, { upsert: true });
  const sessionJwt = createSessionJwt({ userId: result.user.userId, phone: returnedPhone, displayName }, sessionSecret(), { maxAgeSeconds: SESSION_MAX_AGE });
  const consumed = await db.collection("auth_challenges").updateOne(
    { _id: pending.challengeId, consumedAt: null },
    { $set: { consumedAt: new Date(), verifiedUserId: String(result.user.userId) } },
  );
  if (!consumed.modifiedCount) throw new Error("This OTP challenge was already used. Send a new OTP.");
  cookieStore.set(SESSION_COOKIE, sessionJwt, { ...cookieOptions, maxAge: SESSION_MAX_AGE });
  cookieStore.delete(OTP_COOKIE);
}

export async function erpSession() {
  const cookieStore = await cookies();
  return verifySessionJwt(cookieStore.get(SESSION_COOKIE)?.value || "", sessionSecret());
}

export async function hasErpSession() {
  return Boolean(await erpSession());
}

export async function requireErpSession() {
  const session = await erpSession();
  if (session) return session;
  const error = new Error("Paras ERP OTP login required.");
  error.status = 401;
  throw error;
}

function configuredAdminValues(name) {
  return new Set(String(process.env[name] || "").split(",").map((value) => value.trim()).filter(Boolean));
}

export async function isErpAdminSession(session, options) {
  return (await workspaceAccess(session, options)).admin;
}

export async function isErpAdmin() {
  return isErpAdminSession(await erpSession());
}

export function isErpAdminConfigured() {
  return configuredAdminValues("ERP_ADMIN_PHONES").size > 0 || configuredAdminValues("ERP_ADMIN_USER_IDS").size > 0;
}

export async function clearErpSession() {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE);
  cookieStore.delete(OTP_COOKIE);
}

export async function erpRequest(method, path, payload, { readTimeoutMs = 30_000, readAttempts = 2 } = {}) {
  if (!(await hasErpSession())) throw new Error("Paras Offset WhatsApp OTP login required.");
  const schedule = path.startsWith("/api/schedule/");
  const key = requireEnv(schedule ? "ERP_SCHEDULE_API_KEY" : "ERP_AUTH_SERVICE_KEY");
  const headers = { Accept: "application/json" };
  if (schedule) headers.Authorization = `Bearer ${key}`;
  else headers["x-service-key"] = key;
  const read = method === "GET";
  const options = { method, headers, redirect: "manual", cache: "no-store" };
  if (payload !== undefined) {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(payload);
  }
  // Allow slow ERP reads to recover once. Never replay a write: ERP may have
  // committed it even when the response was lost. Each attempt has a fresh
  // deadline covering both response headers and the complete response body.
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`${baseUrl()}${path}`, {
        ...options, signal: AbortSignal.timeout(read ? readTimeoutMs : 20_000),
      });
      return await parseResponse(response);
    } catch (error) {
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      // Fetch reports connection failures as TypeError. Other exceptions (for
      // example parser/programming errors) must not trigger another request.
      const transportFailure = timedOut || error instanceof TypeError;
      if (!transportFailure) throw error;
      console.warn(JSON.stringify({ event: "erp_transport_failed", method, path: path.split("?")[0], attempt, timedOut }));
      if (read && attempt < Math.min(2, Math.max(1, readAttempts))) continue;
      throw Object.assign(new Error(timedOut
        ? (read ? (attempt === 1 ? "ERP read timed out. Retry the lookup." : "ERP read timed out after two attempts. Check the latest row status before retrying.") : "ERP request timed out; a write may have completed. Verify before retrying.")
        : "Paras Offset ERP could not be reached. Check the latest row status before retrying."), {
        reasonCode: "erp_transport_failed", retryable: read,
        ...(read ? { status: timedOut ? 504 : 503 } : {}),
      });
    }
  }
}

export function erpError(result, context = "ERP request") {
  const upstream = result.body?.message || result.body?.error || result.excerpt;
  return Object.assign(new Error(`${context} failed (HTTP ${result.code})${upstream ? `: ${redact(upstream)}` : "."}`), { httpCode: result.code, reasonCode: 'erp_request_failed', retryable: [408, 429, 502, 503, 504].includes(result.code) });
}

export function erpBaseUrl() {
  return baseUrl();
}
