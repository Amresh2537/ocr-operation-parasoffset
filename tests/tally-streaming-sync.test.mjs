import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { tallyExportForRequest } from './helpers/tally-export.mjs';

test("streamed sync checkpoints only after all uploads and can retry partial failure", async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "paras-sync-test-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const uploads = [];
  let maintenanceCalls = 0;
  let failSecondUpload = true;
  let exportType = "Sales";
  let newestAlterId = 100;
  let maintenanceGate = null;
  let companyGate = null;
  const upstream = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url === "/tally") {
      res.setHeader("Content-Type", "text/xml");
      if (body.includes("BridgeCompanies")) {
        if (companyGate) {
          const gate = companyGate;
          companyGate = null;
          gate.started();
          await gate.wait;
        }
        return res.end('<ENVELOPE><COMPANY><NAME>PARAS</NAME><GUID>company</GUID></COMPANY></ENVELOPE>');
      }
      const vouchers = Array.from({ length: 41 }, (_, i) => `<VOUCHER><GUID>v-${i}</GUID><ALTERID>${newestAlterId - i}</ALTERID><DATE>20261102</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><VOUCHERNUMBER>${i}</VOUCHERNUMBER></VOUCHER>`);
      return res.end(tallyExportForRequest(`<ENVELOPE>${vouchers.join("").replaceAll('<VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>', `<VOUCHERTYPENAME>${exportType}</VOUCHERTYPENAME>`)}</ENVELOPE>`, body));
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
    if (req.url.startsWith('/api/dispatch/bridge/maintenance')) {
      maintenanceCalls++;
      if (maintenanceGate) {
        const gate = maintenanceGate;
        maintenanceGate = null;
        gate.started();
        await gate.wait;
      }
      return res.end(JSON.stringify({ processed: maintenanceCalls <= 3 ? [{ id: String(maintenanceCalls), state: 'READY_TO_POST' }] : [] }));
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
  const child = spawn(process.execPath, [process.env.TEST_TALLY_BRIDGE_ENTRY || "bridge/server.mjs"], {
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
  let started, release;
  const companyStarted = new Promise(resolve => { started = resolve; });
  companyGate = { started, wait: new Promise(resolve => { release = resolve; }) };
  const pendingSync = sync();
  await companyStarted;
  try {
    const live = await (await fetch(`http://127.0.0.1:${port}/api/status`)).json();
    assert.equal(live.running, true);
    assert.equal(live.stage, 'company');
    assert.equal(live.finishedAt, null);
    assert.ok(live.elapsedSeconds >= 0);
    assert.equal((await sync()).status, 409, 'A second sync cannot run while the first is waiting on Tally');
  } finally { release(); }
  const response = await pendingSync;
  assert.equal(response.status, 200);
  assert.equal((await response.json()).sourceDocuments, 41);
  assert.ok(maintenanceCalls >= 1, 'Processing starts independently as source pages are received');
  assert.ok(uploads.every(batch => batch.deferProcessing), 'Source acknowledgements do not wait for ERP matching');
  assert.deepEqual(uploads.map(batch => batch.documents.length), [20, 20, 1]);
  assert.deepEqual(uploads.map(batch => batch.maxAlterId), [10, 10, 100]);
  assert.equal(JSON.parse(await readFile(configFile, "utf8")).watermark, 100);
  const status = await (await fetch(`http://127.0.0.1:${port}/api/status`)).json();
  assert.equal(status.running, false);
  assert.equal(status.bridgeVersion, '1.0.12');
  assert.equal(status.uploaded, 41);
  assert.equal(status.fetched, 41);
  assert.equal(status.stage, 'complete');
  assert.ok(!('token' in status) && !('configPath' in status));
  const saved = JSON.parse(await readFile(configFile, 'utf8'));
  assert.equal(saved.token, 'test');
  assert.equal(saved.bridgeId, 'test');
  // A blocked historical connection cannot block a live request or overwrite
  // the live checkpoint when its older configuration snapshot finishes later.
  const historicalStarted = new Promise(resolve => { started = resolve; });
  companyGate = { started, wait: new Promise(resolve => { release = resolve; }) };
  const historical = fetch(`http://127.0.0.1:${port}/api/backfill`, { method: 'POST', headers: { 'X-Bridge-UI': '1' } });
  await historicalStarted;
  newestAlterId = 200;
  try {
    const simultaneous = await (await fetch(`http://127.0.0.1:${port}/api/status`)).json();
    assert.equal(simultaneous.lanes.BACKFILL.running, true);
    const secondHistorical = await fetch(`http://127.0.0.1:${port}/api/backfill`, { method: 'POST', headers: { 'X-Bridge-UI': '1' } });
    assert.equal(secondHistorical.status, 409);
    assert.equal((await sync()).status, 200, 'Current fetch completes while backfill is paused');
    assert.equal(JSON.parse(await readFile(configFile, 'utf8')).watermark, 200);
  } finally { release(); }
  assert.equal((await historical).status, 200);
  const concurrentConfig = JSON.parse(await readFile(configFile, 'utf8'));
  assert.equal(concurrentConfig.watermark, 200);
  assert.equal(concurrentConfig.backfillComplete, true);
  assert.ok(concurrentConfig.backfillCursor);

  const erpStarted = new Promise(resolve => { started = resolve; });
  maintenanceGate = { started, wait: new Promise(resolve => { release = resolve; }) };
  try {
    const sourceRequest = sync();
    await erpStarted;
    assert.equal((await sourceRequest).status, 200, 'A slow ERP queue cannot delay the source acknowledgement');
    const pendingErp = await (await fetch(`http://127.0.0.1:${port}/api/status`)).json();
    assert.equal(pendingErp.processing.LIVE, true);
    assert.equal((await sync()).status, 200, 'A further current-data fetch is allowed during ERP processing');
  } finally { release(); }
  // Bootstrap establishes a new live change fence. A historical worker that
  // started before that fence must not advance an obsolete document cursor.
  const beforeBootstrap = JSON.parse(await readFile(configFile, 'utf8'));
  await writeFile(configFile, JSON.stringify({ ...beforeBootstrap, watermark: 0, cutoverAt: null,
    backfillComplete: false, backfillStarted: false, backfillCursor: null }));
  const oldHistoryStarted = new Promise(resolve => { started = resolve; });
  companyGate = { started, wait: new Promise(resolve => { release = resolve; }) };
  const oldHistory = fetch(`http://127.0.0.1:${port}/api/backfill`, { method: 'POST', headers: { 'X-Bridge-UI': '1' } });
  await oldHistoryStarted;
  try {
    const bootstrapped = await sync();
    assert.equal(bootstrapped.status, 200);
    assert.ok(JSON.parse(await readFile(configFile, 'utf8')).backfillGeneration);
  } finally { release(); }
  assert.equal((await oldHistory).status, 200);
  const afterBootstrap = JSON.parse(await readFile(configFile, 'utf8'));
  assert.equal(afterBootstrap.watermark, 200);
  assert.equal(afterBootstrap.backfillCursor, null);
  assert.equal(afterBootstrap.backfillComplete, false, 'History must rescan records skipped before the live fence existed');
  exportType = "GST SALE";
  const uploadCount = uploads.length;
  const reconciliation = await fetch(`http://127.0.0.1:${port}/api/reconciliation`, { method: "POST", headers: { "X-Bridge-UI": "1" } });
  assert.equal(reconciliation.status, 500);
  assert.match((await reconciliation.json()).error, /41 vouchers.*none matched.*GST SALE/);
  assert.equal(uploads.length, uploadCount, "zero-source reconciliation must not upload an empty success batch");
  const failedConfig = JSON.parse(await readFile(configFile, "utf8"));
  assert.equal(failedConfig.watermark, 200);
  assert.ok(!failedConfig.lastReconciliationAt, "zero-source reconciliation cannot authorize cutover");
  const failedStatus = await (await fetch(`http://127.0.0.1:${port}/api/status`)).json();
  assert.equal(failedStatus.running, false);
  assert.equal(failedStatus.stage, 'failed');
  assert.match(failedStatus.message, /none matched/);
});
