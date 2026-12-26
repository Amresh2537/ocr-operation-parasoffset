import test from 'node:test';
import assert from 'node:assert/strict';
import { planManualDispatch, manualSummaryToken } from '../src/lib/dispatch-manual-summary.mjs';

const target = { id: 18957, jobNo: 1668, serialNumber: 3169, jobCardId: 1769, partyName: 'CBS PUBLISHERS', itemName: 'CLINICAL METHODS IN PEDIATRICS 6/E', qty: 7700,
  orders: [{ id: 2225, orderQty: 7700, pendingQty: 1400 }] };
const source = { voucherTypeName: 'GST SALE', voucherNumber: '2914/2026-27', challanNo: '2511', linkedDnNos: '',
  jobReference: '1668', serialReference: '3169', voucherDate: '2026-12-19', partyName: target.partyName, quantity: 1488, amount: 125587.2 };
const delivery = (id, qty, challan, dn) => ({ id, dispatchType: 'Delivery Note', jobCardNo: 1668, jobCardId: 1769, dispatchOrderId: 2225,
  itemName: target.itemName, partyName: target.partyName, challanNo: challan, dnNo: dn, invoiceNo: '', dispatchDate: '2026-12-18', dispatchQty: String(qty), effectiveQty: String(qty) });
const transactions = [delivery(1, 1500, '2430', 'POPL/1573/26-27'), delivery(2, 2400, '2439', 'POPL/1577/26-27'), delivery(3, 2400, '2450', 'POPL/1581/26-27')];
function input(patch = {}) {
  const s = patch.source || source;
  return { source: s, target, payloads: [{ challanNo: s.challanNo, dispatchQty: String(s.quantity), effectiveQty: String(s.quantity), dispatchType: s.linkedDnNos ? 'Only for Invoice' : 'Invoice',
    dispatchOrderId: 2225, jobCardNo: 1668, jobCardId: 1769, itemName: target.itemName, partyName: target.partyName, invoiceNo: s.voucherNumber }],
    transactions, balance: { dispatchedQty: 6300, pendingQty: 1400 }, rules: [], ...patch };
}

test('the CBS 1488 entry cannot silently exceed the real 1400 pending balance', () => {
  const { summary } = planManualDispatch(input());
  assert.equal(summary.canSubmit, false);
  assert.equal(summary.alreadyDispatched, 6300);
  assert.equal(summary.resultingDispatched, 7788);
  assert.equal(summary.excessQuantity, 88);
  assert.match(summary.issues.map(issue => issue.reason).join(' '), /cannot override/);
});

test('only a saved client tolerance can allow excess; summary exposes the extra 88 units', () => {
  const { summary } = planManualDispatch(input({ rules: [{ _id: 'cbs', version: 1, active: true, partyName: target.partyName, tolerancePercent: 2 }] }));
  assert.equal(summary.canSubmit, true);
  assert.equal(summary.allowedQuantity, 7854);
  assert.equal(summary.excessQuantity, 88);
});

test('an invoice discovers its matching saved DN even without a manually entered link and adds zero physical quantity', () => {
  const { summary, payloads } = planManualDispatch(input({ source: { ...source, voucherNumber: '2901/2026-27', challanNo: '2450', quantity: 2400 } }));
  assert.equal(summary.canSubmit, true);
  assert.equal(summary.mode, 'INVOICE_ONLY');
  assert.equal(summary.additionalPhysicalQuantity, 0);
  assert.equal(summary.resultingDispatched, 6300);
  assert.equal(summary.remainingQuantity, 1400);
  assert.equal(payloads[0].dispatchType, 'Only for Invoice');
  assert.equal(payloads[0].effectiveQty, '0');
  assert.deepEqual(payloads[0].linkedDnIds, [3]);
  assert.equal(payloads[0].linkedDnNos, 'POPL/1581/26-27');
});

test('a partial, conflicting or already invoiced delivery cannot be silently reused', () => {
  const s = { ...source, challanNo: '2450', quantity: 2400 };
  for (const patch of [
    { source: { ...s, quantity: 2399 } },
    { source: { ...s, linkedDnNos: 'POPL/UNKNOWN/26-27' } },
    { source: s, transactions: transactions.map(tx => tx.id === 3 ? { ...tx, invoiceNo: 'OTHER/2026-27' } : tx) },
    { source: s, transactions: [...transactions, { ...transactions[2], id: 4 }] , balance: { dispatchedQty: 8700 } },
  ]) assert.equal(planManualDispatch(input(patch)).summary.canSubmit, false);
});

test('invoice and DN records which both count physically are held for reconciliation', () => {
  const duplicate = { ...transactions[2], id: 4, dispatchType: 'Invoice', invoiceNo: '2901/2026-27', dnNo: '' };
  const plan = planManualDispatch(input({ source: { ...source, challanNo: '2450', quantity: 2400 }, transactions: [...transactions, duplicate], balance: { dispatchedQty: 8700 } }));
  assert.equal(plan.summary.canSubmit, false);
  assert.match(plan.summary.issues[0].reason, /counts both|Several ERP physical entries/);
});

test('a D/N arriving after its physical invoice links to the existing transaction and adds zero quantity', () => {
  const invoice = { ...transactions[2], dispatchType: 'Invoice', invoiceNo: '2901/2026-27', dnNo: '' };
  const plan = planManualDispatch(input({ source: { ...source, voucherTypeName: 'Delivery Challan', voucherNumber: 'POPL/1581/26-27', challanNo: '2450', quantity: 2400 },
    transactions: transactions.map(tx => tx.id === 3 ? invoice : tx) }));
  assert.equal(plan.summary.canSubmit, true);
  assert.equal(plan.summary.mode, 'LINK_DELIVERY');
  assert.equal(plan.summary.additionalPhysicalQuantity, 0);
  assert.equal(plan.existing.id, 3);
});

