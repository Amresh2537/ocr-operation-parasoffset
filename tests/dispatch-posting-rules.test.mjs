import test from 'node:test';
import assert from 'node:assert/strict';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { listPostingRules, setPostingRule, postingCapacity, withPostingOrderLocks } from '../src/lib/dispatch-posting-rules.mjs';

const partyName = 'Penguin Random House India Pvt. Ltd.';
const order = { id: 42, jobCardNo: 1310, itemName: 'Penguin Book', partyName, orderQty: '3000', pendingQty: '3000' };
test('Penguin 5% and Surbhi 10% are cumulative order limits with exact boundary errors', async () => {
  const rules = await listPostingRules(memorySaveDb(), { companyKey: 'paras' });
  assert.equal(postingCapacity({ partyName }, order, 3005, rules).isAdhoc, true);
  assert.equal(postingCapacity({ partyName }, { ...order, pendingQty: '5' }, 155, rules).projectedQty, 3150);
  assert.throws(() => postingCapacity({ partyName }, { ...order, pendingQty: '5' }, 156, rules), /ordered 3000, dispatched 2995, requested 156.*allowed 3150/);
  const surbhi = { ...order, partyName: 'Surbhi Agencies', pendingQty: '0' };
  assert.equal(postingCapacity(surbhi, surbhi, 300, rules).projectedQty, 3300);
  assert.throws(() => postingCapacity(surbhi, surbhi, 301, rules), /allowed 3300/);
  assert.throws(() => postingCapacity({ partyName: 'Other buyer' }, order, 1, rules), /Wrong party/);
});
test('fresh ledger and pending evidence use the larger cumulative quantity and never count invoice-only quantity', async () => {
  const rules = await listPostingRules(memorySaveDb(), { companyKey: 'paras' });
  const tx = { id: 1, dispatchOrderId: 42, dispatchQty: '3100', effectiveQty: '3100', dispatchType: 'Invoice' };
  const audit = postingCapacity({ partyName }, order, 50, rules, [tx, { ...tx, id: 2, dispatchType: 'Only for Invoice', dispatchQty: '3000', effectiveQty: '0' }]);
  assert.equal(audit.dispatchedQty, 3100);
  assert.equal(audit.projectedQty, 3150);
  assert.throws(() => postingCapacity({ partyName }, order, 51, rules, [tx]), /dispatched 3100/);
  assert.throws(() => postingCapacity({ partyName }, order, 1, rules, [tx, tx]), /repeated/);
});
test('rule updates are version checked, immediately effective, audited and can disable built-in allowances', async () => {
  const db = memorySaveDb();
  const old = (await listPostingRules(db, { companyKey: 'paras' }))[0];
  const changed = await setPostingRule(db, { companyKey: 'paras', partyName, tolerancePercent: 7, active: true, version: old.version, note: 'New client approval' }, { userId: 'admin' });
  assert.equal(changed.version, 2);
  assert.equal(changed.history[0].before.tolerancePercent, 5);
  assert.equal(postingCapacity({ partyName }, order, 3210, await listPostingRules(db, { companyKey: 'paras' })).limitQty, 3210);
  await assert.rejects(setPostingRule(db, { companyKey: 'paras', partyName, tolerancePercent: 9, active: true, version: 1, note: 'Stale' }, {}), /changed/);
  await setPostingRule(db, { companyKey: 'paras', partyName, tolerancePercent: 7, active: false, version: 2, note: 'Withdraw approval' }, {});
  assert.throws(() => postingCapacity({ partyName }, order, 3005, []), /allowed 3000/);
  assert.equal((await listPostingRules(db, { companyKey: 'paras' })).some(rule => rule.partyName === partyName), false);
});
test('concurrent different vouchers cannot both reserve the same order capacity', async () => {
  const db = memorySaveDb();
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { entered = resolve; });
  const payloads = [{ dispatchOrderId: 42, dispatchType: 'Invoice' }];
  const first = withPostingOrderLocks(db, 'paras', payloads, async () => { entered(); await gate; });
  await ready;
  try { await assert.rejects(withPostingOrderLocks(db, 'paras', payloads, async () => assert.fail('Cannot enter')), /Another dispatch/); }
  finally { release(); await first; }
  assert.equal(db.state.dispatch_order_locks.length, 0);
});
