import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

test('database outages use a recoverable 503 without exposing raw infrastructure details', async t => {
  t.mock.method(console, 'error', () => {});
  const { errorResponse } = await applicationModule('src/lib/http.js', {}, new Set());
  for (const name of ['MongoWaitQueueTimeoutError', 'MongoServerSelectionError', 'MongoNetworkError']) {
    const response = errorResponse(Object.assign(new Error('private host and connection detail'), { name }), 400);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('Retry-After'), '2');
    const body = await response.json();
    assert.equal(body.retryable, true);
    assert.match(body.reasonCode, /^database_/);
    assert.doesNotMatch(body.error, /private host/);
  }
  assert.equal(errorResponse(Object.assign(new Error('Conflict'), { status: 409 })).status, 409);
});
