import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewedBlankChallan, legacyInvoiceRecheck } from '../src/lib/dispatch-recheck-evidence.mjs';
import { dispatchSourceIssues } from '../src/lib/dispatch-posting-status.mjs';
import { dispatchReferences } from '../bridge/dispatch-references.mjs';
import { excelItemReferences } from '../src/lib/excel-dispatch-fields.mjs';

const source = { voucherNumber: '2708/2026-27', voucherTypeName: 'GST SALE', voucherDate: '2026-12-02',
  partyName: 'Adinath Book Sales', itemName: 'PRINTING CHARGES FOR :- JOB WORK',
  description: 'MY FIRST BOARD BOOK OF ACTION WORDS\nS.No 2117, JO:- 1012', jobReference: '1012', serialReference: '2117',
  quantity: 2014, challanNo: '2131, 2132', quantityRole: 'physical_item',
  invoiceContext: { dispatchDocumentNumber: '2131, 2132' },
  overrides: { values: { challanNo: '2131, 2132' }, note: 'Confirmed on invoice', by: { userId: 'reviewer' } } };
const conflict = { field: 'challanNo', existing: '2131, 2132', incoming: '' };
const tx = { id: 4161, invoiceNo: source.voucherNumber, challanNo: source.challanNo, partyName: 'ADINATH BOOK SALES',
  itemName: 'MY FIRST BOARD BOOK OF ACTION WORDS', jobCardNo: 1012, jobCardId: 1096, dispatchQty: '2014',
  effectiveQty: '2014', dispatchDate: source.voucherDate, dispatchType: 'Invoice' };
const fms = { id: 14827, jobNo: 1012, serialNumber: 2117, jobCardId: 1096, partyName: tx.partyName,
  itemName: 'MY FIRST BOARD BOOK OF ACTION WORDS (MRP 70/-)', date: '02/09/2026', qty: '2000' };

test('the observed JO:- label is a JOB reference and cannot be confused with its preceding S.No', () => {
  assert.equal(dispatchReferences(source.description).jobReference, '1012');
  assert.deepEqual(excelItemReferences(source).jobs, ['1012']);
  assert.deepEqual(excelItemReferences(source).pairs, [{ serial: '2117', job: '1012' }]);
  assert.equal(dispatchReferences('JO 2117').jobReference, '');
});

test('reviewed challan remains valid when an export omits it; original conflict evidence is retained', () => {
  const row = { ...source, tallySheetPendingReconciliation: true, tallySheetEvidence: { conflicts: [conflict] } };
  assert.equal(reviewedBlankChallan(row, conflict), true);
  assert.deepEqual(dispatchSourceIssues(row), []);
  assert.deepEqual(row.tallySheetEvidence.conflicts, [conflict]);
  for (const change of [{ field: 'quantity' }, { incoming: '2133' }, { existing: '9999' }])
    assert.equal(reviewedBlankChallan(row, { ...conflict, ...change }), false);
  assert.equal(reviewedBlankChallan({ ...row, overrides: {} }, conflict), false);
  assert.equal(reviewedBlankChallan({ ...row, invoiceContext: { dispatchDocumentNumber: '9999' } }, conflict), false);
});

test('fresh fiscal-year FMS verifies legacy invoice titles without stored ERP serials or an order', () => {
  assert.equal(legacyInvoiceRecheck(source, [tx], [fms]), tx);
  assert.equal(legacyInvoiceRecheck(source, [{ ...tx, jobCardId: null }], [fms]).id, 4161);
});

test('legacy recognition refuses wrong JOB, item, buyer, quantity, date, internal card or ambiguous FMS', () => {
  for (const patch of [{ jobCardNo: 2117 }, { jobCardId: 999 }, { partyName: 'Other buyer' },
    { itemName: 'MY FIRST BOARD BOOK OF OPPOSITES' }, { effectiveQty: '0' }, { dispatchQty: '2015' },
    { dispatchDate: '2026-12-03' }, { invoiceNo: '2709/2026-27' }, { serialReference: '2116' }])
    assert.equal(legacyInvoiceRecheck(source, [{ ...tx, ...patch }], [fms]), null);
  assert.equal(legacyInvoiceRecheck(source, [tx], [fms, { ...fms, id: 999 }]), null);
  assert.equal(legacyInvoiceRecheck(source, [tx], [{ ...fms, date: '02/09/2025' }]), null);
  assert.equal(legacyInvoiceRecheck({ ...source, linkedDnNos: 'POPL/1/26-27' }, [tx], [fms]), null);
});
