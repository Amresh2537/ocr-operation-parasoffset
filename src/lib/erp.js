import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { requireEnv } from "./config";

const SESSION_COOKIE = "paras_erp_session";
const OTP_COOKIE = "paras_erp_otp";
const APP_NAME = "Production Data Entry App";
const SESSION_MAX_AGE = 30 * 24 * 60 * 60;

const cookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/",
};

function baseUrl() {
  return (process.env.ERP_BASE_URL || "https://parasfms.replit.app").replace(/\/$/, "");
}

function secret() {
  return process.env.ERP_SESSION_SECRET?.trim() || requireEnv("ERP_AUTH_SERVICE_KEY");
}

function encryptionKey() {
  return createHash("sha256").update(`paras-erp-session:${secret()}`).digest();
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

function canonicalPhone(value) {
  let digits = String(value ?? "").trim().replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (/^[6-9][0-9]{9}$/.test(digits)) digits = `91${digits}`;
  return /^[1-9][0-9]{9,14}$/.test(digits) ? digits : "";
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
      redirect: "manual",
      cache: "no-store",
    });
  } catch {
    throw new Error("ERP auth service could not be reached.");
  }
  const result = await parseResponse(response);
  if (result.code < 200 || result.code >= 300 || !result.body) {
    throw new Error(`OTP request failed (HTTP ${result.code}). Check the service key, phone, OTP, or retry limit.`);
  }
  return result.body;
}

export async function sendErpOtp(phone) {
  const normalized = canonicalPhone(phone);
  if (!normalized) throw new Error("Enter a valid WhatsApp number with country code.");
  const cookieStore = await cookies();
  const previous = unseal(cookieStore.get(OTP_COOKIE)?.value || "");
  if (previous?.sentAt && Date.now() - previous.sentAt < 60_000) {
    throw new Error("Wait 60 seconds before requesting another OTP.");
  }
  const result = await authRequest("send-otp", { phone: normalized, appName: APP_NAME });
  if (result.success !== true) throw new Error("ERP auth service did not confirm OTP delivery.");
  cookieStore.set(OTP_COOKIE, seal({ phone: normalized, sentAt: Date.now() }), { ...cookieOptions, maxAge: 10 * 60 });
}

export async function verifyErpOtp(otp) {
  const value = String(otp ?? "").trim();
  if (!/^[0-9]{4,8}$/.test(value)) throw new Error("Enter the numeric OTP.");
  const cookieStore = await cookies();
  const pending = unseal(cookieStore.get(OTP_COOKIE)?.value || "");
  if (!pending?.phone) throw new Error("Send an OTP first.");
  const result = await authRequest("verify-otp", { phone: pending.phone, otp: value });
  if (typeof result.token !== "string" || !result.token || result.token.length > 7000) {
    throw new Error("ERP auth service did not return a valid login token.");
  }
  const returnedPhone = canonicalPhone(result.user?.phone);
  const samePhone = returnedPhone.length === pending.phone.length
    && timingSafeEqual(Buffer.from(returnedPhone), Buffer.from(pending.phone));
  if (!result.user?.userId || !samePhone) throw new Error("ERP login identity did not match the requested phone.");
  cookieStore.set(SESSION_COOKIE, seal({ token: result.token, user: { userId: result.user.userId, phone: returnedPhone }, verifiedAt: new Date().toISOString(), expiresAt: Date.now() + SESSION_MAX_AGE * 1000 }), { ...cookieOptions, maxAge: SESSION_MAX_AGE });
  cookieStore.delete(OTP_COOKIE);
}

export async function erpSession() {
  const cookieStore = await cookies();
  const session = unseal(cookieStore.get(SESSION_COOKIE)?.value || "");
  return session?.token && (!session.expiresAt || session.expiresAt > Date.now()) ? session : null;
}

export async function hasErpSession() {
  return Boolean(await erpSession());
}

function configuredAdminValues(name) {
  return new Set(String(process.env[name] || "").split(",").map((value) => value.trim()).filter(Boolean));
}

export function isErpAdminSession(session) {
  if (!session?.user) return false;
  const adminPhones = configuredAdminValues("ERP_ADMIN_PHONES");
  const adminUserIds = configuredAdminValues("ERP_ADMIN_USER_IDS");
  return adminPhones.has(canonicalPhone(session.user.phone)) || adminUserIds.has(String(session.user.userId));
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

export async function erpRequest(method, path, payload) {
  if (!(await hasErpSession())) throw new Error("Paras Offset WhatsApp OTP login required.");
  const schedule = path.startsWith("/api/schedule/");
  const key = requireEnv(schedule ? "ERP_SCHEDULE_API_KEY" : "ERP_AUTH_SERVICE_KEY");
  const headers = { Accept: "application/json" };
  if (schedule) headers.Authorization = `Bearer ${key}`;
  else headers["x-service-key"] = key;
  const options = { method, headers, redirect: "manual", cache: "no-store" };
  if (payload !== undefined) {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(payload);
  }
  let response;
  try { response = await fetch(`${baseUrl()}${path}`, options); }
  catch { throw new Error("Paras Offset ERP could not be reached."); }
  return parseResponse(response);
}

export function erpError(result, context = "ERP request") {
  const upstream = result.body?.message || result.body?.error || result.excerpt;
  return new Error(`${context} failed (HTTP ${result.code})${upstream ? `: ${redact(upstream)}` : "."}`);
}

export function erpBaseUrl() {
  return baseUrl();
}
