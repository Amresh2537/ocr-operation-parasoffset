import test from 'node:test';
import assert from 'node:assert/strict';
import { detailedDocumentLookup, reconcileDetailedDispatch } from '../src/lib/dispatch-detailed-reconciliation.mjs';
import { ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';

const row = () => ({ voucherTypeName: 'Delivery Challan', voucherNumber: 'POPL/1132/26-27',
  voucherDate: '2026-10-01', challanNo: 'POPL/1132/26-27', partyName: 'VEE PEE CREATIONS PVT LTD',
  jobReference: '1211', serialReference: '2417', quantity: 6050, quantityRole: 'physical_item',
  invoiceContext: { invoiceNumber: '2051/2026-27', challanNumbers: ['POPL/1132/26-27'], quantityVerification: 'source_dn_quantity_match' },
  detailedJsonMapping: { sha256: 'verified-source', evidence: { productCodeTexts: ['VPKO5851 , VPKO5852'], allocationRequired: false } },
});
const tx = () => ({ id: 2990, challanNo: '1275', dnNo: 'POPL/1132/26-27', invoiceNo: '2051/2026-27',
  jobCardNo: 1211, itemName: '7. VPKO5851 , VPKO5852', dispatchQty: '6050',
  partyName: 'VEE PEE CREATIONS PVT LTD', dispatchDate: '2026-10-01' });

test('detailed DN and invoice lookups use document fields instead of the numeric ERP challan', () => {
  assert.deepEqual(detailedDocumentLookup(row()), { dnNo: 'POPL/1132/26-27' });
  assert.deepEqual(detailedDocumentLookup({ ...row(), voucherTypeName: 'GST SALE', voucherNumber: '2051/2026-27' }), { invoiceNo: '2051/2026-27' });
  assert.equal(reconcileDetailedDispatch(row(), [tx()])?.id, 2990);
});

for (const [field, value] of Object.entries({ invoiceNo: 'OTHER', dnNo: 'OTHER', jobCardNo: 1212,
  dispatchQty: '6051', partyName: 'OTHER BUYER', dispatchDate: '2026-10-02',
  itemName: 'VPKO5851 VPKO9999', challanNo: '', id: null, serialNumber: '9999' })) {
  test(`an existing detailed transaction with conflicting ${field} cannot reconcile`, () => {
    assert.equal(reconcileDetailedDispatch(row(), [{ ...tx(), [field]: value }]), null);
  });
}

test('ambiguous ledger rows and repeated source allocation stay unresolved', () => {
  assert.equal(reconcileDetailedDispatch(row(), [tx(), { ...tx(), id: 2991 }]), null);
  assert.equal(reconcileDetailedDispatch(row(), [tx()], [row()]), null);
});

test('a later invoice can recognize its existing delivery while a future delivery remains blocked', () => {
  const invoice = { ...row(), voucherTypeName: 'GST SALE', voucherNumber: '2051/2026-27', voucherDate: '2026-10-03' };
  assert.equal(reconcileDetailedDispatch(invoice, [tx()])?.id, 2990);
  assert.equal(reconcileDetailedDispatch(invoice, [{ ...tx(), dispatchDate: '2026-10-04' }]), null);
});

test('source approval, quantity reconciliation and item-scoped product identity remain required', () => {
  for (const source of [{ ...row(), reviewHold: {} }, { ...row(), detailedJsonMapping: null },
    { ...row(), quantityRole: 'charge_only' }, { ...row(), challanNo: '1234' },
    { ...row(), invoiceContext: { ...row().invoiceContext, quantityVerification: 'source_verification_required' } },
    { ...row(), invoiceContext: { ...row().invoiceContext, jobNumbersNeedingConfirmation: ['1211'] } },
    { ...row(), detailedJsonMapping: { sha256: 'x', evidence: { allocationRequired: true, productCodeTexts: ['VPKO5851'] } } },
    { ...row(), detailedJsonMapping: { sha256: 'x', evidence: { productCodeTexts: ['PRINTED SHEETS'] } } }]) {
    assert.equal(reconcileDetailedDispatch(source, [tx()]), null);
  }
});

test('the application saves fresh document reconciliation and canonical DN payload without an ERP write', async () => {
  const line = { ...row(), _id: new ObjectId(), companyKey: 'paras', voucherGuid: 'detailed-dn',
    sourcePresent: true, version: 1, processingState: 'REVIEW_REQUIRED', reportOnly: true };
  const db = memorySaveDb({ dispatch_lines: [line] });
  const events = [];
  const unexpected = async () => assert.fail('A verified existing document must not look up orders or send an ERP write');
  const { evaluateDispatchLine } = await applicationModule('src/lib/dispatch-processing.js', {
    listDispatchTransactions: async query => { assert.deepEqual(query, { dnNo: row().voucherNumber }); return [tx()]; },
    lookupCandidatesForLine: unexpected, recordDispatchPayloads: unexpected, checkDispatchDuplicate: unexpected,
    appendDispatchAudit: async (_db, _row, event) => events.push(event),
  }, new Set(['src/lib/dispatch-erp-client.js', 'src/lib/dispatch-audit.js']));
  const result = await evaluateDispatchLine(db, line._id, { autoPost: true, strictDocument: true });
  assert.equal(result.processingState, 'ALREADY_RECORDED');
  assert.equal(line.erpTransactionId, 2990);
  assert.equal(line.challanNo, 'POPL/1132/26-27', 'Preserve the source field');
  assert.equal(line.proposedPayloads[0].challanNo, '1275');
  assert.equal(line.proposedPayloads[0].dnNo, row().voucherNumber);
  assert.ok(line.verifiedAt instanceof Date);
  assert.equal(events[0].resolved, true);
});
