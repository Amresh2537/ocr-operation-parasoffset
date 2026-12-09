import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { planInvoiceBilling, invoiceBillingSourceKey } from '../src/lib/dispatch-invoice-billing.mjs';
import { isDispatchServiceCharge } from '../src/lib/dispatch-charge-kind.mjs';

const app = await applicationModule('src/lib/dispatch-invoice-operations.js', {}, new Set());
const actor = { type: 'user', userId: 'reviewer' };
function fixture() {
  const base = { companyKey: 'paras', voucherGuid: 'v2793', voucherNumber: '2793/2026-27', voucherDate: '2026-12-09',
    voucherTypeName: 'GST SALE', partyName: 'VEE PEE CREATIONS PVT LTD', sourcePresent: true,
    processingState: 'REVIEW_REQUIRED', version: 1, attemptId: null, erpTransactionId: null, linkedDnNos: '' };
  const rows = [
    { itemName: 'PRINTING CHARGES FOR :- JOB WORK', description: 'VPKO8551', jobReference: '1579', serialReference: '3023', quantity: 5000, amount: '1900', rate: 0.38 },
    { itemName: 'PRINTING CHARGES FOR :- JOB WORK', description: 'VPKO6191', jobReference: '1733', serialReference: '3283', quantity: 4000, amount: '1520', rate: 0.38 },
    { itemName: 'GRANING CHARGES', quantity: 5000, amount: '700', rate: 0.14 },
    { itemName: 'GRANING CHARGES', quantity: 4000, amount: '560', rate: 0.14 },
    { itemName: 'Bundle', quantity: 21, amount: '126', rate: 6 },
  ].map((row, index) => ({ ...base, ...row, _id: new ObjectId(), sourceLineIndex: index,
    sourceFingerprint: `source-${index}`, quantityRole: index < 2 ? 'physical_item' : 'charge_only' }));
  const db = memorySaveDb({ dispatch_lines: rows, dispatch_documents: [{ _id: new ObjectId(), companyKey: base.companyKey,
    voucherGuid: base.voucherGuid, documentState: 'RECEIVED', lines: rows.map(row => ({ itemName: row.itemName, quantity: row.quantity })) }] });
  db.client = { startSession: () => ({ withTransaction: work => work(), endSession: async () => {} }) };
  return { db, rows };
}
function allocations(rows) {
  const share = (index, amount) => ({ lineId: String(rows[index]._id), amount });
  return [
    { chargeId: String(rows[2]._id), shares: [share(0, '700')] },
    { chargeId: String(rows[3]._id), shares: [share(1, '560')] },
    { chargeId: String(rows[4]._id), shares: [share(0, '70.00'), share(1, '56.00')] },
  ];
}

test('bill 2793 explicitly allocates shared charges, counts only 9000 goods, and preserves 4806 value', async () => {
  const { db, rows } = fixture();
  const before = rows.map(row => ({ quantity: row.quantity, amount: row.amount }));
  const initial = await app.getInvoiceOperations(db, String(rows[0]._id));
  assert.equal(initial.editable, true);
  assert.match(initial.issue, /multiple invoice products/);
  assert.equal(initial.items.length, 2); assert.equal(initial.charges.length, 3);
  const saved = await app.saveInvoiceOperations(db, String(rows[0]._id), { token: initial.token, allocations: allocations(rows) }, actor);
  assert.deepEqual(saved, { saved: true, erpWrites: 0, primaryLineId: String(rows[0]._id) });
  const after = await app.getInvoiceOperations(db, String(rows[0]._id));
  assert.deepEqual(after.items.map(item => item.billing.jobValue), ['2670.00', '2136.00']);
  assert.equal(after.items.reduce((sum, item) => sum + item.billing.additionalPhysicalQuantity, 0), 9000);
  assert.equal(after.items.reduce((sum, item) => sum + Number(item.billing.jobValue), 0), 4806);
  assert.deepEqual(db.state.dispatch_lines.map(row => ({ quantity: row.quantity, amount: row.amount })), before);
  assert.equal(db.state.dispatch_lines[4].billingIncludedInLineId, null);
  assert.equal(db.state.dispatch_lines[4].billingAllocatedToLineIds.length, 2);
  assert.ok(db.state.dispatch_lines.every(row => row.billingAllocationHistory.length === 1));
  assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
});

