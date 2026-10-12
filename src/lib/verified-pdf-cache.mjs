import { createHash } from 'node:crypto';

// Bytes are reusable only after a fresh, authenticated Drive metadata check.
// Do not cache public downloads or files without a verified content checksum.
export function createVerifiedPdfCache({ maxBytes = 45 * 1024 * 1024, ttlMs = 300_000, clock = Date.now } = {}) {
  const entries = new Map();
  let retainedBytes = 0;
  function remove(key) {
    retainedBytes -= entries.get(key)?.buffer.length || 0;
    entries.delete(key);
  }
  return {
    async get(fileId, { readMetadata, download }) {
      const metadata = await readMetadata();
      if (metadata.capabilities?.canDownload === false) throw new Error('Drive download permission is unavailable for this PDF.');
      const checksum = String(metadata.md5Checksum || '').toLowerCase();
      if (metadata.capabilities?.canDownload !== true || !/^[a-f0-9]{32}$/.test(checksum)) return download();
      const key = JSON.stringify([fileId, metadata.version, checksum]);
      const now = clock();
      for (const [storedKey, entry] of entries) if (entry.expiresAt <= now) remove(storedKey);
      const cached = entries.get(key);
      if (cached) {
        entries.delete(key); entries.set(key, cached);
        return Buffer.from(cached.buffer);
      }
      const buffer = await download();
      // A file can change between metadata and download. Return the fresh
      // bytes for the extraction checkpoint check, but do not cache that race.
      if (buffer.length > maxBytes || createHash('md5').update(buffer).digest('hex') !== checksum) return buffer;
      for (const [storedKey, entry] of entries) if (entry.fileId === fileId) remove(storedKey);
      while (retainedBytes + buffer.length > maxBytes && entries.size) remove(entries.keys().next().value);
      entries.set(key, { fileId, buffer: Buffer.from(buffer), expiresAt: clock() + ttlMs });
      retainedBytes += buffer.length;
      return buffer;
    },
  };
}