test('an existing invoice is recognized, while a DN invoice reference alone does not prove billing is saved', () => {
  const s = { ...source, challanNo: '2450', voucherNumber: '2901/2026-27', quantity: 2400 };
  const txs = transactions.map(tx => tx.id === 3 ? { ...tx, invoiceNo: s.voucherNumber } : tx);
  assert.equal(planManualDispatch(input({ source: s, transactions: txs })).summary.mode, 'INVOICE_ONLY');
  const invoice = { ...txs[2], id: 4, dispatchType: 'Only for Invoice', effectiveQty: '0' };
  assert.equal(planManualDispatch(input({ source: s, transactions: [...txs, invoice] })).summary.mode, 'ALREADY_RECORDED');
});

test('missing or inconsistent balance and negative/zero or invalid split quantities block saving', () => {
  for (const patch of [{ balance: { dispatchedQty: 6000 } }, { balance: {} }, { source: { ...source, quantity: 0 } },
    { payloads: [{ dispatchQty: '-1' }] }, { payloads: [{ dispatchQty: '1400' }] }])
    assert.equal(planManualDispatch(input(patch)).summary.canSubmit, false);
});

test('conflicting ERP balances are shown as unverified instead of authoritative zero dispatched totals', () => {
  const s = { ...source, voucherNumber: 'RECORDED/2026-27', challanNo: '2450', quantity: 2400 };
  const invoice = { ...transactions[2], dispatchType: 'Invoice', invoiceNo: s.voucherNumber, dnNo: '' };
  const plan = planManualDispatch(input({ source: s, transactions: [invoice], balance: { dispatchedQty: 0 } }));
  assert.equal(plan.summary.mode, 'ALREADY_RECORDED'); assert.equal(plan.summary.canSubmit, false);
  assert.equal(plan.summary.balanceVerified, false); assert.equal(plan.summary.balanceDispatchedQuantity, 0);
  assert.equal(plan.summary.historyDispatchedQuantity, 2400);
  assert.equal(plan.summary.alreadyDispatched, null); assert.equal(plan.summary.resultingDispatched, null); assert.equal(plan.summary.remainingQuantity, null);
});

test('confirmation snapshot is stable across new attempt metadata and changes when ledger, rule, draft, row or actor changes', () => {
  const x = input(), plan = planManualDispatch(x), line = { _id: 'line', version: 1 }, actor = { userId: 'reviewer' };
  const token = (l = line, s = x.source, p = plan, txs = x.transactions, balance = x.balance, rules = x.rules, who = actor) => manualSummaryToken(l, s, p, txs, balance, rules, who);
  assert.equal(token(), token(line, source, { ...plan, payloads: plan.payloads.map(payload => ({ ...payload, remarks: 'new attempt', createdBy: 'new time' })) }));
  for (const actual of [token({ ...line, version: 2 }), token(line, { ...source, quantity: 1400 }),
    token(line, source, plan, [...transactions, { ...transactions[0], id: 4 }]),
    token(line, source, plan, transactions, { dispatchedQty: 6301 }),
    token(line, source, plan, transactions, x.balance, [{ _id: 'r', version: 2 }]), token(line, source, plan, transactions, x.balance, [], { userId: 'other' })])
    assert.notEqual(actual, token());
});

test('an already recorded invoice cannot hide a conflicting printed DN link',()=>{
  const s={...source,quantity:2400,voucherNumber:'2901/2026-27',challanNo:'2450',linkedDnNos:'POPL/OTHER/26-27'};
  const invoice={...transactions[2],id:4,invoiceNo:s.voucherNumber,dispatchType:'Only for Invoice',effectiveQty:'0',linkedDnNos:transactions[2].dnNo};
  const plan=planManualDispatch(input({source:s,transactions:[...transactions,invoice]}));
  assert.equal(plan.summary.mode,'ALREADY_RECORDED');assert.equal(plan.summary.canSubmit,false);
  assert.equal(plan.summary.additionalPhysicalQuantity,0);
  assert.match(plan.summary.issues.map(issue=>issue.reason).join(' '),/links differ/);
});

test('decimal delivery allocations use the same quantity precision as ERP balance validation',()=>{
  const txs=[delivery(1,0.1,'A','DN/A'),delivery(2,0.2,'B','DN/B')];
  const s={...source,quantity:0.3,linkedDnNos:'DN/A, DN/B'};
  const plan=planManualDispatch(input({source:s,transactions:txs,balance:{dispatchedQty:0.3}}));
  assert.equal(plan.summary.canSubmit,true);
  assert.equal(plan.summary.additionalPhysicalQuantity,0);
});

test('repeated splits on one order are checked cumulatively against ledger evidence, even if pending is stale',()=>{
  const tx={...delivery(1,500,'OLD','DN/OLD'),dispatchOrderId:2225};
  const plan=planManualDispatch(input({source:{...source,quantity:1000},
    target:{...target,qty:7700,orders:[{id:2225,orderQty:1000,pendingQty:1000}]},
    payloads:[{dispatchOrderId:2225,dispatchQty:'500',effectiveQty:'500'},{dispatchOrderId:2225,dispatchQty:'500',effectiveQty:'500'}],
    transactions:[tx],balance:{dispatchedQty:500}}));
  assert.equal(plan.summary.canSubmit,false);
  assert.match(plan.summary.issues.map(issue=>issue.reason).join(' '),/projected 1500; allowed 1000/);
});
