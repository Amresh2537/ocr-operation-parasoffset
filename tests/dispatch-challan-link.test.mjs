import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { dispatchSourceReferences } from '../bridge/dispatch-references.mjs';
const api = await applicationModule('src/lib/dispatch-linked-family.js', { findFmsEntries: async () => [] }, new Set(['src/lib/dispatch-erp-client.js']));
const { postPairedInvoice } = await import('../src/lib/dispatch-paired-posting.mjs');
function fixture(extra = []) {
  const base = { companyKey: 'paras', partyName: 'Om Book International', sourcePresent: true,
    version: 1, processingState: 'REVIEW_REQUIRED', sourceFingerprint: 'source', quantityRole: 'physical_item',
    voucherDate: '2026-12-19', challanNo: '1870', jobReference: '927', serialReference: '1970',
    description: 'LAKSHMI ISBN 9789384119027', quantity: 3085, unit: 'Nos' };
  const invoice = { ...base, _id: new ObjectId(), voucherGuid: 'invoice', voucherNumber: '2918/2026-27', voucherTypeName: 'GST SALE' };
  const note = { ...base, _id: new ObjectId(), voucherGuid: 'note', voucherNumber: 'POPL/1588/26-27', voucherTypeName: 'Delivery Challan' };
  return { invoice, note, db: memorySaveDb({ dispatch_lines: [invoice, note, ...extra.map(value => ({ ...note, _id: new ObjectId(), ...value }))],
    dispatch_documents: [invoice, note].map(row => ({ ...row, documentState: 'RECEIVED' })) }) };
}
test('missing invoice DN link is inferred from unique exact source evidence and revalidated before write', async () => {
  const { db, invoice, note } = fixture();
  await api.inferLinkedInvoiceReferences(db, note, { type: 'system' });
  const linked = await db.collection('dispatch_lines').findOne({ _id: invoice._id });
  assert.equal(dispatchSourceReferences(linked).linkedDnNos, note.voucherNumber);
  await api.assertLinkedInvoiceReferencesCurrent(db, linked);
  await assert.rejects(api.assertLinkedInvoiceReferencesCurrent(db, { ...linked, overrides: { values: { linkedDnNos: '' } } }), /link changed/);
  await db.collection('dispatch_lines').updateOne({ _id: note._id }, { $set: { quantity: 3000 } });
  await assert.rejects(api.assertLinkedInvoiceReferencesCurrent(db, linked), /evidence changed/);
});
test('ambiguous same-challan deliveries never receive an automatic link', async () => {
  const { db, invoice } = fixture([{ voucherGuid: 'second', voucherNumber: 'POPL/other/26-27' }]);
  const line = await api.inferLinkedInvoiceReferences(db, invoice, { type: 'system' });
  assert.equal(line.linkedInvoiceMatch, undefined);
});
test('wrong-party and different-quantity evidence cannot create a link', async () => {
  for (const change of [{ partyName: 'Other buyer' }, { quantity: 3084 }, { serialReference: '1972' }]) {
    const { db, invoice, note } = fixture();
    await db.collection('dispatch_lines').updateOne({ _id: note._id }, { $set: change });
    assert.equal((await api.inferLinkedInvoiceReferences(db, invoice, { type: 'system' })).linkedInvoiceMatch, undefined);
  }
});
test('a fully recorded DN with extra products selects the verified invoice-only writer', async () => {
  const { db, invoice, note } = fixture();
  invoice.linkedDnNos = note.voucherNumber;
  invoice.proposedPayloads = [{ jobCardNo: 927, itemName: 'LAKSHMI', dispatchQty: '3085' }];
  note.processingState = 'POSTED';
  note.proposedPayloads = [invoice.proposedPayloads[0], { jobCardNo: 1365, itemName: 'TAROT', dispatchQty: '117' }];
  assert.equal(await postPairedInvoice(db, [invoice], {}, { evaluate: () => assert.fail('Subset allocation must use the per-item invoice writer') }), null);
});
