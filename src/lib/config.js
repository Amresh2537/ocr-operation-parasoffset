import "server-only";

export const MAX_PDF_BYTES = 15 * 1024 * 1024;

export function publicConfig() {
  const googleOAuth = Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());
  return {
    mongodb: Boolean(process.env.MONGODB_URI),
    openai: Boolean(process.env.OPENAI_API_KEY),
    driveAuth: Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || process.env.GOOGLE_DRIVE_API_KEY),
    googleOAuth,
    erpAuth: Boolean(process.env.ERP_AUTH_SERVICE_KEY?.trim()),
    erpSchedule: Boolean(process.env.ERP_SCHEDULE_API_KEY?.trim()),
    model: process.env.OPENAI_MODEL || "gpt-5.6-luna",
    pdfWriteMode: String(process.env.PDF_ERP_WRITE_MODE || "").trim().toLowerCase(),
  };
}

export function requireEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is missing in .env.local.`);
  return value;
}
