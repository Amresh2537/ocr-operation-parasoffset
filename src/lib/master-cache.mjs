export function createMasterCache(loader, ttlMs = 60_000, now = () => Date.now()) {
  const entries = new Map();
  return {
    async get(key) {
      const current = entries.get(key);
      if (current && current.expiresAt > now()) return current.promise;
      const promise = Promise.resolve().then(() => loader(key));
      // A slow ERP response must not consume its own cache lifetime. Keep
      // concurrent callers on the same request until that request settles.
      const record = { promise, expiresAt: Infinity };
      entries.set(key, record);
      try {
        const result = await promise;
        if (entries.get(key) === record) {
          if (result?.code && result.code !== 200) entries.delete(key);
          else record.expiresAt = now() + (typeof ttlMs === "function" ? ttlMs(key) : ttlMs);
        }
        return result;
      } catch (error) {
        if (entries.get(key) === record) entries.delete(key);
        throw error;
      }
    },
    invalidate(prefix = "") {
      for (const key of entries.keys()) if (key.startsWith(prefix)) entries.delete(key);
    },
  };
}
