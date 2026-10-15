import test from 'node:test';
import assert from 'node:assert/strict';
import { startPlateAutomation } from '../src/lib/plate-automation-client.mjs';

const flush = () => new Promise(resolve => setImmediate(resolve));
function harness({ processResults = ['idle'], failScan = false, aiReady = true } = {}) {
  const timers = new Map(), calls = [], statuses = [], errors = [], snapshots = [];
  let stopped = false;
  const stop = startPlateAutomation({ aiReady,
    timers: { setIntervalFn: (fn, ms) => { timers.set(ms, fn); return ms; }, clearIntervalFn: ms => timers.delete(ms) },
    call: async (url, options) => {
      assert.equal(stopped, false, 'No new requests after cleanup');
      const stage = options?.body ? JSON.parse(options.body).stage : 'refresh';
      calls.push({ url, stage });
      if (stage === 'scan') { if (failScan) throw Error('Drive unavailable'); return { stage, status: 'completed', added: 2 }; }
      if (stage === 'process') {
        const next = processResults.shift() || 'idle';
        if (typeof next === 'function') return next();
        if (next instanceof Error) throw next;
        return { stage, status: next };
      }
      return { imports: [], automation: { queued: 0 } };
    }, onSnapshot: snapshot => snapshots.push(snapshot), onStatus: status => statuses.push(status), onError: error => errors.push(error.message),
  });
  return { timers, calls, statuses, errors, snapshots, stop: () => { stopped = true; stop(); } };
}

test('Drive checks run immediately/every five minutes, extraction drains all new work, and cleanup stops timers', async () => {
  const h = harness({ processResults: ['completed', 'completed', 'idle'] });
  await flush(); await flush();
  assert.equal(h.calls.filter(call => call.stage === 'scan').length, 1);
  assert.equal(h.calls.filter(call => call.stage === 'process').length, 3);
  assert.equal(h.snapshots.length > 0, true);
  assert.deepEqual([...h.timers.keys()].sort((a, b) => a - b), [5000, 300000]);
  await h.timers.get(300000)(); await flush();
  assert.equal(h.calls.filter(call => call.stage === 'scan').length, 2);
  h.stop(); assert.equal(h.timers.size, 0);
});

test('AI disconnected still fetches PDFs but never requests extraction', async () => {
  const h = harness({ aiReady: false }); await flush(); await h.timers.get(5000)();
  assert.ok(h.calls.some(call => call.stage === 'scan'));
  assert.ok(!h.calls.some(call => call.stage === 'process'));
  h.stop();
});

test('slow extraction stays serialized across scan and queue ticks, cleanup never schedules another paid call', async () => {
  let release;
  const h = harness({ processResults: [() => new Promise(resolve => { release = resolve; })] });
  await flush(); await h.timers.get(5000)(); await h.timers.get(300000)();
  assert.equal(h.calls.filter(call => call.stage === 'process').length, 1);
  h.stop(); release({ status: 'completed', stage: 'process' }); await flush();
  assert.equal(h.calls.filter(call => call.stage === 'process').length, 1);
});

test('scan failures remain visible and do not stop queued extraction', async () => {
  const h = harness({ failScan: true, processResults: ['completed', 'idle'] }); await flush(); await flush();
  assert.ok(h.errors.includes('Drive unavailable'));
  assert.equal(h.calls.filter(call => call.stage === 'process').length, 2);
  h.stop();
});
