import './helpers/mock-tally-transport.mjs';
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readChangedVouchers } from "../bridge/tally.mjs";
import { tallyExportForRequest } from './helpers/tally-export.mjs';

const companiesXml = await readFile(new URL("../fixtures/tally-section11-companies.xml", import.meta.url), "utf8");
const vouchersXml = await readFile(new URL("../fixtures/tally-section11-vouchers.xml", import.meta.url), "utf8");
const expected = JSON.parse(await readFile(new URL("../fixtures/tally-section11-expected.json", import.meta.url), "utf8"));

test("Section 11 XML fixture maps chalan, S.No, JOB, quantity and client from Tally fields", async (context) => {
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push(Buffer.concat(chunks).toString("utf8"));
    response.writeHead(200, { "Content-Type": "text/xml; charset=utf-8" });
    response.end(requests.length === 1 ? companiesXml : tallyExportForRequest(vouchersXml, requests.at(-1)));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => server.close());

  const batch = await readChangedVouchers({
    bridgeId: "fixture-bridge",
    tallyUrl: `http://127.0.0.1:${server.address().port}`,
    companyName: expected.company,
    voucherTypes: ["Delivery Note", "Sales"],
    watermark: expected.watermarkBefore,
    reportOnly: true,
  });
  assert.equal(batch.companyIdentity, expected.companyGuid);
  assert.equal(batch.maxAlterId, expected.maxAlterId);
  assert.match(requests[1], /<SVCURRENTCOMPANY>PARAS OFFSET PVT LTD<\/SVCURRENTCOMPANY>/);
  assert.match(requests[1], /\$\$Number:\$AlterID &gt; 100/);

  const document = batch.documents.find((item) => item.voucherNumber === expected.document.voucherNumber);
  assert.ok(document);
  for (const field of ["voucherGuid", "voucherNumber", "voucherTypeName", "date", "partyName", "challanNo"]) {
    assert.equal(document[field], expected.document[field], field);
  }
  assert.equal(document.lines.length, expected.document.lines.length);
  for (const [index, line] of document.lines.entries()) {
    for (const field of ["jobReference", "serialReference", "quantity", "unit", "challanNo"]) {
      assert.equal(line[field], expected.document.lines[index][field], `line ${index + 1} ${field}`);
    }
  }
  assert.equal(batch.documents.find((item) => item.voucherNumber === expected.optionalVoucher)?.isOptional, true);
  assert.equal(batch.documents.find((item) => item.voucherNumber === expected.cancelledVoucher)?.isCancelled, true);
});
