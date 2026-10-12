import test from 'node:test';
import assert from 'node:assert/strict';
import { startAutomaticDriveScan } from '../src/lib/automatic-drive-scan.mjs';

test('five-minute scans serialize slow calls, recover after failure, and abort on cleanup', async () => {
  let tick, release, calls = 0, signal, cleared = false;
  const errors = [];
  const stop = startAutomaticDriveScan(async currentSignal => {
    signal = currentSignal;
    calls++;
    if (calls === 2) throw new Error('Drive unavailable');
    await new Promise(resolve => { release = resolve; });
  }, {
    setIntervalFn: (callback, ms) => { tick = callback; assert.equal(ms, 300000); return 7; },
    clearIntervalFn: id => { assert.equal(id, 7); cleared = true; },
    onError: error => errors.push(error.message),
  });
  const first = tick();
  await tick();
  assert.equal(calls, 1);
  release(); await first;
  await tick();
  assert.deepEqual(errors, ['Drive unavailable']);
  const third = tick();
  assert.equal(calls, 3);
  stop();
  assert.equal(signal.aborted, true);
  assert.equal(cleared, true);
  release(); await third; await tick();
  assert.equal(calls, 3);
});
