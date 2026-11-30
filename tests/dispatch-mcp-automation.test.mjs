import test from 'node:test';
import assert from 'node:assert/strict';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { dispatchAutomationStatus, setDispatchAutomation, processMcpPending } from '../src/lib/dispatch-mcp-automation.mjs';

const env = { TALLY_COMPANY_NAME: 'PARAS', DISPATCH_WRITE_ENABLED: 'true' };
const actor = { type: 'mcp', userId: '7', connectionId: 'cloud' };
const input = { companyKey: 'paras', enabled: true, version: 0, note: 'Enable company automatic processing' };

test('cloud automation resumes a legacy paused policy, audits it and rejects stale commands', async () => {
  const db = memorySaveDb({ dispatch_settings: [{ _id: 'received-automation', enabled: false, companyKey: 'paras', generation: 'old' }] });
  const result = await setDispatchAutomation(db, input, actor, env);
  assert.equal(result.enabled, true);
  assert.equal(result.version, 1);
  const policy = db.state.dispatch_settings[0];
  assert.notEqual(policy.generation, 'old');
  assert.equal(policy.sourceReviewAuthorized, true);
  assert.equal(policy.history[0].actor.connectionId, 'cloud');
  await assert.rejects(setDispatchAutomation(db, input, actor, env), /changed/);
  await setDispatchAutomation(db, { ...input, enabled: false, version: 1 }, actor, { ...env, DISPATCH_WRITE_ENABLED: 'false' });
  assert.equal(policy.enabled, false, 'Stopping remains available with writes disabled');
});

test('cloud cannot bypass the server write switch, company identity or authenticated actor', async () => {
  const db = memorySaveDb();
  await assert.rejects(setDispatchAutomation(db, input, actor, { ...env, DISPATCH_WRITE_ENABLED: 'false' }), /writes are disabled/);
  await assert.rejects(setDispatchAutomation(db, { ...input, companyKey: 'another' }, actor, env), /exact configured company/);
  await assert.rejects(setDispatchAutomation(db, input, {}, env), /authenticated/);
  assert.equal(db.state.dispatch_settings, undefined);
});

test('status distinguishes enabled authorization from a stale or stopped worker', async () => {
  const db = memorySaveDb({ dispatch_settings: [
    { _id: 'received-automation', enabled: true, companyKey: 'paras', version: 2 },
    { _id: 'automatic-worker', companyKey: 'paras', status: 'IDLE', heartbeatAt: new Date(0) },
  ] });
  const status = await dispatchAutomationStatus(db, env);
  assert.equal(status.enabled, true);
  assert.equal(status.worker.active, false);
  assert.equal(status.worker.status, 'OFFLINE');
});

test('customer cloud commands use a resumable exact-buyer voucher queue while company processing stays paused', async () => {
  const db = memorySaveDb({ dispatch_settings: [{ _id: 'received-automation', enabled: false }] });
  let starts = [], steps = 0;
  const services = {
    async startReceivedPush(_db, savedActor, options) {
      assert.equal(savedActor, actor);
      starts.push(options);
      return { runId: 'run', status: 'RUNNING' };
    },
    async stepReceivedPush(_db, runId, key) {
      assert.equal(runId, 'run'); assert.equal(key, starts.at(-1).key);
      steps++;
      return { runId, status: 'RUNNING', totals: { posted: 1, held: 1 }, lastResult: { message: 'Missing order' } };
    },
  };
  const args = { companyKey: 'paras', buyer: 'SURBHI AGENCIES (Delhi)', maxVouchers: 2 };
  const result = await processMcpPending(db, args, actor, services, env);
  assert.equal(steps, 2);
  assert.equal(result.morePending, true);
  assert.equal(result.run.totals.held, 1);
  assert.equal(db.state.dispatch_settings[0].enabled, false);
  const regex = new RegExp(starts[0].scope.partyName.$regex, 'i');
  assert.ok(regex.test(args.buyer));
  assert.ok(!regex.test(`Other ${args.buyer}`));
  assert.ok(!regex.test('SURBHI AGENCIES Delhi'));
  await processMcpPending(db, { ...args, buyer: args.buyer.toLowerCase() }, actor, services, env);
  assert.equal(starts[0].key, starts[1].key, 'Repeated cloud commands resume the same customer queue');
  await assert.rejects(processMcpPending(db, args, actor, services, { ...env, DISPATCH_WRITE_ENABLED: 'false' }), /writes are disabled/);
  await assert.rejects(processMcpPending(db, { ...args, companyKey: 'other' }, actor, services, env), /exact configured company/);
});

test('concurrent voucher claims return busy rather than replaying an uncertain write', async () => {
  const result = await processMcpPending({}, { companyKey: 'paras', buyer: 'SURBHI AGENCIES', maxVouchers: 3 }, actor, {
    startReceivedPush: async () => ({ runId: 'run', status: 'RUNNING' }),
    stepReceivedPush: async () => { throw Object.assign(Error('Already processing'), { status: 409 }); },
  }, env);
  assert.equal(result.busy, true);
  assert.equal(result.message, 'Already processing');
});
