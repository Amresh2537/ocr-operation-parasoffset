import test from 'node:test';
import assert from 'node:assert/strict';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { listPostingRules, setPostingRule, postingCapacity, fmsPostingCapacity, withPostingOrderLocks } from '../src/lib/dispatch-posting-rules.mjs';

const partyName = 'Penguin Random House India Pvt. Ltd.';
const order = { id: 42, jobCardNo: 1310, itemName: 'Penguin Book', partyName, orderQty: '3000', pendingQty: '3000' };
test('zero effective physical history blocks more dispatch even with an excess approval; invoice-only zeros are excluded', () => {
  const tx = { id: 3538, dispatchOrderId: 42, jobCardNo: 1310, itemName: order.itemName, partyName,
    dispatchType: 'Delivery Note', dispatchQty: '1008', effectiveQty: '0' };
  for (const approval of [{}, { confirmQuantityException: true }]) {
    assert.throws(() => postingCapacity({ partyName }, order, 10, [], [tx], approval), /Correct the existing ERP entry/);
    assert.throws(() => fmsPostingCapacity({ partyName }, { id: 1, jobNo: 1310, qty: 3000, itemName: order.itemName, partyName }, 10, [], [tx], approval), /Correct the existing ERP entry/);
  }
  assert.equal(postingCapacity({ partyName }, order, 10, [], [{ ...tx, dispatchType: 'Only for Invoice' }]).dispatchedQty, 0);
});
test('invoice 2654 manual approval accepts 26400 against 23704 pending and retains capacity evidence', () => {
  const selected = { ...order, id: 1833, orderQty: '30000', pendingQty: '23704' };
  const approval = { confirmQuantityException: true };
  assert.throws(() => postingCapacity({ partyName }, selected, 26400, []), /allowed 30000/);
  const audit = postingCapacity({ partyName }, selected, 26400, [], [], approval);
  assert.equal(audit.requestedQty, 26400);
  assert.equal(audit.projectedQty, 32696);
  assert.equal(audit.limitQty, 30000);
  assert.equal(audit.manualQuantityException, true);
  assert.equal(audit.isAdhoc, true);
  assert.throws(() => postingCapacity({ partyName: 'Other buyer' }, selected, 26400, [], [], approval), /Wrong party/);
  assert.throws(() => postingCapacity({ partyName }, { ...selected, pendingQty: null }, 26400, [], [], approval), /cannot be verified/);
  const tx = { id: 1, dispatchOrderId: 1833, effectiveQty: 6296 };
  assert.throws(() => postingCapacity({ partyName }, selected, 26400, [], [tx, tx], approval), /repeated/);
  const fms = { id: 1, jobNo: 1310, qty: 30000, itemName: order.itemName, partyName };
  const ledger = [{ id: 1, jobCardNo: 1310, itemName: order.itemName, partyName, effectiveQty: 6296 }];
  assert.throws(() => fmsPostingCapacity({ partyName }, fms, 26400, [], ledger), /allowed 30000/);
  assert.equal(fmsPostingCapacity({ partyName }, fms, 26400, [], ledger, approval).manualQuantityException, true);
});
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
