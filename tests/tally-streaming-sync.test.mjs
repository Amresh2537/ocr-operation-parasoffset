import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

test("streamed sync checkpoints only after all uploads and can retry partial failure", async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "paras-sync-test-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const uploads = [];
  let failSecondUpload = true;
  let exportType = "Sales";
  const upstream = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url === "/tally") {
      res.setHeader("Content-Type", "text/xml");
      if (body.includes("BridgeCompanies")) return res.end('<ENVELOPE><COMPANY><NAME>PARAS</NAME><GUID>company</GUID></COMPANY></ENVELOPE>');
      const vouchers = Array.from({ length: 41 }, (_, i) => `<VOUCHER><GUID>v-${i}</GUID><ALTERID>${100 - i}</ALTERID><DATE>20261102</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>${i}</VOUCHERNUMBER></VOUCHER>`);
      return res.end(`<ENVELOPE>${vouchers.join("").replaceAll('<VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>', `<VOUCHERTYPENAME>${exportType}</VOUCHERTYPENAME>`)}</ENVELOPE>`);
    }
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/dispatch/bridge/ingest") {
      const batch = JSON.parse(body);
      uploads.push(batch);
      if (failSecondUpload && uploads.length === 2) {
        res.statusCode = 503;
        return res.end(JSON.stringify({ error: "Simulated upload failure" }));
      }
      return res.end(JSON.stringify({ documentsRecorded: batch.documents.length, linesRecorded: 0 }));
    }
    res.end("{}");
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => upstream.close());
  const upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;
  const configFile = path.join(dataDir, "config.json");
  await writeFile(configFile, JSON.stringify({ bridgeId: "test", token: "test", appUrl: upstreamUrl, tallyUrl: `${upstreamUrl}/tally`, companyName: "PARAS", voucherTypes: ["Sales"], watermark: 10, reportOnly: true, autoSync: false }));
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const child = spawn(process.execPath, ["bridge/server.mjs"], {
    env: { ...process.env, TALLY_BRIDGE_DATA_DIR: dataDir, TALLY_BRIDGE_PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(async () => { child.kill(); if (child.exitCode === null && child.signalCode === null) await once(child, "exit"); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Bridge did not start")), 10_000);
    child.stdout.on("data", data => { if (String(data).includes("Paras Tally Bridge is running")) { clearTimeout(timer); resolve(); } });
    child.once("error", error => { clearTimeout(timer); reject(error); });
  });
  const sync = () => fetch(`http://127.0.0.1:${port}/api/sync`, { method: "POST", headers: { "X-Bridge-UI": "1" } });
  assert.equal((await sync()).status, 500);
  assert.equal(JSON.parse(await readFile(configFile, "utf8")).watermark, 10);
  assert.ok(uploads.every(batch => batch.maxAlterId === 10));
  uploads.length = 0;
  failSecondUpload = false;
  const response = await sync();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).sourceDocuments, 41);
  assert.deepEqual(uploads.map(batch => batch.documents.length), [20, 20, 1]);
  assert.deepEqual(uploads.map(batch => batch.maxAlterId), [10, 10, 100]);
  assert.equal(JSON.parse(await readFile(configFile, "utf8")).watermark, 100);
  exportType = "GST SALE";
  const uploadCount = uploads.length;
  const reconciliation = await fetch(`http://127.0.0.1:${port}/api/reconciliation`, { method: "POST", headers: { "X-Bridge-UI": "1" } });
  assert.equal(reconciliation.status, 500);
  assert.match((await reconciliation.json()).error, /41 vouchers.*none matched.*GST SALE/);
  assert.equal(uploads.length, uploadCount, "zero-source reconciliation must not upload an empty success batch");
  const failedConfig = JSON.parse(await readFile(configFile, "utf8"));
  assert.equal(failedConfig.watermark, 100);
  assert.ok(!failedConfig.lastReconciliationAt, "zero-source reconciliation cannot authorize cutover");
});
