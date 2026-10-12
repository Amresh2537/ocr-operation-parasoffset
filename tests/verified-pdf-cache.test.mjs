import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createVerifiedPdfCache } from '../src/lib/verified-pdf-cache.mjs';

const md5 = buffer => createHash('md5').update(buffer).digest('hex');
test('pages reuse identical PDF bytes only after each permission/checksum read, and return independent buffers', async () => {
  const cache = createVerifiedPdfCache();
  const bytes = Buffer.from('%PDF-known'); let metadataReads = 0, downloads = 0;
  const services = { readMetadata: async () => { metadataReads++; return { md5Checksum: md5(bytes), version: '1', capabilities: { canDownload: true } }; }, download: async () => { downloads++; return Buffer.from(bytes); } };
  const first = await cache.get('pdf', services); first[0] = 0;
  assert.deepEqual(await cache.get('pdf', services), bytes);
  assert.equal(metadataReads, 2); assert.equal(downloads, 1);
  services.readMetadata = async () => ({ md5Checksum: md5(bytes), capabilities: { canDownload: false } });
  await assert.rejects(cache.get('pdf', services), /permission/);
  services.readMetadata = async () => { throw Error('Access revoked'); };
  await assert.rejects(cache.get('pdf', services), /Access revoked/);
  assert.equal(downloads, 1);
});

test('changed file, expired cache, missing checksum and oversized content require fresh downloads', async () => {
  let now = 0, downloads = 0, bytes = Buffer.from('%PDF-old');
  const cache = createVerifiedPdfCache({ clock: () => now, ttlMs: 100, maxBytes: 20 });
  const services = { readMetadata: async () => ({ md5Checksum: md5(bytes), capabilities: { canDownload: true } }), download: async () => { downloads++; return Buffer.from(bytes); } };
  await cache.get('pdf', services);
  bytes = Buffer.from('%PDF-new'); assert.deepEqual(await cache.get('pdf', services), bytes);
  assert.equal(downloads, 2);
  now = 101; await cache.get('pdf', services); assert.equal(downloads, 3);
  services.readMetadata = async () => ({});
  await cache.get('pdf', services); await cache.get('pdf', services); assert.equal(downloads, 5);
  bytes = Buffer.alloc(21);
  services.readMetadata = async () => ({ md5Checksum: md5(bytes), capabilities: { canDownload: true } });
  await cache.get('pdf', services); await cache.get('pdf', services); assert.equal(downloads, 7);
});

test('checksum races are never cached; LRU eviction bounds retained bytes', async () => {
  let downloads = 0;
  const cache = createVerifiedPdfCache({ maxBytes: 12 });
  const services = { readMetadata: async () => ({ md5Checksum: md5(Buffer.from('different')), capabilities: { canDownload: true } }), download: async () => { downloads++; return Buffer.from('%PDF-a'); } };
  await cache.get('race', services); await cache.get('race', services); assert.equal(downloads, 2);
  services.readMetadata = async () => ({ md5Checksum: md5(Buffer.from('%PDF-a')), capabilities: { canDownload: true } });
  await cache.get('a', services); await cache.get('b', services); await cache.get('a', services);
  await cache.get('c', services); await cache.get('b', services);
  assert.equal(downloads, 6, 'b is evicted while recently used a survives until the next capacity eviction');
});
