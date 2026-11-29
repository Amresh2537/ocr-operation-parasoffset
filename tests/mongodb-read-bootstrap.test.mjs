import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

test('read-only connections skip cold index setup while default write connections still await it', async () => {
  let connects = 0, indexCalls = 0, liveIndexCalls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const db = { collection() { return { createIndex() { indexCalls++; return gate; } }; } };
  const interactiveDb = { collection() { throw new Error('Interactive reads must not initialize indexes'); } };
  const optionsSeen = [];
  class MongoClient {
    constructor(_uri, options) { this.interactive = options.maxPoolSize === 6; optionsSeen.push(options); }
    async connect() { connects++; return this; }
    db() { return this.interactive ? interactiveDb : db; }
    async close() {}
  }
  const services = { MongoClient, requireEnv: () => 'mongodb://test.invalid', ensureLiveSaveIndex: async () => { liveIndexCalls++; await gate; } };
  const keys = ['__parasMongoPromise', '__parasInteractiveMongoPromise', '__parasMongoIndexPromise'];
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
    assert.equal(indexCalls, 2, 'Cold setup uses only two concurrent connections');
    assert.equal(liveIndexCalls, 0);
    assert.equal(writeReady, false, 'Writes must wait for index/unique protection');
    assert.equal(await database({ ensureIndexes: false }), db, 'Read listing can proceed while index setup is pending');
    assert.equal(await database({ ensureIndexes: false, interactive: true }), interactiveDb, 'Interactive requests have a separate pool from background work');
    assert.equal(await database({ ensureIndexes: false, interactive: true }), interactiveDb, 'The interactive pool is reused');
    assert.deepEqual(optionsSeen.map(options => options.maxPoolSize), [10, 6]);
    assert.equal(optionsSeen[1].socketTimeoutMS, 15_000, 'A stalled interactive socket must release its pool slot');
    assert.equal(optionsSeen[0].socketTimeoutMS, undefined, 'Background transfers retain their existing socket budget');
    release();
    assert.equal(await write, db);
    await database();
    assert.equal(connects, 2);
    assert.equal(liveIndexCalls, 1);
  } finally {
    release();
    keys.forEach((key, index) => { if (previous[index] === undefined) delete globalThis[key]; else globalThis[key] = previous[index]; });
  }
});
