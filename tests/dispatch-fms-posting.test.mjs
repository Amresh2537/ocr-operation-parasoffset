import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDispatchRules, fmsDispatchAllocation } from '../src/lib/dispatch-rules.mjs';
import { fmsPostingCapacity, postingPartyMatches, withPostingOrderLocks } from '../src/lib/dispatch-posting-rules.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

const entry = { id: 16325, jobNo: 1271, serialNumber: 2511, jobCardId: 1372, date: '03/10/2026',
  partyName: 'SANSON PROMO INNOVATIONS LLP', itemName: 'ZOO ANIMAL BOOKLET LOT NO. S2610409 (ELEPHANT)', qty: '12000', poNumber: 'PL139-000102' };
const source = { voucherTypeName: 'GST SALE', voucherNumber: '2269/2026-27', voucherDate: '2026-10-21',
  jobReference: '1271', serialReference: '2511', quantity: 5600, unit: 'pcs', challanNo: '2000',
  partyName: 'SANSON PROMO INNOVATIONS LLP (PL-139)', itemName: 'PRINTED BOOKS', description: `${entry.itemName}\n2CRTNX2800` };

const roliFms = { id: 16987, jobNo: 757, serialNumber: 1694, date: '31/07/2026',
  partyName: 'ROLI BOOKS (P)LTD.', itemName: 'INDIA FIVE SENSES', qty: '1500', jobCardId: 814 };
const roliSource = { ...source, voucherNumber: '1876/2026-27', voucherDate: '2026-09-30', jobReference: '757',
  serialReference: '1694', partyName: 'Roli Books Private Limited', description: 'INDIA FIVE SENSES 126 CRTN X 12 + 1 CRTN X 4 S.No 1694 JOB -757',
  quantity: 1512, challanNo: '1137', linkedDnNos: 'POPL/1015/26-27' };

test('Roli legal-name abbreviations match the exact FMS item without dropping buyer initials or location', () => {
  assert.ok(postingPartyMatches(roliSource.partyName, roliFms.partyName));
  assert.ok(fmsDispatchAllocation(roliSource, [roliFms]));
  assert.equal(postingPartyMatches('ROLI P BOOKS LTD.', roliFms.partyName), false);
  assert.equal(postingPartyMatches('ROLI BOOKS DELHI LTD.', roliFms.partyName), false);
  assert.equal(fmsDispatchAllocation({ ...roliSource, partyName: 'Another Publisher Private Limited' }, [roliFms]).partyName, roliFms.partyName);
});

test('wrong-product existing invoice becomes a precise conflict, never a new dispatch or recorded match', () => {
  const transaction = { id: 3088, invoiceNo: '1876/2026-27', jobCardNo: 757, jobCardId: 808,
    partyName: 'ROLI BOOKS PRIVATE LIMITED', itemName: 'CHITHIRAI THIRUVIZHA (TAMIL)', dispatchQty: 1512,
    effectiveQty: 1512, dispatchType: 'Invoice', challanNo: '290', dispatchDate: '2026-06-08' };
  const result = evaluateDispatchRules({ source: roliSource, jobEntries: [roliFms], transactions: [transaction] });
  assert.equal(result.outcome, 'REVIEW_REQUIRED');
  assert.equal(result.ruleResult, 'existing_invoice_identity_conflict');
  assert.deepEqual(result.payloads, []);
  assert.match(result.flags[0].reason, /3088.*Source product INDIA FIVE SENSES; ERP product CHITHIRAI/);
  assert.match(result.flags[0].reason, /814; ERP job card ID 808/);
  assert.match(result.flags[0].reason, /1137; ERP challan 290/);
  assert.throws(() => fmsPostingCapacity(roliSource, fmsDispatchAllocation(roliSource, [roliFms])._fmsAllocation, 1512, [], []), /1500/);
  // The same invoice may legitimately contain other products with equal quantities.
  const multi = evaluateDispatchRules({ source: { ...roliSource, quantity: 1500, linkedDnNos: '' }, jobEntries: [roliFms],
    transactions: [{ ...transaction, dispatchQty: 1500 }, { ...transaction, id: 3089, dispatchQty: 1500,
      jobCardId: 814, itemName: 'INDIA FIVE SENSES', challanNo: '1137' }] });
  assert.notEqual(multi.ruleResult, 'existing_invoice_identity_conflict');
});

test('a corrected JC and verified FMS item produce a dispatch without an order or changed source references', () => {
  const original = { ...source, jobReference: '1217' };
  const result = evaluateDispatchRules({ source: original, jobEntries: [entry], orders: [], overrides: { values: { jobCardNo: '1271' } } });
  assert.equal(result.outcome, 'READY_TO_POST');
  assert.equal(result.ruleResult, 'verified_fms_without_dispatch_order');
  assert.ok(!result.flags.some(flag => flag.code === 'missing_dispatch_order'));
  const payload = result.payloads[0];
  assert.equal(payload.dispatchOrderId, undefined);
  assert.equal(payload.jobCardNo, 1271);
  assert.equal(payload.jobCardId, 1372);
  assert.equal(payload.dispatchQty, '5600');
  assert.equal(payload.orderQty, '12000');
  assert.equal(payload.partyName, entry.partyName);
  assert.equal(original.jobReference, '1217');
});

