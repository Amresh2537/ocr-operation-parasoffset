import { safeUserName } from "./saved-user-display.mjs";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export const JWT_ISSUER = "paras-production-desk";
export const JWT_AUDIENCE = "paras-workspace";
export const JWT_ALGORITHM = "HS256";
export const JWT_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

const CLOCK_SKEW_SECONDS = 30;

function encodeJson(value) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function decodeJson(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Session token is malformed.");
  return JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
}

function signatureFor(unsignedToken, secret) {
  return createHmac("sha256", secret).update(unsignedToken).digest();
}

function assertSecret(secret) {
  if (typeof secret !== "string" || secret.length < 32) {
    throw new Error("ERP_SESSION_SECRET must contain at least 32 characters.");
  }
}

export function createSessionJwt({ userId, phone, displayName }, secret, options = {}) {
  assertSecret(secret);
  const now = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const maxAge = options.maxAgeSeconds ?? JWT_MAX_AGE_SECONDS;
  if (!Number.isSafeInteger(maxAge) || maxAge < 60 || maxAge > JWT_MAX_AGE_SECONDS) {
    throw new Error("Session lifetime is invalid.");
  }
  const subject = String(userId || "");
  if (!subject || subject.length > 200 || !/^[1-9][0-9]{9,14}$/.test(String(phone || ""))) {
    throw new Error("Session identity is invalid.");
  }

  const header = { alg: JWT_ALGORITHM, typ: "JWT" };
  const payload = {
    iss: JWT_ISSUER,
    aud: JWT_AUDIENCE,
    sub: subject,
    phone: String(phone),
    ...(safeUserName(displayName) ? { displayName: safeUserName(displayName) } : {}),
    iat: now,
    nbf: now - CLOCK_SKEW_SECONDS,
    exp: now + maxAge,
    jti: randomUUID(),
  };
  const unsignedToken = `${encodeJson(header)}.${encodeJson(payload)}`;
  return `${unsignedToken}.${signatureFor(unsignedToken, secret).toString("base64url")}`;
}

export function verifySessionJwt(token, secret, options = {}) {
  assertSecret(secret);
  if (typeof token !== "string" || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !part)) return null;

  try {
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    if (!/^[A-Za-z0-9_-]+$/.test(encodedSignature)) return null;
    const suppliedSignature = Buffer.from(encodedSignature, "base64url");
    if (suppliedSignature.toString("base64url") !== encodedSignature) return null;
    const expectedSignature = signatureFor(`${encodedHeader}.${encodedPayload}`, secret);
    if (suppliedSignature.length !== expectedSignature.length || !timingSafeEqual(suppliedSignature, expectedSignature)) return null;

    const header = decodeJson(encodedHeader);
    const payload = decodeJson(encodedPayload);
    if (header?.alg !== JWT_ALGORITHM || header?.typ !== "JWT") return null;
    if (payload?.iss !== JWT_ISSUER || payload?.aud !== JWT_AUDIENCE) return null;
    if (typeof payload.sub !== "string" || !payload.sub || payload.sub.length > 200) return null;
    if (typeof payload.phone !== "string" || !/^[1-9][0-9]{9,14}$/.test(payload.phone)) return null;
    if (typeof payload.jti !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.jti)) return null;
    if (![payload.iat, payload.nbf, payload.exp].every(Number.isSafeInteger)) return null;

    const now = Math.floor((options.nowMs ?? Date.now()) / 1000);
    if (payload.nbf > now + CLOCK_SKEW_SECONDS || payload.iat > now + CLOCK_SKEW_SECONDS) return null;
    if (payload.exp <= now - CLOCK_SKEW_SECONDS || payload.exp <= payload.iat) return null;
    if (payload.exp - payload.iat > JWT_MAX_AGE_SECONDS) return null;

    return {
      user: { userId: String(payload.sub), phone: String(payload.phone), ...(safeUserName(payload.displayName) ? { displayName: safeUserName(payload.displayName) } : {}) },
      sessionId: String(payload.jti || ""),
      verifiedAt: new Date(payload.iat * 1000).toISOString(),
      expiresAt: payload.exp * 1000,
    };
  } catch {
    return null;
  }
}
