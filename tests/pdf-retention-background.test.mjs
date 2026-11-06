import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const callbacks = [], calls = [];
const { schedulePdfRetention } = await applicationModule('src/lib/pdf-retention-background.js', {
  after: callback => callbacks.push(callback),
  compactVerifiedPdfSafely: async (_db, fileId) => { calls.push(fileId); },
  compactPendingPdfs: async () => { calls.push('pending'); },
}, new Set(['next/server', 'src/lib/pdf-retention.js']));

test('ERP save cleanup runs after the response and coalesces repeated file requests', async () => {
  const db = { databaseName: 'test' };
  schedulePdfRetention(db, 'file-1');
  schedulePdfRetention(db, 'file-1');
  assert.equal(callbacks.length, 1);
  assert.equal(calls.length, 0, 'the verified save response is not delayed by ERP retention reads');
  await callbacks.shift()();
  assert.deepEqual(calls, ['file-1']);
  schedulePdfRetention(db, 'file-1');
  assert.equal(callbacks.length, 1, 'later requests can retry deferred cleanup');
  await callbacks.shift()();
  schedulePdfRetention(db);
  await callbacks.shift()();
  assert.equal(calls.at(-1), 'pending');
});
