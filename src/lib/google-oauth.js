import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { database } from "./mongodb";

const TOKEN_COOKIE = "paras_google_drive_tokens";
const STATE_COOKIE = "paras_google_oauth_state";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const SHARED_TOKEN_ID = "google-drive-oauth";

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

async function oauthClient(request) {
  const { google } = await import('googleapis');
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
  return (await oauthClient(request)).generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: true,
    scope: [DRIVE_SCOPE],
    state,
  });
}

async function sharedTokens({ signal } = {}) {
  if (!process.env.MONGODB_URI?.trim()) return null;
  try {
    const record = await (await database({ ensureIndexes: false, interactive: true })).collection("app_settings").findOne({ _id: SHARED_TOKEN_ID }, { maxTimeMS: 5000, signal });
    return record ? { tokens: record.encryptedTokens ? unseal(record.encryptedTokens) : null,
      encryptedTokens: record.encryptedTokens, disabled: record.disabled === true } : null;
  } catch {
    return { unavailable: true };
  }
}

export async function saveSharedTokens(tokens, { migration = false, expectedEncryptedTokens } = {}) {
  const collection = (await database()).collection('app_settings');
  const encryptedTokens = seal(tokens), updatedAt = new Date();
  if (migration) {
    // Migration must never overwrite a disconnect or a newer explicit connect.
    try { await collection.insertOne({ _id: SHARED_TOKEN_ID, encryptedTokens, disabled: false, updatedAt }); return encryptedTokens; }
    catch (error) { if (error.code === 11000) return null; throw error; }
  }
  const refreshing = expectedEncryptedTokens !== undefined;
  const result = await collection.updateOne(
    { _id: SHARED_TOKEN_ID, ...(refreshing ? { encryptedTokens: expectedEncryptedTokens, disabled: { $ne: true } } : {}) },
    { $set: { encryptedTokens, disabled: false, updatedAt } }, { upsert: !refreshing });
  return result.matchedCount || result.upsertedCount ? encryptedTokens : null;
}

export async function finishGoogleOAuth(request, code, returnedState) {
  const cookieStore = await cookies();
  const expectedState = cookieStore.get(STATE_COOKIE)?.value || "";
  cookieStore.delete(STATE_COOKIE);
  const validState = expectedState.length === returnedState.length
    && expectedState.length > 0
    && timingSafeEqual(Buffer.from(expectedState), Buffer.from(returnedState));
  if (!validState) throw new Error("Google sign-in state is invalid or expired. Please try again.");

  const { tokens } = await (await oauthClient(request)).getToken(code);
  const connection = await sharedTokens();
  if (connection?.unavailable) throw new Error('Shared Google Drive connection could not be verified. Try again.');
  const previous = connection?.disabled ? null : connection?.tokens;
  const durableTokens = { ...previous, ...tokens, refresh_token: tokens.refresh_token || previous?.refresh_token };
  if (!durableTokens.refresh_token) throw new Error("Google did not return a durable Drive refresh token.");
  await saveSharedTokens(durableTokens);
  cookieStore.delete(TOKEN_COOKIE);
}

export async function getGoogleOAuthClient({ background = false } = {}) {
  if (!isGoogleOAuthConfigured()) return null;
  let connection = await sharedTokens();
  if (connection?.unavailable) throw new Error('Shared Google Drive connection could not be verified. Try again.');
  if (connection?.disabled) return null;
  let tokens = connection?.tokens;
  // Scheduled importers use only the durable shared grant. They have no
  // Next.js request/cookie context and must never depend on browser cookies.
  const cookieStore = background ? null : await cookies();
  const legacyTokenValue = cookieStore?.get(TOKEN_COOKIE)?.value;
  const legacyTokens = legacyTokenValue ? unseal(legacyTokenValue) : null;
  if (!connection && legacyTokens?.refresh_token) {
    await saveSharedTokens(legacyTokens, { migration: true });
    cookieStore.delete(TOKEN_COOKIE);
    connection = await sharedTokens();
    if (connection?.unavailable) throw new Error('Shared Google Drive connection could not be verified. Try again.');
    if (connection?.disabled) return null;
    tokens = connection?.tokens;
  }
  if (!tokens?.refresh_token && !tokens?.access_token) return null;
  const { google } = await import('googleapis');
  const { clientId, clientSecret } = oauthConfig();
  const client = new google.auth.OAuth2(clientId, clientSecret);
  client.setCredentials(tokens);
  client.on("tokens", (refreshed) => {
    const next = { ...tokens, ...refreshed, refresh_token: refreshed.refresh_token || tokens.refresh_token };
    saveSharedTokens(next, { expectedEncryptedTokens: connection.encryptedTokens }).then(encryptedTokens => {
      if (encryptedTokens) { connection = { ...connection, encryptedTokens }; tokens = next; }
    }).catch(() => {});
  });
  return client;
}

export async function hasGoogleOAuthSession({ signal } = {}) {
  if (!isGoogleOAuthConfigured()) return false;
  const [tokens, cookieStore] = await Promise.all([sharedTokens({ signal }), cookies()]);
  const legacy = unseal(cookieStore.get(TOKEN_COOKIE)?.value || '');
  // Status checks neither construct the Drive SDK nor migrate legacy tokens.
  // Real Drive use still migrates them through getGoogleOAuthClient().
  if (tokens?.disabled || tokens?.unavailable) return false;
  return Boolean(tokens ? tokens.tokens?.refresh_token || tokens.tokens?.access_token : legacy?.refresh_token);
}

export async function clearGoogleOAuthSession() {
  const cookieStore = await cookies();
  cookieStore.delete(TOKEN_COOKIE);
  if (process.env.MONGODB_URI?.trim()) {
    await (await database()).collection('app_settings').updateOne({ _id: SHARED_TOKEN_ID },
      { $set: { disabled: true, updatedAt: new Date() }, $unset: { encryptedTokens: '' } }, { upsert: true });
  }
}
