import test from 'node:test';
import assert from 'node:assert/strict';
import { linkedDispatchConflicts } from '../src/lib/dispatch-linked-conflicts.mjs';

const reference = 'POPL/1273/26-27';
const source = { linkedDnNos: reference, jobReference: '1118', serialReference: '2293', partyName: 'RAMSONS INDUSTRIES', itemName: 'PRINTED BOX', description: 'PREMIUM BOTTLE BOX', quantity: 2640 };
const premium = { id: 3524, dnNo: reference, challanNo: '1535', dispatchType: 'Delivery Note', jobCardNo: 1118, itemName: 'PREMIUM BOTTLE BOX', dispatchQty: '840' };
const economy = { id: 3525, dnNo: reference, challanNo: '1535', dispatchType: 'Delivery Note', jobCardNo: 1118, itemName: 'ECONOMY BOTTTLE BOX', dispatchQty: '3305' };
const localRows = [{ voucherTypeName: 'Delivery Challan', voucherNumber: reference, jobReference: '1118', serialReference: '2293', proposedPayloads: [premium] }, { voucherTypeName: 'Delivery Challan', voucherNumber: reference, jobReference: '1118', serialReference: '2292', proposedPayloads: [economy] }];
const db = { collection: name => name === 'dispatch_documents' ? { findOne: async () => ({ challanNo: '' }) } : { find: () => ({ toArray: async () => localRows }) } };

test('Keebo delivery 1442 cannot wait for itself to be recorded in ERP', async () => {
  const delivery = { ...source, voucherTypeName: 'Delivery Challan', voucherNumber: 'POPL/1442/26-27',
    linkedDnNos: 'POPL/1442/26-27', jobReference: '1457', serialReference: '2798', quantity: 3043 };
  const unexpected = async () => assert.fail('A delivery self-reference must not perform a prerequisite lookup');
  const result = await linkedDispatchConflicts({ collection: unexpected }, {}, delivery, { listTransactions: unexpected, getTransaction: unexpected });
  assert.deepEqual(result, { conflicts: [], linkedChallans: [] });
});

test('an invoice with the same reference still requires a verified physical delivery', async () => {
  const result = await linkedDispatchConflicts(db, { companyKey: 'paras' }, { ...source, voucherTypeName: 'GST SALE', voucherNumber: reference },
    { listTransactions: async () => [], getTransaction: async () => null });
  assert.deepEqual(result.conflicts, [{ kind: 'DN_PENDING', reference }]);
});
test('posted DN with a separate ERP challan key is found; item quantity mismatch replaces false unverified status', async () => {
  const result = await linkedDispatchConflicts(db, { companyKey: 'paras' }, source, { listTransactions: async filter => filter.challanNo === '1535' ? [premium, economy] : [], getTransaction: async () => null });
  assert.deepEqual(result.linkedChallans, [reference], 'Keep the business DN reference, not the ERP transaction key');
  assert.deepEqual(result.conflicts, [{ kind: 'DN_QTY_MISMATCH', reference, dnQty: 840, invoiceQty: 2640 }]);
});
test('supported JOB lookup verifies the exact DN and never accepts another DN with similar numbers', async () => {
  const calls = [];
  const lookup = async filter => { calls.push(filter); return filter.jobCardNo ? [premium, economy, { ...premium, id: 4000, dnNo: 'POPL/12730/26-27', dispatchQty: '1800' }] : []; };
  const result = await linkedDispatchConflicts(db, { companyKey: 'paras' }, { ...source, quantity: 840 }, { listTransactions: lookup, getTransaction: async () => null });
  assert.deepEqual(result.conflicts, []);
  assert.ok(calls.some(filter => filter.jobCardNo === '1118'));
  assert.ok(calls.every(filter => !('dnNo' in filter)), 'Unsupported ERP query parameter must not be sent');
});
