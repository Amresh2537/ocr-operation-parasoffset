import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchLineSourceChanged, dispatchSourceFingerprint, normalizeTallySource } from '../src/lib/dispatch-source-refresh.mjs';

const line = { lineIdentity: 'l1', itemName: 'Book', quantity: 10, poNumber: '', source: { details: { isbn: '', hsnSac: '' } } };
const document = { voucherGuid: 'v1', alterId: 100, voucherTypeName: 'GST SALE', voucherNumber: '1', date: '2026-04-01', source: { invoice: { vehicleNumber: '' } }, lines: [line] };
const prior = { sourceAlterId: 100, sourcePresent: true, sourceFingerprint: dispatchSourceFingerprint(document, line) };

test('server recognizes confirmed live Tally aliases even from an installed older bridge', () => {
  const incoming = { ...document, source: { invoice: { acknowledgementNumber: '', acknowledgementDate: '', consigneeName: '', paymentTerms: '90 Days' }, tallyXml: '<VOUCHER><CONSIGNEEMAILINGNAME>FRIENDS PUBLICATIONS (INDIA)</CONSIGNEEMAILINGNAME><IRNACKNO>132626405865400</IRNACKNO><IRNACKDATE>20260401</IRNACKDATE></VOUCHER>' } };
  const normalized = normalizeTallySource(incoming);
  assert.equal(normalized.source.invoice.consigneeName, 'FRIENDS PUBLICATIONS (INDIA)');
  assert.equal(normalized.source.invoice.acknowledgementNumber, '132626405865400');
  assert.equal(normalized.source.invoice.acknowledgementDate, '2026-04-01');
  assert.equal(normalized.source.invoice.paymentTerms, '90 Days');
  assert.equal(incoming.source.invoice.acknowledgementNumber, '');
});

test('server recovers live Against Delivery Challan lists without a bridge update', () => {
  const incoming = { ...document, source: { tallyXml: '<VOUCHER><BASICORDERTERMS>Against Delivery Challan</BASICORDERTERMS><BASICORDERTERMS>POPL/29/26-27</BASICORDERTERMS><BASICORDERTERMS>POPL/55/26-27</BASICORDERTERMS><BASICORDERTERMS>POPL/72/26-27</BASICORDERTERMS><REFERENCE>94/2026-27</REFERENCE></VOUCHER>' } };
  const fresh = normalizeTallySource(incoming);
  assert.equal(fresh.linkedDnNos, 'POPL/29/26-27, POPL/55/26-27, POPL/72/26-27');
  assert.equal(fresh.lines[0].linkedDnNos, fresh.linkedDnNos);
  assert.equal(fresh.lines[0].serialReference, '');
});

test('server recovers complete item descriptions, PO and challan evidence from older bridge uploads', () => {
  const incoming = { ...document, source: { tallyXml: '<VOUCHER><BASICSHIPDOCUMENTNO>CH-20</BASICSHIPDOCUMENTNO><BASICORDERREF>PO-12</BASICORDERREF></VOUCHER>' },
    lines: [{ ...line, description: 'PRINTED BOOK', serialReference: '-', source: { tallyXml: '<ALLINVENTORYENTRIES.LIST><BASICUSERDESCRIPTION>PRINTED BOOK</BASICUSERDESCRIPTION><BASICUSERDESCRIPTION>Science 8 JOB:900 S.NO:101</BASICUSERDESCRIPTION></ALLINVENTORYENTRIES.LIST>' } }] };
  const normalized = normalizeTallySource(incoming);
  assert.equal(normalized.challanNo, 'CH-20');
  assert.equal(normalized.lines[0].challanNo, 'CH-20');
  assert.equal(normalized.lines[0].poNumber, 'PO-12');
  assert.equal(normalized.lines[0].description, 'PRINTED BOOK\nScience 8 JOB:900 S.NO:101');
  assert.equal(normalized.lines[0].jobReference, '900');
  assert.equal(normalized.lines[0].serialReference, '101');
  assert.equal(incoming.lines[0].description, 'PRINTED BOOK');
});

test('normalization preserves explicit fields and never borrows a sibling item description or challan', () => {
  const incoming = { ...document, source: { tallyXml: '<VOUCHER><CHALLANNO>HEADER</CHALLANNO></VOUCHER>' }, lines: [
    { ...line, description: 'Confirmed title', challanNo: 'CONFIRMED', poNumber: 'CONFIRMED-PO', source: { tallyXml: '<BASICUSERDESCRIPTION>Conflicting title</BASICUSERDESCRIPTION><CHALLANNO>ITEM</CHALLANNO>' } },
    { ...line, lineIdentity: 'l2', source: {} },
  ] };
  const normalized = normalizeTallySource(incoming);
  assert.equal(normalized.lines[0].description, 'Confirmed title');
  assert.equal(normalized.lines[0].challanNo, 'CONFIRMED');
  assert.equal(normalized.lines[0].poNumber, 'CONFIRMED-PO');
  assert.equal(normalized.lines[1].challanNo, 'HEADER');
  assert.equal(normalized.lines[1].description, undefined);
});

test('fingerprints detect missing fields, corrections, clearing, quantity and nested header/item changes', () => {
  for (const change of [
    fresh => { fresh.lines[0].poNumber = 'PO-NEW'; },
    fresh => { fresh.lines[0].quantity = 20; },
    fresh => { fresh.lines[0].itemName = ''; },
    fresh => { fresh.lines[0].source.details.isbn = '9789353762889'; },
    fresh => { fresh.source.invoice.vehicleNumber = 'DL01LX4637'; },
    fresh => { fresh.isCancelled = true; },
  ]) {
    const fresh = structuredClone(document); change(fresh);
    assert.equal(dispatchLineSourceChanged(document, fresh, fresh.lines[0], prior), true);
  }
});

test('canonical fingerprints ignore key ordering and repeated source preserves its state', () => {
  const reversed = Object.fromEntries(Object.entries(document).reverse());
  assert.equal(dispatchSourceFingerprint(reversed, line), prior.sourceFingerprint);
  assert.equal(dispatchLineSourceChanged(document, reversed, line, prior), false);
});

test('a partially failed page cannot hide a stale item behind an already updated document', () => {
  const fresh = structuredClone(document); fresh.lines[0].quantity = 20;
  assert.equal(dispatchLineSourceChanged(fresh, fresh, fresh.lines[0], prior), true);
  const legacy = { sourceAlterId: 100, sourcePresent: true, sourceOriginal: structuredClone(line) };
  assert.equal(dispatchLineSourceChanged(fresh, fresh, fresh.lines[0], legacy), true);
});

test('newer versions and restored inventory rows invalidate their previous evaluation', () => {
  assert.equal(dispatchLineSourceChanged(document, {...document,alterId:101},line,prior),true);
  assert.equal(dispatchLineSourceChanged(document,document,line,{...prior,sourcePresent:false}),true);
});
