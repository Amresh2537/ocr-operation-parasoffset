import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readChangedVouchers, sendBatch } from "../bridge/tally.mjs";

async function localServer(handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

test("reads changed Tally vouchers and keeps each inventory line independent", async (context) => {
  let requests = 0;
  let voucherRequest = "";
  const { server, url } = await localServer(async (request, response) => {
    requests += 1;
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (requests === 2) voucherRequest = Buffer.concat(chunks).toString("utf8");
    response.writeHead(200, { "Content-Type": "text/xml" });
    if (requests === 1) return response.end("<ENVELOPE><COMPANY><NAME>PARAS OFFSET PVT LTD</NAME><GUID>company-guid</GUID><ALTERID>99</ALTERID></COMPANY></ENVELOPE>");
    response.end(`<ENVELOPE><VOUCHER><GUID>voucher-716</GUID><MASTERID>71</MASTERID><ALTERID>12</ALTERID><DATE>20260929</DATE><VOUCHERTYPENAME>Delivery Note</VOUCHERTYPENAME><VOUCHERNUMBER>POPL/716/26-27</VOUCHERNUMBER><PARTYLEDGERNAME>ABC Publishers</PARTYLEDGERNAME><REFERENCE>PO-88</REFERENCE><ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Book A JOB 1201 S.No A-1</STOCKITEMNAME><ACTUALQTY>100 PCS</ACTUALQTY><BILLEDQTY>100 PCS</BILLEDQTY><AMOUNT>1000</AMOUNT></ALLINVENTORYENTRIES.LIST><ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Book B JOB 1202 LOT L-9</STOCKITEMNAME><ACTUALQTY>250 PCS</ACTUALQTY><BILLEDQTY>250 PCS</BILLEDQTY><AMOUNT>2500</AMOUNT></ALLINVENTORYENTRIES.LIST></VOUCHER><VOUCHER><GUID>irrelevant</GUID><ALTERID>14</ALTERID><DATE>20260929</DATE><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME><VOUCHERNUMBER>R-1</VOUCHERNUMBER></VOUCHER></ENVELOPE>`);
  });
  context.after(() => server.close());

  const batch = await readChangedVouchers({ bridgeId: "bridge-test", tallyUrl: url, companyName: "PARAS OFFSET PVT LTD", voucherTypes: ["Delivery Note", "Sales"], watermark: 10, reportOnly: true });
  assert.equal(batch.companyIdentity, "company-guid");
  assert.equal(batch.documents[0].voucherGuid, "voucher-716");
  assert.match(voucherRequest, /<SVCURRENTCOMPANY>PARAS OFFSET PVT LTD<\/SVCURRENTCOMPANY>/);
  assert.match(voucherRequest, /\$\$Number:\$AlterID &gt; 10/);
  assert.equal(batch.maxAlterId, 14, "watermark must advance over irrelevant changed voucher types too");
  assert.equal(batch.documents.length, 1);
  assert.equal(batch.documents[0].lines.length, 2, "one handled line must never hide another line on the voucher");
  assert.equal(batch.documents[0].lines[0].jobReference, "1201");
  assert.equal(batch.documents[0].lines[0].serialReference, "A-1");
  assert.equal(batch.documents[0].lines[1].jobReference, "1202");
  assert.equal(batch.documents[0].lines[1].lotReference, "L-9");
  assert.equal(batch.documents[0].lines[1].quantity, 250);
});

test("sends a batch with the locally generated bearer token", async (context) => {
  let authorization = "";
  const { server, url } = await localServer(async (request, response) => {
    authorization = request.headers.authorization;
    for await (const _chunk of request) { /* consume request */ }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end('{"documentsRecorded":1,"linesRecorded":2}');
  });
  context.after(() => server.close());
  const result = await sendBatch({ appUrl: url, token: "tly_test_token" }, { syncId: "test" });
  assert.equal(authorization, "Bearer tly_test_token");
  assert.equal(result.linesRecorded, 2);
});
