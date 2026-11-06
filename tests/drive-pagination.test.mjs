import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

let list;
const keys = ['GOOGLE_SERVICE_ACCOUNT_JSON', 'GOOGLE_DRIVE_API_KEY'];
const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
process.env.GOOGLE_DRIVE_API_KEY = 'test-key';
after(() => {
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});
const { listDrivePdfs } = await applicationModule('src/lib/drive.js', {
  google: { drive: () => ({ files: { list: (...args) => list(...args) } }) },
  MAX_PDF_BYTES: 15 * 1024 * 1024,
  getGoogleOAuthClient: async () => null,
  isGoogleOAuthConfigured: () => false,
}, new Set(['googleapis', 'src/lib/config.js', 'src/lib/google-oauth.js']));

test('Drive scans every page beyond 500 files for PDF and plate folders', async () => {
  for (const plates of [false, true]) {
    const calls = [];
    list = async ({ pageToken, q }) => {
      const page = Number(pageToken || 0);
      calls.push({ page, q });
      return { data: { files: Array.from({ length: page === 6 ? 13 : 100 }, (_, i) => ({ id: `${page}-${i}` })),
        ...(page < 6 ? { nextPageToken: String(page + 1) } : {}) } };
    };
    const files = await listDrivePdfs('https://drive.google.com/drive/folders/folder-id', { plates });
    assert.equal(files.length, 613);
    assert.equal(new Set(files.map(file => file.id)).size, 613);
    assert.deepEqual(calls.map(call => call.page), [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(calls[0].q.includes('image/jpeg'), plates);
  }
});

test('a failed later page fails the scan instead of returning a partial success', async () => {
  list = async ({ pageToken }) => {
    if (pageToken) throw Error('Drive unavailable');
    return { data: { files: [{ id: 'first' }], nextPageToken: 'next' } };
  };
  await assert.rejects(listDrivePdfs('https://drive.google.com/drive/folders/folder-id'), /Drive unavailable/);
});

test('repeated Drive tokens stop the scan explicitly rather than looping forever', async () => {
  list = async () => ({ data: { files: [], nextPageToken: 'same' } });
  await assert.rejects(listDrivePdfs('https://drive.google.com/drive/folders/folder-id'), /repeated a page token/);
});
