import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

// Regression for the CBS JOB 1668 hold: two real deliveries can have equal
// quantities. Recheck the saved hold using both the DN and printed challan.
const party = 'CBS PUBLISHERS & DISTRIBUTORS PVT. LTD., DELHI';
const title = 'CLINICAL METHODS IN PEDIATRICS, 6/E, 4TH REPRINT';

async function recheck(t, { quantity = 2400, challan = '2450', pendingQty = 5300, sameDn = false, invoiceSibling = false } = {}) {
  const oldCompany = process.env.TALLY_COMPANY_NAME;
  process.env.TALLY_COMPANY_NAME = 'paras';
  t.after(() => {
    if (oldCompany === undefined) delete process.env.TALLY_COMPANY_NAME;
    else process.env.TALLY_COMPANY_NAME = oldCompany;
  });
  const common = { companyKey: 'paras', sourcePresent: true, sourceAlterId: 1, version: 1,
    voucherTypeName: 'Delivery Challan', partyName: party, quantityRole: 'physical_item', unit: 'Nos',
    jobReference: '1668', serialReference: '3169', itemName: 'PRINTED BOOKS',
    description: `${title}\nISBN:- 9789354669262\nS.No 3169, JOB:- 1668`,
    reportOnly: true, syncMode: 'RECONCILIATION', attemptId: null };
  const existing = { id: 4538, challanNo: '2439', dnNo: 'POPL/1577/26-27', invoiceNo: '',
    dispatchDate: '2026-12-17', dispatchType: 'Delivery Note', jobCardNo: 1668, jobCardId: 1769,
    dispatchOrderId: 2225, dispatchQty: '2400', effectiveQty: '2400', orderQty: '7700',
    partyName: party, itemName: title, itemCode: '9789354669262', unit: 'Nos', isAdhoc: false, isBillable: false };
  const previous = { ...common, _id: new ObjectId(), voucherGuid: 'cbs-1577',
    voucherNumber: existing.dnNo, voucherDate: existing.dispatchDate, challanNo: existing.challanNo,
    quantity: 2400, processingState: 'POSTED', erpTransactionId: existing.id,
    writePayloads: [existing], proposedPayloads: [existing] };
  const current = { ...common, _id: new ObjectId(), voucherGuid: 'cbs-1581',
    voucherNumber: sameDn ? previous.voucherNumber : 'POPL/1581/26-27', voucherDate: '2026-12-18',
    challanNo: challan, quantity, processingState: 'REVIEW_REQUIRED', erpTransactionId: null,
    flags: [{ code: 'sno_reuse_different_dn', severity: 'block', reason: 'Previous duplicate suspicion' },
      { code: 'item_written_under_different_dn', severity: 'block', reason: 'Previous duplicate suspicion' }] };
  const db = memorySaveDb({ dispatch_lines: [previous, current] });
  if (invoiceSibling) Object.assign(previous, { voucherNumber: '2918/2026-27', voucherTypeName: 'GST SALE',
    voucherDate: current.voucherDate, challanNo: current.challanNo,
    source: { orderTerms: `Against D/N ${current.voucherNumber}` } });
  const entry = { id: 18957, jobNo: 1668, serialNumber: 3169, jobCardId: 1769,
    date: '01/12/2026', partyName: party, itemName: title, qty: 7700 };
  const orders = [{ id: 2225, jobCardNo: 1668, jobCardId: 1769,
    partyName: party, itemName: title, orderQty: 7700, pendingQty }];
  const services = {
    getClientAliases: async () => ({ aliases: [party] }), appendDispatchAudit: async () => {},
    lookupCandidatesForLine: async () => ({ orders, jobEntries: [entry], jobCards: [] }),
    listDispatchTransactions: async (filters = {}) => [existing].filter(tx =>
      Object.entries(filters).every(([key, value]) => String(tx[key]) === String(value))),
    getDispatchTransaction: async key => key === existing.challanNo ? existing : null,
    checkDispatchDuplicate: async ({ challanNo, dnNo }) => ({
      challanExists: challanNo === existing.challanNo, dnExists: dnNo === existing.dnNo, invoiceExists: false }),
    recordDispatchPayloads: async () => assert.fail('Read-only evaluation must not post'),
  };
  const api = await applicationModule('src/lib/dispatch-processing.js', services,
    new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  return api.evaluateDispatchLine(db, current._id, { autoPost: false, strictDocument: true,
    actor: { type: 'automatic-received' } });
}

test('a stored invoice D/N reference prevents its delivery being held as competing quantity', async t => {
  const row = await recheck(t, { invoiceSibling: true });
  assert.equal(row.processingState, 'READY_TO_POST', JSON.stringify(row.flags));
  assert.ok(!row.flags.some(flag => ['sno_reuse_different_dn', 'item_written_under_different_dn'].includes(flag.code)));
});

for (const quantity of [2400, 1500]) {
  test(`CBS different DN and challan clears the duplicate hold for quantity ${quantity}`, async t => {
    const row = await recheck(t, { quantity });
    assert.equal(row.processingState, 'READY_TO_POST', JSON.stringify(row.flags));
    assert.ok(!row.flags.some(flag => ['sno_reuse_different_dn', 'item_written_under_different_dn'].includes(flag.code)));
    assert.equal(row.proposedPayloads[0].dnNo, 'POPL/1581/26-27');
    assert.equal(row.proposedPayloads[0].challanNo, '2450');
    assert.equal(Number(row.proposedPayloads[0].dispatchQty), quantity);
  });
}

test('CBS different DN with the same challan remains held', async t => {
  const row = await recheck(t, { challan: '2439' });
  assert.equal(row.processingState, 'REVIEW_REQUIRED');
  assert.ok(row.flags.some(flag => ['sno_reuse_different_dn','delivery_identity_review'].includes(flag.code)));
});

test('CBS another key for the same verified DN is already recorded without another dispatch', async t => {
  const row = await recheck(t, { sameDn: true });
  assert.equal(row.processingState, 'ALREADY_RECORDED');
  assert.equal(row.erpTransactionId,4538);assert.equal(row.proposedPayloads.length,0);
});

test('CBS separate delivery still requires enough remaining quantity', async t => {
  const row = await recheck(t, { pendingQty: 2399 });
  assert.equal(row.processingState, 'REVIEW_REQUIRED');
  assert.ok(row.flags.some(flag => flag.code === 'qty_exceeds_pending'));
});
