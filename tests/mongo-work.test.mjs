import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkLimiter, runMongoSetup, scheduleMongoRead } from '../src/lib/mongo-work.mjs';

test('shared budget bounds overlapping requests and drops cancelled queued work', async () => {
  const run = createWorkLimiter(2);
  const releases = [];
  let active = 0, peak = 0, cancelledRan = false;
  const work = () => run(async () => {
    active++; peak = Math.max(peak, active);
    await new Promise(resolve => releases.push(resolve));
    active--;
  });
  const first = work(), second = work();
  const controller = new AbortController();
  const cancelled = run(() => { cancelledRan = true; }, controller.signal);
  const rejected = assert.rejects(cancelled, { name: 'AbortError' });
  controller.abort();
  const third = work();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(releases.length, 2);
  releases.splice(0).forEach(resolve => resolve());
  await new Promise(resolve => setImmediate(resolve));
  releases.splice(0).forEach(resolve => resolve());
  await Promise.all([first, second, third, rejected]);
  assert.equal(peak, 2);
  assert.equal(cancelledRan, false);
  await assert.rejects(run(() => { throw Error('failed'); }), /failed/);
  assert.equal(await run(() => 7), 7, 'Failures release capacity');
});

test('failed index setup drains active checks before retry and starts no more checks', async () => {
  let release, started = 0, settled = false;
  const setup = runMongoSetup([
    async () => { started++; throw Error('index unavailable'); },
    async () => { started++; await new Promise(resolve => { release = resolve; }); },
    async () => { started++; },
  ]).finally(() => { settled = true; });
  const rejected = assert.rejects(setup, /index unavailable/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started, 2);
  assert.equal(settled, false);
  release();
  await rejected;
});

test('exports run one at a time and leave all three interactive read slots available', async () => {
  let release, exportStarts = 0, interactiveStarts = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const first = scheduleMongoRead(async () => { exportStarts++; await gate; }, { priority: 'export' });
  const second = scheduleMongoRead(async () => { exportStarts++; }, { priority: 'export' });
  const interactive = Array.from({ length: 3 }, () => scheduleMongoRead(async () => { interactiveStarts++; }, { priority: 'interactive' }));
  try {
    await Promise.all(interactive);
    assert.equal(interactiveStarts, 3); assert.equal(exportStarts, 1);
  } finally { release(); await Promise.all([first, second]); }
  assert.equal(exportStarts, 2);
});
