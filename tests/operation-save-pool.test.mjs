import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { runOperationSavePool } from '../src/lib/operation-save-pool.mjs';
import { operationLockKey } from '../src/lib/save-lock.mjs';
test('legacy bulk save uses three workers, serializes JC+operation, and continues through per-row failures', async () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({ id: index, jobCardNumber: 1, selectedOperationId: index < 4 ? 1 : index }));
  const active = new Set(); let max = 0;
  const results = await runOperationSavePool(rows, async row => {
    const key = operationLockKey(row); assert.equal(active.has(key), false); active.add(key); max = Math.max(max, active.size);
    await delay(10); active.delete(key); return { id: row.id, status: row.id === 2 ? 'VERIFICATION_REQUIRED' : 'SAVED' };
  });
  assert.equal(results.length, 10); assert.equal(max, 3); assert.equal(active.size, 0);
});
