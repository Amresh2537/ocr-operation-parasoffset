import { createHash } from "node:crypto";

export function sessionSecret() {
  const configured = process.env.ERP_SESSION_SECRET?.trim();
  if (!configured && process.env.NODE_ENV === "production") {
    throw new Error("ERP_SESSION_SECRET is required in production.");
  }
  if (process.env.NODE_ENV === "production" && (configured.length < 32
    || [process.env.ERP_AUTH_SERVICE_KEY?.trim(), process.env.ERP_SCHEDULE_API_KEY?.trim()].includes(configured))) {
    throw new Error("ERP_SESSION_SECRET must contain at least 32 characters and be independent from ERP service keys.");
  }
  const fallback = process.env.ERP_AUTH_SERVICE_KEY?.trim();
  if (!configured && !fallback) throw new Error("ERP_AUTH_SERVICE_KEY is missing in .env.local.");
  const value = configured || fallback;
  return value.length >= 32
    ? value
    : createHash("sha256").update(`paras-local-session:${value}`).digest("base64url");
}
