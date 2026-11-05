import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWorkspaceEntries } from '../src/lib/workspace-entries.mjs';

test('cancelled workspace reads abort active cursors and never start queued batches', async () => {
  const controller = new AbortController();
  let fullReads = 0;
  const collection = { find(query, { signal }) {
    return { toArray: async () => {
      if (!query._id) return Array.from({ length: 60 }, (_, index) => ({ _id: String(index) }));
      fullReads++;
      signal.throwIfAborted();
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    } };
  } };
  const read = loadWorkspaceEntries(collection, {}, { signal: controller.signal });
  const rejected = assert.rejects(read, { name: 'AbortError' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fullReads, 2);
  controller.abort();
  await rejected;
  assert.equal(fullReads, 2, 'Queued historical reads are removed instead of consuming connections');
});

test('bounded workspace reads preserve ordering and every row despite out-of-order batch completion', async () => {
  const identities = Array.from({ length: 660 }, (_, index) => ({ _id: String(index), createdAt: new Date(2026, 9, 15, 0, 0, 660-index) }));
  const projection = { 'autoReadiness.candidates': 0 };
  const pending = [];
  const collection = { find(query, options) {
    if (!query._id) {
      assert.deepEqual(options.projection, { _id: 1, createdAt: 1 });
      return { toArray: async () => identities.slice().reverse() };
    }
    assert.equal(options.projection, projection);
    return { toArray: () => new Promise(resolve => pending.push(() => resolve(query._id.$in.slice().reverse().map(_id => ({ _id, quantity: 10 }))))) };
  } };
  const result = loadWorkspaceEntries(collection, projection);
  await new Promise(resolve => setImmediate(resolve));
  for (let wave = 0; wave < 3; wave++) {
    assert.equal(pending.length, 2, 'Heavy reads share a two-connection process budget');
    pending.splice(0).reverse().forEach(resolve => resolve());
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.deepEqual((await result).map(row => row._id), identities.map(row => row._id));
});

test('empty workspaces do not issue full-data queries; failed batches never return partial success', async () => {
  let fullReads = 0;
  const collection = { find(query) {
    if (!query._id) return { toArray: async () => [] };
    fullReads++;
    throw Error('network interrupted');
  } };
  assert.deepEqual(await loadWorkspaceEntries(collection, {}), []);
  assert.equal(fullReads, 0);
  collection.find = query => query._id
    ? { toArray: async () => { throw Error('network interrupted'); } }
    : { toArray: async () => [{ _id: 'one' }] };
  await assert.rejects(loadWorkspaceEntries(collection, {}), /network interrupted/);
});


test('workspace ordering handles same-date and missing-date rows without a server sort', async () => {
  const rows=[{_id:'b',createdAt:'2026-10-14'}, {_id:'z'}, {_id:'a',createdAt:'2026-10-15'}, {_id:'c',createdAt:'2026-10-14'}, {_id:'y',createdAt:'invalid'}];
  const collection={find(query){
    return {toArray:async()=>query._id?rows.filter(row=>query._id.$in.includes(row._id)):rows.slice()};
  }};
  assert.deepEqual((await loadWorkspaceEntries(collection,{})).map(row=>row._id),['a','c','b','z','y']);
});
