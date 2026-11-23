import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { registerHooks } from 'node:module';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
let active;

function seal(tokens) {
  const iv = randomBytes(12), key = createHash('sha256').update('paras-drive-oauth:test-secret').digest();
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(tokens)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}
async function harness(t) {
  const values = { GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret', MONGODB_URI: 'mongodb://test.invalid' };
  const before = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  t.after(() => { for (const key of Object.keys(values)) { if (before[key] === undefined) delete process.env[key]; else process.env[key] = before[key]; } });
  const db = memorySaveDb({ app_settings: [{ _id: 'google-drive-oauth', encryptedTokens: seal({ refresh_token: 'shared' }) }] });
  const state = { otherBrowser: false, unavailable: false };
  const legacy = seal({ refresh_token: 'old-browser' });
  active = { db, state, legacy };
  const oauth = await applicationModule('src/lib/google-oauth.js', {
    cookies: async () => { if (active.state.forbidCookies) throw Error('No cookie context in worker'); return ({ get: key => active.state.otherBrowser && key === 'paras_google_drive_tokens' ? { value: active.legacy } : undefined,
      delete: () => {}, set: () => {} }); },
    database: async () => { if (active.state.unavailable) throw Error('Database unavailable'); return active.db; },
  }, new Set(['src/lib/mongodb.js', 'next/headers']));
  return { ...oauth, db, state };
}

test('disconnect cannot be reversed by another browser with a legacy Drive token', async t => {
  const h = await harness(t);
  await h.clearGoogleOAuthSession();
  h.state.otherBrowser = true;
  assert.equal(await h.hasGoogleOAuthSession(), false);
  assert.equal(await h.getGoogleOAuthClient(), null);
});

test('a background reader uses the durable Google grant without a Next cookie context', async t => {
  const googleModule = import.meta.resolve('googleapis');
  const hook = registerHooks({ resolve(specifier, context, next) { return next(specifier === 'googleapis' ? googleModule : specifier, context); } });
  t.after(() => hook.deregister());
  const h = await harness(t);
  h.state.forbidCookies = true;
  const client = await h.getGoogleOAuthClient({ background: true });
  assert.equal(client.credentials.refresh_token, 'shared');
  await h.db.collection('app_settings').updateOne({ _id: 'google-drive-oauth' }, { $set: { disabled: true } });
  assert.equal(await h.getGoogleOAuthClient({ background: true }), null);
});

test('an old refresh cannot restore a disconnected connection or replace a newer reconnect', async t => {
  const h = await harness(t);
  const original = h.db.state.app_settings[0].encryptedTokens;
  await h.clearGoogleOAuthSession();
  assert.equal(await h.saveSharedTokens({ refresh_token: 'old-refresh' }, { expectedEncryptedTokens: original }), null);
  assert.equal(h.db.state.app_settings[0].disabled, true);
  const reconnected = await h.saveSharedTokens({ refresh_token: 'new-explicit-connection' });
  assert.equal(await h.saveSharedTokens({ refresh_token: 'old-refresh' }, { expectedEncryptedTokens: original }), null);
  assert.equal(h.db.state.app_settings[0].encryptedTokens, reconnected);
});

test('legacy migration cannot overwrite a durable disconnect record', async t => {
  const h = await harness(t);
  await h.clearGoogleOAuthSession();
  assert.equal(await h.saveSharedTokens({ refresh_token: 'old-cookie' }, { migration: true }), null);
  assert.equal(h.db.state.app_settings[0].disabled, true);
  assert.equal(h.db.state.app_settings[0].encryptedTokens, undefined);
});

test('a failed shared-token read cannot fall back to migrating an old browser token', async t => {
  const h = await harness(t);
  h.state.otherBrowser = true; h.state.unavailable = true;
  assert.equal(await h.hasGoogleOAuthSession(), false);
  await assert.rejects(h.getGoogleOAuthClient(), /could not be verified|unavailable/i);
});
