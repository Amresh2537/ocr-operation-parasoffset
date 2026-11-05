import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

test('read-only connections skip cold index setup while default write connections still await it', async () => {
  let connects = 0, indexCalls = 0, liveIndexCalls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const db = { collection() { return { createIndex() { indexCalls++; return gate; } }; } };
  class MongoClient {
    async connect() { connects++; return this; }
    db() { return db; }
    async close() {}
  }
  const services = { MongoClient, requireEnv: () => 'mongodb://test.invalid', ensureLiveSaveIndex: async () => { liveIndexCalls++; await gate; } };
  const keys = ['__parasMongoPromise', '__parasMongoIndexPromise'];
  const previous = keys.map(key => globalThis[key]);
  keys.forEach(key => { delete globalThis[key]; });
  try {
    const { database } = await applicationModule('src/lib/mongodb.js', services, new Set(['mongodb', 'src/lib/config.js', 'src/lib/live-save-index.mjs']));
    assert.equal(await database({ ensureIndexes: false }), db);
    assert.equal(indexCalls, 0);
    let writeReady = false;
    const write = database().then(value => { writeReady = true; return value; });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(indexCalls > 0);
    assert.equal(liveIndexCalls, 1);
    assert.equal(writeReady, false, 'Writes must wait for index/unique protection');
    assert.equal(await database({ ensureIndexes: false }), db, 'Read listing can proceed while index setup is pending');
    release();
    assert.equal(await write, db);
    await database();
    assert.equal(connects, 1);
    assert.equal(liveIndexCalls, 1);
  } finally {
    release();
    keys.forEach((key, index) => { if (previous[index] === undefined) delete globalThis[key]; else globalThis[key] = previous[index]; });
  }
});