test('FMS matching rejects wrong identities, ambiguous items, calendar years and conflicting order allocations', () => {
  for (const change of [{ serialNumber: 2512 }, { jobNo: 1272 },
    { date: '03/10/2025' }, { qty: 'unknown' }, { jobCardId: null }]) assert.equal(fmsDispatchAllocation(source, [{ ...entry, ...change }]), null);
  assert.equal(fmsDispatchAllocation(source, [entry, { ...entry, id: 16326 }]), null);
  const conflicting = { id: 99, jobCardNo: 1271, jobCardId: 1372, itemName: entry.itemName, partyName: entry.partyName, orderQty: 3000 };
  assert.equal(fmsDispatchAllocation(source, [entry], [conflicting]), null);
  assert.equal(fmsDispatchAllocation({ ...source, description: 'BOOK 10' }, [{ ...entry, itemName: 'BOOK 1' }]).itemName, 'BOOK 1');
});

test('FY/JC/S.No selects ERP product and code despite different Tally labels', () => {
  const coded = { ...entry, itemCode: '12004963' };
  assert.ok(fmsDispatchAllocation({ ...source, description: 'Different title formatting\nitem code:- 12004963' }, [coded]));
  assert.equal(fmsDispatchAllocation({ ...source, itemCode: 'WRONG' }, [coded]).itemCode, coded.itemCode);
});

test('unique Prachi JC/S.No matches a title without its ERP retail price and still holds excess quantity', () => {
  for (const [serial, title, price] of [[2965, 'NURSERY MY FIRST BOOK OF ALPHABET', 300],
    [2964, 'NURSERY MY FIRST BOOK OF ART & CRAFT', 200]]) {
    const printed = { ...source, voucherTypeName: 'Delivery Challan', voucherNumber: 'POPL/1443/26-27',
      voucherDate: '2026-11-27', jobReference: '1552', serialReference: String(serial), quantity: 10477,
      partyName: 'PRACHI (INDIA) PRIVATE LIMITED(DELHI)', description: `${title}\nISBN:- 9788197584381\nS.No ${serial}, JOB:- 1552` };
    const fms = { ...entry, id: serial, jobNo: 1552, serialNumber: serial, jobCardId: 1653,
      date: '07/11/2026', partyName: 'PRACHI (INDIA) PRIVATE LIMITED', itemName: `${title} (MRP. ${price})`, qty: '10400' };
    const allocation = fmsDispatchAllocation(printed, [fms]);
    assert.equal(allocation.itemName, fms.itemName);
    const result = evaluateDispatchRules({ source: printed, jobEntries: [fms] });
    assert.equal(result.ruleResult, 'verified_fms_without_dispatch_order');
    assert.equal(result.outcome, 'REVIEW_REQUIRED');
    assert.ok(result.flags.some(flag => flag.code === 'qty_exceeds_order' && flag.severity === 'block'));
    assert.ok(!result.flags.some(flag => flag.code === 'missing_dispatch_order'));
    assert.equal(fmsDispatchAllocation(printed, [fms, { ...fms, id: serial + 10 }]), null);
    assert.equal(fmsDispatchAllocation({ ...printed, partyName: 'ANOTHER BUYER' }, [fms]).partyName, fms.partyName);
    assert.equal(fmsDispatchAllocation({ ...printed, serialReference: '9999', description: title }, [fms]), null);
    assert.equal(fmsDispatchAllocation({ ...printed, description: 'NURSERY A DIFFERENT BOOK' }, [fms]).itemName, fms.itemName);
  }
});

test('FMS capacity counts physical history, excludes billing-only quantities and rejects unknown allocations', () => {
  const fms = fmsDispatchAllocation(source, [entry])._fmsAllocation;
  const tx = { id: 1, jobCardNo: 1271, jobCardId: 1372, itemName: entry.itemName, partyName: entry.partyName,
    dispatchType: 'Delivery Note', dispatchQty: 4000, effectiveQty: 4000 };
  const audit = fmsPostingCapacity(source, fms, 5600, [], [tx,
    { ...tx, id: 2, dispatchType: 'Only for Invoice', effectiveQty: 0 },
    { ...tx, id: 3, jobCardId: 999, effectiveQty: 10000 }, { ...tx, id: 4, partyName: 'ANOTHER BUYER' }]);
  assert.equal(audit.dispatchedQty, 4000);
  assert.equal(audit.projectedQty, 9600);
  assert.throws(() => fmsPostingCapacity(source, fms, 5600, [], [{ ...tx, dispatchQty: 7000, effectiveQty: 7000 }]), /projected 12600/);
  assert.throws(() => fmsPostingCapacity(source, { ...fms, sharedProduct: true }, 5600, [], [tx]), /cannot be allocated/);
});

