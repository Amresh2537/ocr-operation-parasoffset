import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import config from '../next.config.mjs';

const require = createRequire(import.meta.url);
const { getPathMatch } = require('next/dist/shared/lib/router/utils/path-match');
const rules = await config.headers();
function headersFor(path) {
  const headers = new Headers();
  for (const rule of rules) {
    if (getPathMatch(rule.source)(path)) {
      for (const { key, value } of rule.headers) headers.set(key, value);
    }
  }
  return headers;
}

test('plate source can be framed by its own workspace, with global headers retained', () => {
  const headers = headersFor('/api/plates/imports/0123456789abcdef01234567/source');
  assert.equal(headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(headers.get('content-security-policy'), "frame-ancestors 'self'");
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  assert.equal(headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
});

test('embedding exception does not apply to app pages, writes or other API responses', () => {
  for (const path of ['/', '/plates', '/api/plates/imports', '/api/plates/imports/123/save', '/api/plates/imports/123/review', '/api/plates/imports/123/source/other', '/api/erp/auth/login']) {
    const headers = headersFor(path);
    assert.equal(headers.get('x-frame-options'), 'DENY', path);
    assert.equal(headers.get('content-security-policy'), null, path);
  }
});