test('manual allocations require exact source money and cannot silently drop, duplicate or redirect charges', async () => {
  for (const mutate of [
    input => input.allocations.pop(),
    input => { input.allocations[2].shares[1].amount = '55.99'; },
    input => { input.allocations[2].shares[0].amount = '70.001'; },
    input => { input.allocations[2].shares[0].amount = '-1'; },
    input => { input.allocations[2].shares[0].lineId = String(new ObjectId()); },
    input => { input.allocations[2].shares[1].lineId = input.allocations[2].shares[0].lineId; },
    input => { input.allocations[1].chargeId = input.allocations[0].chargeId; },
  ]) {
    const { db, rows } = fixture();
    const input = { token: (await app.getInvoiceOperations(db, String(rows[0]._id))).token, allocations: allocations(rows) };
    mutate(input);
    await assert.rejects(app.saveInvoiceOperations(db, String(rows[0]._id), input, actor));
    assert.ok(db.state.dispatch_lines.every(row => row.version === 1));
    assert.equal(db.state.dispatch_documents[0].writeLock, undefined);
  }
});

test('source edits, old tokens, conflicting printed JOBs, existing ERP writes, cancellation and active leases stop allocation', async () => {
  for (const mutate of [
    ({ rows }) => { rows[0].amount = '1901'; },
    ({ rows }) => { rows[0].quantityRole = 'charge_only'; },
    ({ rows }) => { rows[0].processingState = 'POSTED'; rows[0].erpTransactionId = 123; },
    ({ rows }) => { rows[0].attemptId = 'uncertain'; },
    ({ db }) => { db.state.dispatch_documents[0].isCancelled = true; },
    ({ db }) => { db.state.dispatch_documents[0].writeLock = { attemptId: 'other', expiresAt: new Date(Date.now() + 60000) }; },
  ]) {
    const f = fixture(), preview = await app.getInvoiceOperations(f.db, String(f.rows[0]._id));
    // memorySaveDb clones input documents; mutate its stored records.
    f.rows = f.db.state.dispatch_lines;
    mutate(f);
    await assert.rejects(app.saveInvoiceOperations(f.db, String(f.rows[0]._id), { token: preview.token, allocations: allocations(f.rows) }, actor));
  }
  const f = fixture(); f.db.state.dispatch_lines[2].jobReference = '9999';
  const preview = await app.getInvoiceOperations(f.db, String(f.rows[0]._id));
  await assert.rejects(app.saveInvoiceOperations(f.db, String(f.rows[0]._id), { token: preview.token, allocations: allocations(f.rows) }, actor), /different JOB/);
  await assert.rejects(app.saveInvoiceOperations(f.db, String(f.rows[0]._id), {}, {}), /Sign in/);
});

test('freshly changed target or charge evidence invalidates a previously saved explicit allocation', async () => {
  const f = fixture(), preview = await app.getInvoiceOperations(f.db, String(f.rows[0]._id));
  await app.saveInvoiceOperations(f.db, String(f.rows[0]._id), { token: preview.token, allocations: allocations(f.rows) }, actor);
  const rows = f.db.state.dispatch_lines;
  assert.doesNotThrow(() => planInvoiceBilling(rows));
  rows[0].description = 'A different edition';
  await assert.rejects(async () => planInvoiceBilling(rows), /target item changed/i);
  rows[0].description = 'VPKO8551';
  rows[4].amount = '127';
  assert.throws(() => planInvoiceBilling(rows), /charge source changed/i);
  assert.ok(invoiceBillingSourceKey(rows[0]).includes('VPKO8551'));
});

