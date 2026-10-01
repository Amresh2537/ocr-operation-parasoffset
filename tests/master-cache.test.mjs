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
