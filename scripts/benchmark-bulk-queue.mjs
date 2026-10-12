// Local mock benchmark only. No .env files, network, paid OCR or production DB.
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { writeFile } from 'node:fs/promises';
import { ObjectId } from 'mongodb';
import { createSaveQueue } from '../src/lib/save-queue.mjs';
import { runOperationSavePool } from '../src/lib/operation-save-pool.mjs';
import { memorySaveDb } from '../tests/helpers/memory-save-db.mjs';
const count = 60, simulatedSaveMs = 10;
const rows = Array.from({ length: count }, (_, index) => ({ _id: new ObjectId(), fileName: 'mock-register.pdf', jobNumber: index + 1, jobCardNumber: 1000, selectedOperationId: index + 1, actualMachineId: 7, processType: 'PRINTING', quantity: index + 1, workDate: '2026-10-12', status: 'MATCHED', reviewed: true }));
let started = performance.now();
await runOperationSavePool(rows, async () => { await delay(simulatedSaveMs); return { status: 'SAVED' }; }, 1);
const serialReferenceMs = performance.now() - started;
const db = memorySaveDb({ entries: rows });
let active = 0, peak = 0, writes = 0;
const queue = createSaveQueue({ db, actor: 'mock-reviewer', recordSkipped: async () => {}, save: async id => {
  active++; peak = Math.max(active, peak); await delay(simulatedSaveMs); active--;
  const row = rows.find(row => String(row._id) === id); row.status = 'SAVED'; row.completionId = ++writes;
  return { status: 'SAVED', completionId: row.completionId };
} });
const original = console.info; console.info = () => {};
let report;
try {
  started = performance.now();
  await queue.enqueue(rows.map(row => String(row._id))); await queue.drain();
  const queueMs = performance.now() - started;
  const snapshot = await queue.snapshot();
  const retry = await queue.enqueue(rows.map(row => String(row._id)));
  report = { kind: 'local_mock_not_production', documents: count, simulatedSaveMs, serialReferenceMs: Math.round(serialReferenceMs), queueMs: Math.round(queueMs), serialToQueueRatio: Number((serialReferenceMs / queueMs).toFixed(2)), peakConcurrency: peak, writes, saved: snapshot.summary.successful, active: snapshot.active, duplicateRetryQueued: retry.queued,
    note: 'Three-worker concurrency predates this change. This measures retained throughput, not a claimed improvement over the old production queue. New automatic preparation tests separately measure two master lookups for three same-group documents.' };
} finally { console.info = original; }
await writeFile('reports/ocr-bulk-mock-benchmark-2026-10-12.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
