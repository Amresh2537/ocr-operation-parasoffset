import test from 'node:test';
import assert from 'node:assert/strict';
import { startDispatchWorkerLoop } from '../src/lib/dispatch-worker-loop.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

function harness(options) {
  const tasks = [], cancelled = [];
  const loop = startDispatchWorkerLoop({ ...options,
    schedule: (fn, delay) => { const task = { fn, delay }; tasks.push(task); return task; },
    cancel: task => cancelled.push(task),
  });
  return { loop, tasks, cancelled };
}

test('resident worker continues after a batch without page or bridge requests and never overlaps batches', async () => {
  let finish, calls = 0;
  const h = harness({ enabled: () => true, run: () => { calls++; return new Promise(resolve => { finish = resolve; }); } });
  assert.equal(h.tasks[0].delay, 5000);
  const pending = h.tasks[0].fn();
  assert.equal(calls, 1);
  assert.equal(h.tasks.length, 1, 'no follow-up until the current batch settles');
  finish(); await pending;
  assert.equal(h.tasks[1].delay, 30000);
  const next = h.tasks[1].fn();
  assert.equal(calls, 2);
  h.loop.stop(); finish(); await next;
  assert.equal(h.tasks.length, 2, 'stopping during work prevents future batches');
});

test('disabled writes skip work, enabling resumes, and transient errors do not kill the loop', async () => {
  let enabled = false, calls = 0;
  const errors = [];
  const h = harness({ enabled: () => enabled, run: async () => { calls++; throw new Error('offline'); }, onError: error => errors.push(error.message) });
  await h.tasks[0].fn();
  assert.equal(calls, 0);
  enabled = true; await h.tasks[1].fn();
  assert.equal(calls, 1); assert.deepEqual(errors, ['offline']);
  assert.equal(h.tasks.length, 3);
  h.loop.stop(); await h.tasks[2].fn();
  assert.equal(calls, 1);
});

test('server starts one resident loop, respects configuration, and leaves Vercel to its scheduler', async t => {
  const names = ['VERCEL', 'NEXT_PHASE', 'DISPATCH_ENABLED', 'TALLY_COMPANY_NAME'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  t.after(() => {
    delete globalThis.__parasDispatchServerWorker;
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  });
  delete process.env.VERCEL; delete process.env.NEXT_PHASE;
  process.env.DISPATCH_ENABLED = 'true'; process.env.TALLY_COMPANY_NAME = 'PARAS';
  let loops = 0, writes = true, options, calls = 0;
  const db = {};
  const worker = await applicationModule('src/lib/dispatch-server-worker.js', {
    database: async settings => { assert.deepEqual(settings, { ensureIndexes: false }); return db; },
    dispatchWritesEnabled: () => writes,
    runHostedDispatchWorkers: async value => { assert.equal(value, db); calls++; },
    startDispatchWorkerLoop: value => { loops++; options = value; return {}; },
  }, new Set(['src/lib/mongodb.js', 'src/lib/dispatch-erp-client.js', 'src/lib/dispatch-received-push.js', 'src/lib/dispatch-worker-loop.mjs']));
  process.env.VERCEL = '1'; worker.startDispatchServerWorker(); assert.equal(loops, 0);
  delete process.env.VERCEL;
  process.env.NEXT_PHASE = 'phase-production-build'; worker.startDispatchServerWorker(); assert.equal(loops, 0);
  delete process.env.NEXT_PHASE;
  worker.startDispatchServerWorker(); worker.startDispatchServerWorker();
  assert.equal(loops, 1); assert.equal(options.enabled(), true);
  writes = false; assert.equal(options.enabled(), false);
  writes = true; delete process.env.TALLY_COMPANY_NAME; assert.equal(options.enabled(), false);
  process.env.TALLY_COMPANY_NAME = 'PARAS'; process.env.DISPATCH_ENABLED = 'false'; assert.equal(options.enabled(), false);
  process.env.DISPATCH_ENABLED = 'true'; await options.run(); assert.equal(calls, 1);
});
