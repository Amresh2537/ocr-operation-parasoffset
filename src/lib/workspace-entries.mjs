// Keep large history transfers off a single Mongo cursor/connection. Six
// bounded reads leave pool capacity for queue polling and production saves.
export async function loadWorkspaceEntries(collection, projection, { concurrency = 6, filter = {} } = {}) {
  // Sort only lightweight metadata in memory. A server-side createdAt sort
  // without a supporting index can buffer the full historical row documents
  // (including old ERP inventories) and exceed Mongo's 32 MB sort limit.
  const identities = await collection.find(filter, { projection: { _id: 1, createdAt: 1 }, batchSize: 1000 }).toArray();
  const time = row => new Date(row.createdAt || 0).getTime() || 0;
  identities.sort((left, right) => time(right) - time(left) || String(right._id).localeCompare(String(left._id)));
  if (!identities.length) return [];
  const size = Math.ceil(identities.length / concurrency);
  const batches = [];
  for (let offset = 0; offset < identities.length; offset += size) {
    const ids = identities.slice(offset, offset + size).map(row => row._id);
    batches.push(collection.find({ ...filter, _id: { $in: ids } }, { projection, batchSize: 1000 }).toArray());
  }
  // A failed batch must fail the read, never present an incomplete workspace as
  // a successful empty result. Reassemble Mongo's original order after transfer.
  const rows = new Map((await Promise.all(batches)).flat().map(row => [String(row._id), row]));
  return identities.map(row => rows.get(String(row._id))).filter(Boolean);
}
