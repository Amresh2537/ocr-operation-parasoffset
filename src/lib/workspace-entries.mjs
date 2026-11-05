import { scheduleMongoRead } from './mongo-work.mjs';

export async function loadWorkspaceEntries(collection, projection, { concurrency = 6, filter = {}, priority = 'background', signal } = {}) {
  const controller = new AbortController();
  const readSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const read = (query, options) => scheduleMongoRead(() => collection.find(query, { ...options, signal: readSignal }).toArray(), { priority, signal: readSignal });
  // Sort only lightweight metadata in memory. A server-side createdAt sort
  // without a supporting index can buffer the full historical row documents
  // (including old ERP inventories) and exceed Mongo's 32 MB sort limit.
  const identities = await read(filter, { projection: { _id: 1, createdAt: 1 }, batchSize: 1000 });
  const time = row => new Date(row.createdAt || 0).getTime() || 0;
  identities.sort((left, right) => time(right) - time(left) || String(right._id).localeCompare(String(left._id)));
  if (!identities.length) return [];
  const size = Math.ceil(identities.length / concurrency);
  const batches = [];
  for (let offset = 0; offset < identities.length; offset += size) {
    const ids = identities.slice(offset, offset + size).map(row => row._id);
    batches.push(read({ ...filter, _id: { $in: ids } }, { projection, batchSize: 100 }));
  }
  // A failed batch must fail the read, never present an incomplete workspace as
  // a successful empty result. Reassemble Mongo's original order after transfer.
  let results;
  try { results = await Promise.all(batches); }
  catch (error) { controller.abort(error); await Promise.allSettled(batches); throw error; }
  const rows = new Map(results.flat().map(row => [String(row._id), row]));
  return identities.map(row => rows.get(String(row._id))).filter(Boolean);
}
