import './helpers/mock-tally-transport.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readChangedVouchers } from '../bridge/tally.mjs';
import { invoiceHeaderDetails, xmlValues } from '../bridge/invoice-details.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { tallyExportForRequest } from './helpers/tally-export.mjs';
const { tallyDocumentSchema } = await applicationModule('src/lib/dispatch-bridge.js', {}, new Set());
const fixture = await readFile(new URL('../fixtures/tally-invoices-2415-2416.xml', import.meta.url), 'utf8');

test('both supplied invoice formats retain invoice, item, tax and full source details through schema validation', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (++calls === 1) return new Response('<ENVELOPE><COMPANY><NAME>PARAS</NAME><GUID>paras</GUID></COMPANY></ENVELOPE>');
    if (!options.body.includes('BridgeVoucherIndex')) {
      assert.match(options.body, /ALLLEDGERENTRIES\.\*/);
      assert.match(options.body, /BASICORDERDETAILS\.\*/);
    }
    return new Response(tallyExportForRequest(fixture, options.body));
  });
  const result = await readChangedVouchers({ companyName: 'PARAS', tallyUrl: 'http://test', bridgeId: 'test', voucherTypes: ['Sales'], watermark: 0 });
  assert.equal(result.bridgeVersion, '1.0.11');
  const [a, b] = result.documents.map(document => tallyDocumentSchema.parse(document));
  assert.equal(a.lines[0].jobReference, '891');
  assert.equal(a.lines[0].serialReference, '1903');
  assert.equal(a.lines[0].poNumber, 'OS036/26-27');
  assert.equal(a.lines[0].source.details.isbn, '9789388704380006');
  assert.equal(a.lines[0].source.details.hsnSac, '998898');
  assert.deepEqual(a.lines[0].source.details.gstRates, ['5']);
  assert.equal(a.lines[0].quantity, 15300);
  assert.equal(a.lines[0].amount, '82926');
  assert.equal(a.source.invoice.poDate, '2026-08-12');
  assert.equal(a.source.invoice.vehicleNumber, 'DL01LX4637');
  assert.equal(a.source.invoice.buyerGstin, '09AADFB1223F1Z1');
  assert.equal(a.linkedDnNos.split(', ').length, 4);
  assert.equal(a.lines[0].challanNo, '');
  assert.equal(a.source.invoice.ledgers[0].amount, '4146.30');
  assert.equal(a.source.invoice.ledgers[1].amount, '-0.30');
  assert.match(a.source.tallyXml, /<BASICORDERDETAILS.LIST>/);
  assert.ok(!a.source.tallyXml.includes('<ALLINVENTORYENTRIES.LIST>'));
  assert.match(a.lines[0].source.tallyXml, /S.NO:- 1903, JOB:- 891/);
  assert.equal(b.lines[0].poNumber, 'OM-26-POR-1433');
  assert.equal(b.lines[0].jobReference, '773');
  assert.equal(b.lines[0].serialReference, '1712');
  assert.equal(b.lines[0].challanNo, '440');
  assert.equal(b.lines[0].source.details.isbn, '9789353762889');
  assert.equal(b.lines[0].source.details.hsnSac, '48192020');
  assert.equal(b.source.invoice.buyerAddress[0], '107, Ansari Road, Darya Ganj');
  assert.equal(b.source.invoice.consigneeAddress[0], 'A-12, SEC-64');
  assert.equal(b.source.invoice.paymentTerms, '90 Days');
  assert.equal(b.source.invoice.eWayBillNumber, '342370561683');
  assert.equal(b.source.invoice.acknowledgementNumber, '132629651934920');
  assert.equal(b.source.invoice.acknowledgementDate, '2026-11-02');
  assert.equal(b.source.invoice.ledgers[0].amount, '9136.85');
});

test('XML text preserves repeated lines and entity-encoded line breaks without inventing missing values', () => {
  assert.deepEqual(xmlValues('<D>ISBN:- 9789353762889&#13;&#10;S.No 1712, JOB:- 773</D><D>Second &amp; final line</D>', 'D'), ['ISBN:- 9789353762889\r\nS.No 1712, JOB:- 773', 'Second & final line']);
  assert.equal(invoiceHeaderDetails('<REFERENCE>JOB:- 773</REFERENCE>').poNumber, '');
  assert.equal(invoiceHeaderDetails('<BASICORDERREF>JOB:- 773</BASICORDERREF>').poNumber, '');
  assert.equal(invoiceHeaderDetails('<BASICORDERREF>&#4; Not Applicable</BASICORDERREF>').poNumber, '');
});
