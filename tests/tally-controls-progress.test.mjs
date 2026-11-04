import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
const source = await readFile(new URL('../bridge/controls.js', import.meta.url), 'utf8');

test('control panel polls live counts and elapsed time and distinguishes a timeout from success', async () => {
  let state = { running: false, bridgeVersion: '1.0.8' }, poll, panel;
  const actions = { append() {} };
  runInNewContext(source, {
    document: {
      querySelector: selector => selector === '#settings .actions' ? actions : { after(element) { panel = element; } },
      createElement: () => ({ className: '', textContent: '', setAttribute() {}, addEventListener() {} }),
    },
    call: async path => { assert.equal(path, '/api/status'); if (state instanceof Error) throw state; return state; },
    setInterval: (callback, interval) => { assert.equal(interval, 1500); poll = callback; },
    AbortSignal,
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(panel.className, 'message show');
  assert.match(panel.textContent, /Bridge 1.0.8 ready.*maximum 20 vouchers/);
  state = { running: true, startedAt: '2026-11-04T10:00:00Z', bridgeVersion: '1.0.8', stage: 'details', message: 'Tally detail batch 2 (20 vouchers)', elapsedSeconds: 42, fetched: 20, uploaded: 20, bytes: 4096 };
  await poll();
  assert.match(panel.textContent, /Bridge 1.0.8.*Sync running.*42s elapsed/);
  assert.match(panel.textContent, /detail batch 2/);
  assert.match(panel.textContent, /20 vouchers fetched.*20 acknowledged.*4 KB downloaded/);
  state = { ...state, running: false, stage: 'failed', message: 'Lightweight voucher index: Tally did not respond within 300 seconds' };
  await poll();
  assert.equal(panel.className, 'message show error');
  assert.match(panel.textContent, /Lightweight voucher index.*300 seconds/);
  state = new Error('local bridge disconnected');
  await poll();
  assert.match(panel.textContent, /progress is currently unknown/);
  assert.equal(panel.className, 'message show error');
});
