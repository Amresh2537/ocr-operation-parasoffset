import { operationLockKey } from './save-lock.mjs';

// Do not start a second row for the same JC+operation until the first readback
// settles. Other operations can use all three workers without batch barriers.
export async function runOperationSavePool(rows, execute, concurrency = 3) {
  const waiting = [...rows];
  const active = new Set();
  const results = [];
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (waiting.length) {
      const index = waiting.findIndex(row => !active.has(operationLockKey(row)));
      if (index < 0) return;
      const [row] = waiting.splice(index, 1);
      const key = operationLockKey(row);
      active.add(key);
      try { results.push(await execute(row)); }
      finally { active.delete(key); }
    }
  }));
  return results;
}
