import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchReviewContext, relatedReviewInvoices } from '../src/lib/dispatch-review-context.mjs';

test('related invoices are found only through explicit document references within the selected company, with bounded results', async () => {
  let query, options, bound;
  const db = { collection(name) {
    assert.equal(name, 'dispatch_documents');
    return { find(filter, config) { query = filter; options = config; return { limit(limit) { bound = limit; return { toArray: async () => [{ voucherNumber: '2324', invoiceContext: { jobNumbers: ['1422'] }, lines: [] }] }; } }; } };
  } };
  const result = await relatedReviewInvoices(db, { companyKey: 'paras', voucherTypeName: 'Delivery Challan', voucherNumber: 'POPL/1281/26-27' });
  assert.equal(query.companyKey, 'paras');
  assert.equal(query.$or[0]['invoiceContext.challanNumbers'], 'POPL/1281/26-27');
  const pattern = new RegExp(query.$or[1].linkedDnNos.$regex, 'i');
  assert.equal(pattern.test('POPL/1281/26-27, POPL/1282/26-27'), true);
  assert.equal(pattern.test('XPOPL/1281/26-27'), false);
  assert.equal(pattern.test('POPL/1281/26-270'), false);
  assert.equal(options.maxTimeMS, 5000); assert.equal(bound, 21);
  assert.deepEqual(result.invoices[0].invoiceContext.jobNumbers, ['1422']);
});

test('non-delivery documents do not trigger reverse lookups, and a missing linked invoice is an explicit empty result', async () => {
  assert.equal((await relatedReviewInvoices({ collection() { throw Error('Unexpected lookup'); } }, { voucherTypeName: 'GST SALE' })).applicable, false);
  const db = { collection: () => ({ find: () => ({ limit: () => ({ toArray: async () => [] }) }) }) };
  assert.deepEqual(await relatedReviewInvoices(db, { companyKey: 'paras', voucherTypeName: 'Delivery Challan', voucherNumber: 'POPL/1315/26-27' }),
    { applicable: true, invoices: [], hasMore: false });
});

test('review context preserves physical and charge quantities and all reference candidates, excluding raw payloads', () => {
  const summary = dispatchReviewContext({ voucherNumber: 'invoice', source: { tallyXml: 'private raw dump', detailedJson: { chargesAndTotals: [{ label: 'IGST', amount: 828.9 }] } },
    invoiceContext: { jobNumbers: ['1216', '1053'], physicalQuantity: 5050 }, lines: [{ itemName: 'Bundle', quantity: 10, quantityRole: 'charge_only', physicalQuantity: null,
      detailedJsonEvidence: { jobNumbers: ['1216', '1053'], allocationRequired: true }, payload: 'not for display' }] });
  assert.equal(summary.lines[0].quantity, 10);
  assert.equal(summary.lines[0].physicalQuantity, null);
  assert.equal(summary.lines[0].quantityRole, 'charge_only');
  assert.deepEqual(summary.lines[0].references.jobNumbers, ['1216', '1053']);
  assert.equal(summary.source, undefined); assert.equal(summary.lines[0].payload, undefined);
  assert.equal(summary.invoiceCharges[0].amount, 828.9);
});