test('plate service labels exclude quantities while standalone physical plates remain physical', () => {
  assert.equal(isDispatchServiceCharge({ itemName: 'Plate Charges' }), true);
  assert.equal(isDispatchServiceCharge({ itemName: 'CTP Plate Charges' }), true);
  assert.equal(isDispatchServiceCharge({ itemName: 'Exposing (New CTP 18%)' }), true);
  assert.equal(isDispatchServiceCharge({ itemName: 'CTP PLATES' }), false);
  assert.equal(isDispatchServiceCharge({ itemName: 'PLATE' }), false);
});

test('Vee Pee 2796 combines printing, graining, four plates and three bundles into 1920 with 1350 goods', () => {
  const f = fixture(), base = f.rows[0];
  const rows = [
    { ...base, quantity: 1350, amount: 513 },
    { ...base, _id: new ObjectId(), itemName: 'GRANING CHARGES', quantity: 1350, amount: 189 },
    { ...base, _id: new ObjectId(), itemName: 'Exposing (New CTP 18%)', quantity: 4, amount: 1200 },
    { ...base, _id: new ObjectId(), itemName: 'Bundle', quantity: 3, amount: 18 },
  ];
  const plan = planInvoiceBilling(rows);
  assert.equal(plan.items.length, 1); assert.equal(plan.charges.length, 3);
  assert.equal(plan.items[0].billing.jobValue, '1920.00');
  assert.equal(plan.items[0].billing.physicalQuantity, 1350);
  assert.equal(plan.items[0].billing.additionalPhysicalQuantity, 1350);
  assert.deepEqual(plan.items[0].billing.chargeBreakdown.map(row => row.sourceQuantity), [1350, 4, 3]);
  const linked = planInvoiceBilling(rows.map(row => ({ ...row, linkedDnNos: 'POPL/1532/26-27' })));
  assert.equal(linked.items[0].billing.jobValue, '1920.00');
  assert.equal(linked.items[0].billing.additionalPhysicalQuantity, 0);
});

test('a reviewer can mark an unfamiliar second operation value-only without counting its repeated quantity', async () => {
  const f = fixture();
  // Two operation descriptions on one actual product, not two different JOBs.
  const rows = f.db.state.dispatch_lines;
  rows.splice(2); rows[1].jobReference = rows[0].jobReference; rows[1].serialReference = rows[0].serialReference;
  rows[1].quantity = 5000; rows[1].itemName = 'CUSTOM FINISHING WORK'; rows[1].amount = '250';
  const preview = await app.getInvoiceOperations(f.db, String(rows[1]._id));
  const saved = await app.saveInvoiceOperations(f.db, String(rows[1]._id), { token: preview.token,
    roles: [{ lineId: String(rows[0]._id), role: 'physical_item' }, { lineId: String(rows[1]._id), role: 'charge_only' }],
    allocations: [{ chargeId: String(rows[1]._id), shares: [{ lineId: String(rows[0]._id), amount: '250' }] }],
  }, actor);
  assert.equal(saved.primaryLineId, String(rows[0]._id));
  assert.equal(rows[0].invoiceBilling.jobValue, '2150.00');
  assert.equal(rows[0].invoiceBilling.additionalPhysicalQuantity, 5000);
  assert.equal(rows[1].quantity, 5000);
  assert.equal(rows[1].quantityRole, 'charge_only');
  assert.equal(rows[1].invoiceBilling, null);
  // A subsequent importer must not silently count this operation again.
  rows[1].quantityRole = 'physical_item';
  assert.equal(planInvoiceBilling(rows).items.length, 1);
  rows[1].sourceFingerprint = 'changed-export';
  assert.throws(() => planInvoiceBilling(rows), /Review which operation lines count goods quantity/);
});

