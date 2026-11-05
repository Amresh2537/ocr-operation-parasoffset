import { requestJson } from './client-request.mjs';

const listUrl = '/api/entries/groups';

// One-use, short-lived warm reads. No persisted data and no action-result cache.
export function createGroupPrefetch(read, { now = Date.now, ttlMs = 5000 } = {}) {
  const records = new Map();
  let generation = 0;
  const fresh = record => record && now() - record.started < ttlMs;
  function start(url) {
    for (const [key, record] of records) if (!fresh(record)) records.delete(key);
    const previous = records.get(url);
    if (fresh(previous)) return previous;
    const record = { started: now(), generation };
    record.promise = Promise.resolve().then(() => read(url));
    record.promise.catch(() => { if (records.get(url) === record) records.delete(url); });
    records.set(url, record);
    return record;
  }
  return {
    warm() {
      const record = start(listUrl);
      return record.warmPromise ||= record.promise.then(body => {
        if (record.generation !== generation || !fresh(record)) return body;
        const first = body.groups?.find(group => group.pending > 0);
        if (first) start(`${listUrl}?key=${encodeURIComponent(first.key)}`);
        return body;
      });
    },
    take(url) {
      const record = records.get(url);
      records.delete(url);
      return fresh(record) ? record.promise : null;
    },
    clear() { generation++; records.clear(); },
  };
}

const warmReads = createGroupPrefetch(url => requestJson(url, { timeoutMs: 90_000 }));
export const prefetchLatestGroups = () => warmReads.warm();
export const takePrefetchedGroup = url => warmReads.take(url);
export const clearGroupPrefetch = () => warmReads.clear();
