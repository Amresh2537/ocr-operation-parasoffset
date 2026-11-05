import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

test('Drive status reads stored and legacy tokens without SDK initialization or token migration', async () => {
  const keys = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'MONGODB_URI'];
  const previous = keys.map(key => process.env[key]);
  process.env.GOOGLE_CLIENT_ID = 'test-client';
  process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
  process.env.MONGODB_URI = 'mongodb://test.invalid';
  const seal = tokens => {
    const iv = randomBytes(12);
    const key = createHash('sha256').update('paras-drive-oauth:test-secret').digest();
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(tokens)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
  };
  let shared = seal({ refresh_token: 'shared-test-token' }), legacy;
  const signal = new AbortController().signal;
  const services = {
    cookies: async () => ({ get: () => legacy ? { value: legacy } : undefined, delete: () => { throw Error('Status must not migrate cookies'); } }),
    database: async options => {
      assert.deepEqual(options, { ensureIndexes: false, interactive: true });
      return { collection: () => ({ findOne: async (_query, options) => {
        assert.equal(options.maxTimeMS, 5000); assert.equal(options.signal, signal);
        return shared ? { encryptedTokens: shared } : null;
      } }) };
    },
  };
  try {
    const { hasGoogleOAuthSession } = await applicationModule('src/lib/google-oauth.js', services, new Set(['src/lib/mongodb.js', 'next/headers']));
    assert.equal(await hasGoogleOAuthSession({ signal }), true);
    shared = null; legacy = seal({ refresh_token: 'legacy-test-token' });
    assert.equal(await hasGoogleOAuthSession({ signal }), true);
    legacy = seal({ access_token: 'legacy-access-only' });
    assert.equal(await hasGoogleOAuthSession({ signal }), false, 'Access-only legacy cookies cannot be migrated for Drive use');
    legacy = 'invalid';
    assert.equal(await hasGoogleOAuthSession({ signal }), false);
  } finally { keys.forEach((key, index) => { if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index]; }); }
});