test('quantity choices cannot promote known charges to goods, merge different JOBs, or omit a line role', async () => {
  for (const kind of ['promote', 'omit', 'different-job']) {
    const f = fixture(), rows = f.db.state.dispatch_lines;
    const roles = rows.map((row, index) => ({ lineId: String(row._id), role: index < 2 ? 'physical_item' : 'charge_only' }));
    if (kind === 'promote') roles[2].role = 'physical_item';
    if (kind === 'omit') roles.pop();
    if (kind === 'different-job') roles[1].role = 'charge_only';
    const preview = await app.getInvoiceOperations(f.db, String(rows[0]._id));
    const input = { token: preview.token, roles, allocations: allocations(rows) };
    if (kind === 'different-job') input.allocations.push({ chargeId: String(rows[1]._id), shares: [{ lineId: String(rows[0]._id), amount: '1520' }] });
    await assert.rejects(app.saveInvoiceOperations(f.db, String(rows[0]._id), input, actor));
    assert.ok(rows.every(row => row.version === 1));
  }
});

test('an unposted custom charge can be restored to goods without keeping its money on both items', async () => {
  const f = fixture(), rows = f.db.state.dispatch_lines;
  rows.splice(2); rows[1].jobReference = rows[0].jobReference; rows[1].serialReference = rows[0].serialReference;
  rows[1].itemName = 'CUSTOM FINISHING WORK'; rows[1].amount = '250';
  const id = String(rows[0]._id), secondary = String(rows[1]._id);
  const first = await app.getInvoiceOperations(f.db, id);
  await app.saveInvoiceOperations(f.db, id, { token: first.token,
    roles: [{ lineId: id, role: 'physical_item' }, { lineId: secondary, role: 'charge_only' }],
    allocations: [{ chargeId: secondary, shares: [{ lineId: id, amount: '250' }] }],
  }, actor);
  assert.equal(rows[0].invoiceBilling.jobValue, '2150.00');
  const current = await app.getInvoiceOperations(f.db, id);
  const result = await app.saveInvoiceOperations(f.db, id, { token: current.token, allocations: [],
    roles: [{ lineId: id, role: 'physical_item' }, { lineId: secondary, role: 'physical_item' }],
  }, actor);
  assert.equal(result.erpWrites, 0);
  assert.deepEqual(rows.map(row => row.invoiceBilling.jobValue), ['1900.00', '250.00']);
  assert.equal(rows[1].billingAllocations, null);
  assert.equal(rows[1].billingIncludedInLineId, null);
  assert.equal(rows[0].invoiceBilling.includedChargeIds.length, 0);
  const restored = await app.getInvoiceOperations(f.db, id);
  assert.equal(restored.items.length, 2); assert.equal(restored.charges.length, 0);
  assert.equal(restored.issue, '');
  assert.deepEqual(rows.map(row => row.quantity), [5000, 4000]);
});

test('the operations panel keeps a standalone physical CARTON product as goods', async () => {
  const f = fixture(), rows = f.db.state.dispatch_lines;
  rows.splice(1); rows[0].itemName = 'CARTON'; rows[0].description = 'Carton sales';
  rows[0].quantity = 10; rows[0].amount = '120'; rows[0].rate = 12;
  const id = String(rows[0]._id), preview = await app.getInvoiceOperations(f.db, id);
  assert.equal(preview.items.length, 1); assert.equal(preview.charges.length, 0);
  assert.equal(preview.items[0].canCountQuantity, true);
  await app.saveInvoiceOperations(f.db, id, { token: preview.token, allocations: [],
    roles: [{ lineId: id, role: 'physical_item' }] }, actor);
  assert.equal(rows[0].invoiceBilling.jobValue, '120.00');
  assert.equal(rows[0].invoiceBilling.additionalPhysicalQuantity, 10);
  assert.equal(rows[0].quantityRole, 'physical_item');
  const saved = await app.getInvoiceOperations(f.db, id);
  assert.equal(saved.items.length, 1); assert.equal(saved.charges.length, 0);
});
