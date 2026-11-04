import './helpers/mock-tally-transport.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readChangedVouchers, dispatchReferences } from '../bridge/tally.mjs';
import { tallyExportForRequest } from './helpers/tally-export.mjs';

async function read(t, fields, inventory) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    requests.push(options.body);
    return new Response(requests.length === 1
      ? '<ENVELOPE><COMPANY><NAME>PARAS</NAME><GUID>company</GUID></COMPANY></ENVELOPE>'
      : tallyExportForRequest(`<ENVELOPE><VOUCHER><GUID>invoice-772</GUID><ALTERID>12</ALTERID><DATE>20260624</DATE><VOUCHERTYPENAME>GST SALE</VOUCHERTYPENAME><VOUCHERNUMBER>772/2026-27</VOUCHERNUMBER><PARTYLEDGERNAME>SWASTIK GALLARY</PARTYLEDGERNAME>${fields}${inventory || '<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>PRINTED BOX</STOCKITEMNAME><BASICUSERDESCRIPTION>KING QUEEN</BASICUSERDESCRIPTION><ACTUALQTY>3120.0000 pcs</ACTUALQTY></ALLINVENTORYENTRIES.LIST>'}</VOUCHER></ENVELOPE>`, options.body));
  });
  const batch = await readChangedVouchers({ companyName: 'PARAS', tallyUrl: 'http://test', bridgeId: 'test', voucherTypes: ['GST SALE'], watermark: 0 });
  assert.match(requests[2], /BASICSHIPDOCUMENTNO/);
  return batch.documents[0];
}

test('SWASTIK invoice Despatch Doc No reaches voucher and inventory challan without a PDF read', async t => {
  const document = await read(t, '<BASICSHIPDOCUMENTNO>110</BASICSHIPDOCUMENTNO>');
  assert.equal(document.challanNo, '110');
  assert.equal(document.lines[0].challanNo, '110');
  assert.equal(document.lines[0].quantity, 3120);
  assert.equal(document.voucherNumber, '772/2026-27');
});

test('legacy challan tags and narration fallback remain supported', async t => {
  for (const field of ['<DISPATCHDOCNO>110</DISPATCHDOCNO>', '<CHALLANNO>110</CHALLANNO>', '<NARRATION>Despatch Doc No. 110</NARRATION>']) {
    await t.test(field, async t => assert.equal((await read(t, field)).lines[0].challanNo, '110'));
  }
});

test('explicit inventory challans override the voucher without leaking across sibling lines', async t => {
  const inventory = '<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>First</STOCKITEMNAME><CHALLANNO>111</CHALLANNO></ALLINVENTORYENTRIES.LIST><ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Second</STOCKITEMNAME></ALLINVENTORYENTRIES.LIST>';
  const document = await read(t, '<BASICSHIPDOCUMENTNO>110</BASICSHIPDOCUMENTNO>', inventory);
  assert.deepEqual(document.lines.map(line => line.challanNo), ['111', '110']);
  const withoutHeader = await read(t, '', inventory);
  assert.equal(withoutHeader.challanNo, '');
  assert.deepEqual(withoutHeader.lines.map(line => line.challanNo), ['111', '']);
});

test('both Despatch and Dispatch labels stop before adjacent invoice header labels', () => {
  for (const label of ['Despatch Doc No.', 'Despatch Doc. No.', 'Dispatch Document No.', 'Challan No.']) {
    assert.equal(dispatchReferences(`${label} 110 Delivery Note Date`).challanNo, '110');
    assert.equal(dispatchReferences(`${label}\n110\nDelivery Note Date`).challanNo, '110');
  }
  assert.equal(dispatchReferences('Invoice No. 772/2026-27').challanNo, '');
});


test('Tally Not Applicable sentinels never become identities, and distinct items survive reorder', async t => {
  for (const sentinel of ['&#4; Not Applicable', '&#x4; Not Applicable', '\u0004 Not Applicable', 'Not Applicable', '0']) {
    await t.test(JSON.stringify(sentinel), async t => {
      const line = name => `<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>${name}</STOCKITEMNAME><ORDERNO>${sentinel}</ORDERNO><TRACKINGNUMBER>${sentinel}</TRACKINGNUMBER></ALLINVENTORYENTRIES.LIST>`;
      const document = await read(t, '', line('Box') + line('Sheet'));
      const reversed = await read(t, '', line('Sheet') + line('Box'));
      assert.equal(new Set(document.lines.map(line => line.lineIdentity)).size, 2);
      assert.ok(document.lines.every(line => line.lineIdentity.startsWith('derived:')));
      assert.equal(document.lines[0].lineIdentity, reversed.lines[1].lineIdentity);
    });
  }
});

test('shared order/tracking IDs remain unique per inventory item and preserve genuinely unique legacy IDs', async t => {
  const line = (name, id) => `<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>${name}</STOCKITEMNAME><TRACKINGNUMBER>${id}</TRACKINGNUMBER></ALLINVENTORYENTRIES.LIST>`;
  const result = await read(t, '', line('Box', 'shared') + line('Sheet', 'shared') + line('BOX', 'shared') + line('Other', 'unique'));
  assert.equal(new Set(result.lines.map(line => line.lineIdentity)).size, 4);
  assert.equal(result.lines[3].lineIdentity, 'tally:unique');
  assert.ok(result.lines.slice(0, 3).every(line => line.lineIdentity.startsWith('qualified:')));
});
