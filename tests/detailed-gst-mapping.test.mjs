import test from 'node:test';
import assert from 'node:assert/strict';
import { detailedInvoiceContext, detailedItemMapping } from '../src/lib/detailed-gst-mapping.mjs';
function invoice() {
  return { invoice_number: '2324/2026-27', invoice_date: '2026-10-27', buyer: 'VEE PEE', job_numbers: ['1422'], lot_numbers: ['170'],
    serial_numbers: [], challan_numbers: ['POPL/1281/26-27'], invoice_summed_quantity: 10110,
    items: [{ description: 'PRINTING', full_description: 'PRINTING\nLOT -170\nJOB -1422', quantity: 5050, unit: 'Nos', job_numbers: ['1422'], quantity_role: 'main_item_candidate' },
      { description: 'GRANING CHARGES', quantity: 5050, unit: 'Nos', job_numbers: [], quantity_role: 'charge_only' },
      { description: 'Bundle', quantity: 10, unit: 'Nos', job_numbers: [], quantity_role: 'charge_only' }],
    linked_delivery_challans: [{ challan_number: 'POPL/1281/26-27', items: [{ outward_quantity: 5050, unit: 'Nos' }] }] };
}
test('invoice context supplies the job for related charges without counting their quantities as another dispatch', () => {
  const doc = invoice(), context = detailedInvoiceContext(doc);
  assert.equal(context.physicalQuantity, 5050);
  assert.equal(context.invoiceSummedQuantity, 10110);
  assert.equal(context.erpVerified, false);
  const charge = detailedItemMapping(doc, doc.items[1], context);
  assert.equal(charge.fields.jobReference, '1422');
  assert.equal(charge.fields.lotReference, '170');
  assert.equal(charge.fields.challanNo, 'POPL/1281/26-27');
  assert.equal(charge.fields.physicalQuantity, null);
  assert.equal(charge.evidence.jobReferenceScope, 'single_job_invoice_context');
});
test('multi-job invoices retain candidates and do not assign the first job to a charge', () => {
  const doc = invoice(); doc.job_numbers.push('1053');
  doc.items[0].full_description += '\nJOB -1053'; doc.items[0].job_numbers.push('1053');
  assert.equal(detailedItemMapping(doc, doc.items[0]).fields.jobReference, '');
  assert.equal(detailedItemMapping(doc, doc.items[1]).fields.jobReference, '');
  assert.equal(detailedItemMapping(doc, doc.items[0]).evidence.allocationRequired, true);
});
test('an inferred JON typo is stored as a candidate requiring confirmation', () => {
  const doc = invoice(); doc.job_numbers = ['1430'];
  doc.items[0].full_description = 'S.No 2758, JON:- 1430'; doc.items[0].job_numbers = ['1430'];
  const context = detailedInvoiceContext(doc);
  assert.deepEqual(context.jobNumbersNeedingConfirmation, ['1430']);
  assert.equal(detailedItemMapping(doc, doc.items[0], context).fields.jobReference, '');
  assert.equal(detailedItemMapping(doc, doc.items[1], context).fields.jobReference, '');
});
test('unit, quantity and exact DN identity must agree independently of supplied JSON verification labels', () => {
  for (const mutate of [doc => { doc.linked_delivery_challans[0].items[0].unit = 'Kg'; },
    doc => { doc.linked_delivery_challans[0].items[0].outward_quantity = 5000; },
    doc => { doc.linked_delivery_challans[0].challan_number = 'another-dn'; }]) {
    const doc = invoice(); doc.quantity_verification = 'matches_linked_dn'; mutate(doc);
    assert.equal(detailedInvoiceContext(doc).physicalQuantity, null);
  }
});
test('explicit register header JOB supplies context when no item repeats it', () => {
  const doc = invoice(); doc.context = 'JOB - 225'; doc.job_numbers = ['225'];
  doc.items[0].full_description = 'PRINTED BOX'; doc.items[0].job_numbers = [];
  assert.equal(detailedItemMapping(doc, doc.items[0]).fields.jobReference, '225');
});
