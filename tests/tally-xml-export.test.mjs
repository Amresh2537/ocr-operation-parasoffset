import './helpers/mock-tally-transport.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { voucherRecords } from "../bridge/xml-export.mjs";
import { emptyReconciliationMessage, readChangedVouchers } from "../bridge/tally.mjs";

async function* fragments(text, size = 7) {
  for (let index = 0; index < text.length; index += size) yield text.slice(index, index + size);
}

test("XML parser preserves vouchers across chunk boundaries and ignores voucher list tags", async () => {
  const records = [];
  for await (const record of voucherRecords(fragments('<ENVELOPE><VOUCHERS.LIST><VOUCHER REMOTEID="a"><GUID>é</GUID></VOUCHER><voucher><GUID>b</GUID></voucher></VOUCHERS.LIST></ENVELOPE>'))) records.push(record);
  assert.equal(records.length, 2);
  assert.match(records[0], /<GUID>é<\/GUID>/);
  assert.match(records[1], /<GUID>b<\/GUID>/);
});

test("XML parser rejects truncated, oversized, and Tally error responses", async () => {
  const consume = async (xml, limit) => { for await (const _record of voucherRecords(fragments(xml), limit)) { /* consume */ } };
  await assert.rejects(consume('<ENVELOPE><VOUCHER><GUID>1</GUID>'), /incomplete XML/);
  await assert.rejects(consume('<ENVELOPE><VOUCHER></VOUCHER>'), /incomplete XML/);
  await assert.rejects(consume('<ENVELOPE><CMPINFO><VOUCHER>14</VOUCHER></ENVELOPE>'), /incomplete XML/);
  await assert.rejects(consume('<ENVELOPE><VOUCHER>' + 'x'.repeat(100) + '</VOUCHER></ENVELOPE>', 50), /safe XML size/);
  await assert.rejects(consume('<ENVELOPE><LINEERROR>Company locked</LINEERROR></ENVELOPE>'), /Company locked/);
});

test('CMPINFO voucher counts are metadata, including across streamed chunk boundaries', async () => {
  const voucher = '<VOUCHER><GUID>real-voucher</GUID></VOUCHER>';
  const xml = `<ENVELOPE><BODY><DESC><CMPINFO><LEDGER>80</LEDGER><VOUCHER>14</VOUCHER></CMPINFO></DESC><DATA><COLLECTION>${voucher}</COLLECTION></DATA></BODY></ENVELOPE>`;
  for (const size of [1, 7, 64, xml.length]) {
    const records = [];
    for await (const record of voucherRecords(fragments(xml, size))) records.push(record);
    assert.deepEqual(records, [voucher]);
  }
  const records = [];
  for await (const record of voucherRecords(fragments(xml.toLowerCase(), 3))) records.push(record);
  assert.deepEqual(records, [voucher.toLowerCase()]);
});

test("large history delivers bounded pages without reading response.text or retaining all documents", async t => {
  let calls = 0;
  const count = 1001;
  const encoder = new TextEncoder();
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    if (++calls === 1) return new Response('<ENVELOPE><COMPANY><NAME>PARAS</NAME><GUID>company</GUID></COMPANY></ENVELOPE>');
    const isIndex = options.body.includes('BridgeVoucherIndex');
    const selected = [...options.body.matchAll(/\$GUID = &quot;v-(\d+)&quot;/g)].map(match => Number(match[1]));
    if (!isIndex) assert.ok(selected.length > 0 && selected.length <= 20);
    let index = -1;
    const response = new Response(new ReadableStream({ pull(controller) {
      if (index === -1) { index++; controller.enqueue(encoder.encode('<ENVELOPE>')); }
      else if (index < (isIndex ? count : selected.length)) {
        const id = isIndex ? count - index++ : selected[index++];
        controller.enqueue(encoder.encode(`<VOUCHER><GUID>v-${id}</GUID><ALTERID>${id}</ALTERID><DATE>20261102</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>${id}</VOUCHERNUMBER><ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Book ${id}</STOCKITEMNAME><ACTUALQTY>1 PCS</ACTUALQTY></ALLINVENTORYENTRIES.LIST></VOUCHER>`));
      } else { controller.enqueue(encoder.encode('</ENVELOPE>')); controller.close(); }
    } }));
    response.text = () => { throw new Error("Export must not become one string"); };
    return response;
  });
  let received = 0;
  const ids = new Set();
  const result = await readChangedVouchers({ bridgeId: "test", tallyUrl: "http://tally", companyName: "PARAS", watermark: 0, voucherTypes: ["Sales"], reportOnly: true }, { onBatch: async page => {
    assert.ok(page.documents.length <= 20);
    received += page.documents.length;
    for (const document of page.documents) ids.add(document.voucherGuid);
  } });
  for (const document of result.documents) ids.add(document.voucherGuid);
  assert.equal(received + result.documents.length, count);
  assert.equal(ids.size, count);
  assert.ok(result.documents.length <= 20);
  assert.equal(result.documentCount, count);
  assert.equal(result.maxAlterId, count);
  assert.equal(result.diagnostics.vouchersRead, count);
});

test("zero-result diagnostics distinguish empty export, type mismatch and missing required fields", async t => {
  for (const scenario of [
    { xml: "", expected: /no vouchers in Tally's export/ },
    { xml: '<VOUCHER><VOUCHERTYPENAME>GST SALE</VOUCHERTYPENAME></VOUCHER>', expected: /none matched.*Types returned by Tally: GST SALE/ },
    { xml: '<VOUCHER><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>1</VOUCHERNUMBER></VOUCHER>', expected: /missing a GUID, voucher number or valid date/ },
  ]) await t.test(scenario.expected.source, async t => {
    let requests = 0;
    t.mock.method(globalThis, "fetch", async () => new Response(++requests === 1
      ? '<ENVELOPE><COMPANY><NAME>PARAS</NAME><GUID>company</GUID></COMPANY></ENVELOPE>'
      : `<ENVELOPE>${scenario.xml}</ENVELOPE>`));
    const config = { bridgeId: "test", tallyUrl: "http://tally", companyName: "PARAS", watermark: 0, voucherTypes: ["Delivery Note", "Sales"], reportOnly: true };
    const result = await readChangedVouchers(config);
    assert.equal(result.documentCount, 0);
    assert.match(emptyReconciliationMessage(result, config), scenario.expected);
  });
});
