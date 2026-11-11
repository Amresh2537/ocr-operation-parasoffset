import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { assertDispatchCompressionReader } from '../src/lib/dispatch-compression-migration.mjs';

let allowed = false, reads = 0;
const { GET } = await applicationModule('src/app/api/dispatch/bridge/storage/route.js', {
  authenticateBridgeRequest: () => allowed,
  database: async options => { reads++; assert.equal(options.ensureIndexes, false); return { databaseName: 'paras' }; },
}, new Set(['src/lib/dispatch-bridge.js', 'src/lib/mongodb.js']));

test('reader readiness requires a bridge token and proves decoder, database and explicit writer activation', async t => {
  const previous = process.env.DISPATCH_SOURCE_COMPRESSION;
  t.after(() => { if (previous === undefined) delete process.env.DISPATCH_SOURCE_COMPRESSION; else process.env.DISPATCH_SOURCE_COMPRESSION = previous; });
  const request = new Request('https://app.test/api/dispatch/bridge/storage');
  assert.equal((await GET(request)).status, 401);
  assert.equal(reads, 0);
  allowed = true; delete process.env.DISPATCH_SOURCE_COMPRESSION;
  const disabled = await (await GET(request)).json();
  assert.equal(disabled.writersEnabled, false);
  process.env.DISPATCH_SOURCE_COMPRESSION = 'gzip-v1';
  const result = await assertDispatchCompressionReader('https://app.test', { token: 'test', database: 'paras', fetcher: async () => GET(request) });
  assert.equal(result.format, 'dispatch-gzip-v1');
  assert.equal(result.writersEnabled, true);
});
