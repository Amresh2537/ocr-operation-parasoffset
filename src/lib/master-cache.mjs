export function createMasterCache(loader, ttlMs = 60_000, now = () => Date.now()) {
  const entries = new Map();
  return {
    async get(key) {
      const current = entries.get(key);
      if (current && current.expiresAt > now()) return current.promise;
      const promise = Promise.resolve().then(() => loader(key));
      const record = { promise, expiresAt: now() + ttlMs };
      entries.set(key, record);
      try {
        const result = await promise;
        if (result?.code && result.code !== 200) entries.delete(key);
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