test('order-backed and FMS-backed writes of the same product share a capacity lock', async () => {
  const db = memorySaveDb(), payload = evaluateDispatchRules({ source, jobEntries: [entry] }).payloads[0];
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; }), ready = new Promise(resolve => { entered = resolve; });
  const first = withPostingOrderLocks(db, 'paras', [payload], async () => { entered(); await gate; });
  await ready;
  try { await assert.rejects(withPostingOrderLocks(db, 'paras', [{ ...payload, dispatchOrderId: 99, itemName: payload.itemName.replace(/[().]/g, ' ') }], async () => assert.fail('Must not overlap')), /Another dispatch/); }
  finally { release(); await first; }
  assert.equal(db.state.dispatch_order_locks.length, 0);
});

test('ERP transport sends only the native dispatch fields, without an order ID, private evidence or order creation', async t => {
  const previous = Object.fromEntries(['DISPATCH_WRITE_ENABLED', 'ERP_AUTH_SERVICE_KEY', 'ERP_DISPATCH_WRITE_MODE'].map(key => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  process.env.DISPATCH_WRITE_ENABLED = 'true'; process.env.ERP_AUTH_SERVICE_KEY = 'test'; process.env.ERP_DISPATCH_WRITE_MODE = 'legacy-batch';
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => { calls.push({ path: new URL(url).pathname, body: JSON.parse(options.body) }); return Response.json({ ok: true }); });
  const client = await applicationModule('src/lib/dispatch-erp-client.js', {}, new Set());
  await client.recordDispatchPayloads(evaluateDispatchRules({ source, jobEntries: [entry] }).payloads);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/dispatch/record');
  const payload = calls[0].body.entries[0];
  assert.equal(payload.dispatchOrderId, undefined);
  assert.equal(payload._fmsAllocation, undefined);
  assert.equal(payload.jobCardId, 1372);
  assert.equal(payload.dispatchQty, '5600');
});

// Actual challan that was held despite correct JC/S.No and a unique FY item.
test('POPL/1551 uses FY 2026-27 / JC 1634 / S.No 3125 without customer or product label matching', () => {
  const printed = { ...source, voucherTypeName: 'Delivery Challan', voucherNumber: 'POPL/1551/26-27',
    voucherDate: '2026-12-12', jobReference: '1634', serialReference: '3125', quantity: 3060,
    partyName: 'Tally customer label', itemName: 'Empty Harry Poter Box SBBX- B024',
    description: 'ITEM NO :- SB_BX_B024\nWITH BUTTER PAPER\n1CRTNX3060 = 3060\nS.No 3125, JOB:- 1634' };
  const fms = { ...entry, id: 18414, jobNo: 1634, serialNumber: 3125, date: '24/11/2026',
    jobCardId: 1735, partyName: 'LAST 3 FEET MARKETING SOLUTIONS PVT. LTD', itemName: 'SWISS BEAUTY- HARRY POTTER', qty: '7500' };
  const before = structuredClone(printed);
  const result = evaluateDispatchRules({ source: printed, jobEntries: [fms, { ...fms, id: 1, date: '24/11/2025' }] });
  assert.equal(result.outcome, 'READY_TO_POST');
  assert.equal(result.payloads[0].partyName, fms.partyName);
  assert.equal(result.payloads[0].itemName, fms.itemName);
  assert.equal(result.payloads[0].dispatchQty, '3060');
  assert.deepEqual(printed, before);
  const order = { id: 77, jobCardNo: 1634, jobCardId: 1735, partyName: fms.partyName, itemName: fms.itemName, orderQty: 7500, pendingQty: 7500 };
  const ordered = evaluateDispatchRules({ source: printed, jobEntries: [fms], orders: [order] });
  assert.equal(ordered.outcome, 'READY_TO_POST');
  assert.equal(ordered.payloads[0].dispatchOrderId, 77);
  assert.equal(ordered.payloads[0].partyName, fms.partyName);
  assert.equal(fmsDispatchAllocation(printed, [{ ...fms, date: '24/11/2025' }]), null);
  assert.equal(fmsDispatchAllocation(printed, [fms, { ...fms, id: 2 }]), null);
  assert.equal(fmsDispatchAllocation(printed, [{ ...fms, jobNo: 1635 }]), null);
  assert.equal(fmsDispatchAllocation(printed, [{ ...fms, serialNumber: 3126 }]), null);
  // A JOB-only order must not bypass a wrong fiscal year or duplicate S.No.
  for (const jobEntries of [[{ ...fms, date: '24/11/2025' }], [fms, { ...fms, id: 2 }]]) {
    const held = evaluateDispatchRules({ source: printed, jobEntries, orders: [order] });
    assert.equal(held.outcome, 'REVIEW_REQUIRED');
    assert.deepEqual(held.payloads, []);
  }
});
