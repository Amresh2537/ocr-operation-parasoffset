// Keep large history transfers off a single Mongo cursor/connection. Six
// bounded reads leave pool capacity for queue polling and production saves.
export async function loadWorkspaceEntries(collection, projection, { concurrency = 6 } = {}) {
  const identities = await collection.find({}, { projection: { _id: 1 } }).sort({ createdAt: -1, _id: -1 }).toArray();
  if (!identities.length) return [];
  const size = Math.ceil(identities.length / concurrency);
  const batches = [];
  for (let offset = 0; offset < identities.length; offset += size) {
    const ids = identities.slice(offset, offset + size).map(row => row._id);
    batches.push(collection.find({ _id: { $in: ids } }, { projection }).toArray());
  }
  // A failed batch must fail the read, never present an incomplete workspace as
  // a successful empty result. Reassemble Mongo's original order after transfer.
  const rows = new Map((await Promise.all(batches)).flat().map(row => [String(row._id), row]));
  return identities.map(row => rows.get(String(row._id))).filter(Boolean);
}
