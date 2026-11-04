import './helpers/mock-tally-transport.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readChangedVouchers, sendBatch } from "../bridge/tally.mjs";
import { tallyExportForRequest } from './helpers/tally-export.mjs';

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
    const requestXml = Buffer.concat(chunks).toString("utf8");
    if (requests === 2) voucherRequest = requestXml;
    response.writeHead(200, { "Content-Type": "text/xml" });
    if (requests === 1) return response.end("<ENVELOPE><COMPANY><NAME>PARAS OFFSET PVT LTD</NAME><GUID>company-guid</GUID><ALTERID>99</ALTERID></COMPANY></ENVELOPE>");
    response.end(tallyExportForRequest(`<ENVELOPE><VOUCHER><GUID>voucher-716</GUID><MASTERID>71</MASTERID><ALTERID>12</ALTERID><DATE>20260929</DATE><VOUCHERTYPENAME>Delivery Note</VOUCHERTYPENAME><VOUCHERNUMBER>POPL/716/26-27</VOUCHERNUMBER><PARTYLEDGERNAME>ABC Publishers</PARTYLEDGERNAME><REFERENCE>PO-88</REFERENCE><ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Book A JOB 1201 S.No A-1</STOCKITEMNAME><ACTUALQTY>100 PCS</ACTUALQTY><BILLEDQTY>100 PCS</BILLEDQTY><AMOUNT>1000</AMOUNT></ALLINVENTORYENTRIES.LIST><ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Book B JOB 1202 LOT L-9</STOCKITEMNAME><ACTUALQTY>250 PCS</ACTUALQTY><BILLEDQTY>250 PCS</BILLEDQTY><AMOUNT>2500</AMOUNT></ALLINVENTORYENTRIES.LIST></VOUCHER><VOUCHER><GUID>irrelevant</GUID><ALTERID>14</ALTERID><DATE>20260929</DATE><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME><VOUCHERNUMBER>R-1</VOUCHERNUMBER></VOUCHER></ENVELOPE>`, requestXml));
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
  const result = await sendBatch({ appUrl: url, token: "tly_test_token" }, { syncId: "test", documents: [{}] });
  assert.equal(authorization, "Bearer tly_test_token");
  assert.equal(result.linesRecorded, 2);
});

test("upload timeout aborts the request and allows a later retry", async (context) => {
  let attempts = 0;
  context.mock.method(AbortSignal, "timeout", (milliseconds) => {
    assert.equal(milliseconds, 290_000);
    return AbortSignal.abort(new DOMException("Upload timed out", "TimeoutError"));
  });
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    attempts += 1;
    if (attempts === 1) options.signal.throwIfAborted();
    return Response.json({ documentsRecorded: 1, linesRecorded: 2 });
  });
  const config = { appUrl: "https://app.example", token: "test" };
  const batch = { documents: [{}] };
  await assert.rejects(sendBatch(config, batch), { name: "TimeoutError" });
  assert.equal((await sendBatch(config, batch)).documentsRecorded, 1);
});

test("invalid or incomplete acknowledgements cannot advance the sync", async (context) => {
  const replies = [
    new Response("<html>proxy error</html>"),
    Response.json({}),
    Response.json({ documentsRecorded: 0, linesRecorded: 0 }),
    Response.json({ duplicate: true, status: "RECEIVING" }),
    Response.json({ documentsRecorded: 1, linesRecorded: 0, staleDocuments: 1, alreadyKnownDocuments: 1 }),
  ];
  context.mock.method(globalThis, "fetch", async () => replies.shift());
  const config = { appUrl: "https://app.example", token: "test" };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await assert.rejects(sendBatch(config, { documents: [{}, {}, {}] }), /acknowledge|acknowledgement/);
  }
  assert.equal((await sendBatch(config, { documents: [{}, {}, {}] })).alreadyKnownDocuments, 1);
});
