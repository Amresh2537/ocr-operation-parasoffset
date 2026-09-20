import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { google } from "googleapis";

const TOKEN_COOKIE = "paras_google_drive_tokens";
const STATE_COOKIE = "paras_google_oauth_state";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";

function oauthConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are required in .env.local.");
  }
  return { clientId, clientSecret };
}

function redirectUri(request) {
  return process.env.GOOGLE_REDIRECT_URI?.trim()
    || new URL("/api/auth/google/callback", request.url).toString();
}

function oauthClient(request) {
  const { clientId, clientSecret } = oauthConfig();
  return new google.auth.OAuth2(clientId, clientSecret, redirectUri(request));
}

function encryptionKey() {
  const { clientSecret } = oauthConfig();
  return createHash("sha256").update(`paras-drive-oauth:${clientSecret}`).digest();
}

function seal(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
}

function unseal(value) {
  try {
    const payload = Buffer.from(value, "base64url");
    if (payload.length < 29) return null;
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), payload.subarray(0, 12));
    decipher.setAuthTag(payload.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString("utf8"));
  } catch {
    return null;
  }
}

const cookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/",
};

export function isGoogleOAuthConfigured() {
  return Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());
}

export async function beginGoogleOAuth(request) {
  const state = randomBytes(32).toString("base64url");
  const cookieStore = await cookies();
  cookieStore.set(STATE_COOKIE, state, { ...cookieOptions, maxAge: 10 * 60 });
  return oauthClient(request).generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: true,
    scope: [DRIVE_SCOPE],
    state,
  });
}

export async function finishGoogleOAuth(request, code, returnedState) {
  const cookieStore = await cookies();
  const expectedState = cookieStore.get(STATE_COOKIE)?.value || "";
  cookieStore.delete(STATE_COOKIE);
  const validState = expectedState.length === returnedState.length
    && expectedState.length > 0
    && timingSafeEqual(Buffer.from(expectedState), Buffer.from(returnedState));
  if (!validState) throw new Error("Google sign-in state is invalid or expired. Please try again.");

  const { tokens } = await oauthClient(request).getToken(code);
  if (!tokens.refresh_token && !tokens.access_token) throw new Error("Google did not return Drive access credentials.");
  cookieStore.set(TOKEN_COOKIE, seal(tokens), { ...cookieOptions, maxAge: 90 * 24 * 60 * 60 });
}

export async function getGoogleOAuthClient() {
  if (!isGoogleOAuthConfigured()) return null;
  const cookieStore = await cookies();
  const tokenValue = cookieStore.get(TOKEN_COOKIE)?.value;
  const tokens = tokenValue ? unseal(tokenValue) : null;
  if (!tokens?.refresh_token && !tokens?.access_token) return null;
  const { clientId, clientSecret } = oauthConfig();
  const client = new google.auth.OAuth2(clientId, clientSecret);
  client.setCredentials(tokens);
  return client;
}

export async function hasGoogleOAuthSession() {
  return Boolean(await getGoogleOAuthClient());
}

export async function clearGoogleOAuthSession() {
  (await cookies()).delete(TOKEN_COOKIE);
}
