import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWorkspaceEntries } from '../src/lib/workspace-entries.mjs';

test('bounded workspace reads preserve ordering and every row despite out-of-order batch completion', async () => {
  const identities = Array.from({ length: 660 }, (_, index) => ({ _id: String(index) }));
  const projection = { 'autoReadiness.candidates': 0 };
  const pending = [];
  const collection = { find(query, options) {
    if (!query._id) return { sort(order) {
      assert.deepEqual(order, { createdAt: -1, _id: -1 });
      assert.deepEqual(options.projection, { _id: 1 });
      return { toArray: async () => identities };
    } };
    assert.equal(options.projection, projection);
    return { toArray: () => new Promise(resolve => pending.push(() => resolve(query._id.$in.slice().reverse().map(_id => ({ _id, quantity: 10 }))))) };
  } };
  const result = loadWorkspaceEntries(collection, projection);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 6, 'At most six full-data reads share the pool');
  pending.reverse().forEach(resolve => resolve());
  assert.deepEqual((await result).map(row => row._id), identities.map(row => row._id));
});

test('empty workspaces do not issue full-data queries; failed batches never return partial success', async () => {
  let fullReads = 0;
  const collection = { find(query) {
    if (!query._id) return { sort: () => ({ toArray: async () => [] }) };
    fullReads++;
    throw Error('network interrupted');
  } };
  assert.deepEqual(await loadWorkspaceEntries(collection, {}), []);
  assert.equal(fullReads, 0);
  collection.find = query => query._id
    ? { toArray: async () => { throw Error('network interrupted'); } }
    : { sort: () => ({ toArray: async () => [{ _id: 'one' }] }) };
  await assert.rejects(loadWorkspaceEntries(collection, {}), /network interrupted/);
});
