import test from "node:test";
import assert from "node:assert/strict";
import { createMasterCache } from "../src/lib/master-cache.mjs";

test("parallel lookups share one in-flight ERP master request", async () => {
  let calls = 0;
  const cache = createMasterCache(async () => { calls += 1; await new Promise((resolve) => setTimeout(resolve, 5)); return { code: 200, body: [1] }; });
  const [a, b] = await Promise.all([cache.get("/api/schedule/machines"), cache.get("/api/schedule/machines")]);
  assert.deepEqual(a, b);
  assert.equal(calls, 1);
});

test("master cache expires and can be invalidated after a write", async () => {
  let now = 0;
  let calls = 0;
  const cache = createMasterCache(async () => ({ code: 200, body: ++calls }), 60, () => now);
  assert.equal((await cache.get("operations/1")).body, 1);
  assert.equal((await cache.get("operations/1")).body, 1);
  now = 61;
  assert.equal((await cache.get("operations/1")).body, 2);
  cache.invalidate("operations/");
  assert.equal((await cache.get("operations/1")).body, 3);
});

test("failed ERP master requests are not retained", async () => {
  let calls = 0;
  const cache = createMasterCache(async () => ({ code: ++calls === 1 ? 503 : 200 }));
  assert.equal((await cache.get("machines")).code, 503);
  assert.equal((await cache.get("machines")).code, 200);
  assert.equal(calls, 2);
});

test("slow requests stay shared and TTL starts when the result arrives", async () => {
  let now = 0;
  let calls = 0;
  let complete;
  const cache = createMasterCache(() => {
    calls += 1;
    return new Promise(resolve => { complete = resolve; });
  }, 60, () => now);
  const first = cache.get('machines');
  await Promise.resolve();
  now = 100;
  const second = cache.get('machines');
  complete({ code: 200, body: [7] });
  await Promise.all([first, second]);
  now = 159;
  assert.deepEqual((await cache.get('machines')).body, [7]);
  assert.equal(calls, 1);
});

test("machine catalogues can outlive short operation context caches", async () => {
  let now = 0;
  const calls = [];
  const cache = createMasterCache(async key => {
    calls.push(key);
    return { code: 200 };
  }, key => key === 'machines' ? 300 : 60, () => now);
  await Promise.all([cache.get('machines'), cache.get('operations')]);
  now = 61;
  await Promise.all([cache.get('machines'), cache.get('operations')]);
  assert.deepEqual(calls, ['machines', 'operations', 'operations']);
  cache.invalidate('machines');
  await cache.get('machines');
  assert.equal(calls.at(-1), 'machines');
});

test("invalidated in-flight failures cannot evict a replacement request", async () => {
  let fail;
  let calls = 0;
  const cache = createMasterCache(() => ++calls === 1
    ? new Promise(resolve => { fail = resolve; })
    : { code: 200, body: 'replacement' });
  const old = cache.get('machines');
  await Promise.resolve();
  cache.invalidate('machines');
  await cache.get('machines');
  fail({ code: 503 });
  await old;
  assert.equal((await cache.get('machines')).body, 'replacement');
  assert.equal(calls, 2);
});
