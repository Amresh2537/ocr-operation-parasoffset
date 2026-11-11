import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configPath, loadConfig, rotateToken, saveConfig, updateConfig } from "./config.mjs";
import { BRIDGE_VERSION, emptyReconciliationMessage, readChangedVouchers, sendBatch, testTally } from "./tally.mjs";
import { voucherBatches } from "./batches.mjs";

const directory = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.TALLY_BRIDGE_PORT || 8787);
const running = { LIVE: false, BACKFILL: false };
const laneProgress = {};
let processingRunning = { LIVE: false, BACKFILL: false };
const anySyncRunning = () => running.LIVE || running.BACKFILL;
const workersBusy = () => anySyncRunning() || processingRunning.LIVE || processingRunning.BACKFILL;
const laneFor = mode => mode === 'LIVE' ? 'LIVE' : 'BACKFILL';
let autoSyncTimer = null;
let nextAutoSyncAt = null;
let commandPolling = false;
let syncProgress = { running: false, stage: 'idle', message: 'No sync running', uploaded: 0, fetched: 0 };
let lastProgressLogAt = 0;

function reportSyncProgress(update) {
  const changedStage = update.stage && update.stage !== syncProgress.stage;
  syncProgress = { ...syncProgress, ...(changedStage ? { bytes: 0 } : {}), ...update, updatedAt: new Date().toISOString() };
  if (changedStage || Date.now() - lastProgressLogAt > 5000) {
    console.log(`[sync] ${syncProgress.message}${update.bytes ? ` (${Math.round(update.bytes / 1024)} KB downloaded)` : ''}`);
    lastProgressLogAt = Date.now();
  }
}

function syncInterval(config) {
  const minutes = Number(config.syncIntervalMinutes);
  return Math.min(1440, Math.max(1, Number.isFinite(minutes) ? minutes : 1));
}

function localDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function canAutoSync(config) {
  return config.autoSync !== false && Boolean(config.appUrl?.trim() && config.tallyUrl?.trim() && config.companyName?.trim() && config.voucherTypes?.length);
}

function canConnect(config) {
  return Boolean(config.appUrl?.trim() && config.tallyUrl?.trim() && config.companyName?.trim() && config.voucherTypes?.length);
}

async function sendHeartbeat(config, status, attemptedAt, error = "") {
  if (!config.appUrl?.trim() || !config.token || !config.companyName?.trim()) return;
  try {
    await fetch(new URL("/api/dispatch/bridge/heartbeat", config.appUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.token}` },
      body: JSON.stringify({ bridgeId: config.bridgeId, company: config.companyName, status, attemptedAt, successfulAt: config.lastSuccessfulSyncAt || null, error, consecutiveFailures: config.consecutiveFailures || 0, watermark: config.watermark || 0 }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (heartbeatError) { console.error(`[heartbeat] ${heartbeatError.message || heartbeatError}`); }
}

async function performSync(trigger = "manual", mode = "LIVE") {
  const lane = laneFor(mode);
  if (running[lane]) {
    const error = new Error(`A ${lane.toLowerCase()} sync is already running.`);
    error.code = "SYNC_RUNNING";
    throw error;
  }
  running[lane] = true;
  const progress = update => {
    laneProgress[lane] = { ...laneProgress[lane], ...update, mode, updatedAt: new Date().toISOString() };
    reportSyncProgress(update);
  };
  const attemptedAt = new Date().toISOString();
  const startedMs = Date.now();
  progress({ running: true, stage: 'starting', message: 'Starting Tally sync', startedAt: attemptedAt, finishedAt: null, uploaded: 0, fetched: 0, indexed: 0, bytes: 0, error: '' });
  try {
    const config = await loadConfig();
    processingArmed = true;
    if (mode === 'BACKFILL') await updateConfig({ backfillStarted: true });
    const reconciliation = mode === "RECONCILIATION";
    const historical = lane === 'BACKFILL';
    let watermark = historical ? 0 : Number(config.watermark) || 0;
    const firstLive = !historical && !watermark && !config.cutoverAt;
    let result = null;
    let uploaded = 0;
    // Export order is not guaranteed. Intermediate uploads must not move either
    // watermark past vouchers that have not been read/acknowledged yet.
    const upload = async (page, maxAlterId = watermark) => {
      progress({ stage: 'upload', message: `Uploading ${page.documents.length} vouchers to the application`, uploaded });
      result = await sendBatch(config, { ...page, syncId: randomUUID(), syncMode: mode, deferProcessing: true, reportOnly: reconciliation || config.reportOnly !== false, previousAlterId: watermark, maxAlterId });
      uploaded += page.documents.length;
      void processQueue(lane, reconciliation ? { ...config, reportOnly: true } : config);
      progress({ stage: 'uploaded', message: `${uploaded} source vouchers acknowledged`, uploaded });
      console.log(`[sync] ${uploaded} source vouchers acknowledged; ${maxAlterId === watermark ? "export checkpoint pending" : "export complete"}.`);
    };
    const batch = await readChangedVouchers({ ...config, watermark, reportOnly: reconciliation || config.reportOnly !== false }, {
      onBatch: upload, onProgress: progress,
      // A new installation starts with today's documents; the independent worker
      // receives the rest of the April history without delaying current entries.
      ...(firstLive ? { documentsFrom: localDateKey(new Date()) } : {}),
      ...(mode === 'BACKFILL' ? { afterDocument: config.backfillCursor, maxDocuments: 200 } : {}),
    });
    console.log(`[sync] Read ${batch.diagnostics.vouchersRead} Tally vouchers; ${batch.diagnostics.matchingType} matched configured types; ${batch.documentCount} source documents. Types: ${batch.diagnostics.voucherTypes.join(", ") || "none"}.`);
    if (reconciliation && !batch.documentCount) throw new Error(emptyReconciliationMessage(batch, config));
    const chunks = voucherBatches(batch.documents);
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index];
      const last = index === chunks.length - 1;
      await upload({ ...batch, documents: chunk }, last ? batch.maxAlterId : watermark);
    }
    watermark = batch.maxAlterId;
    const finishedAt = new Date().toISOString();
    const next = await updateConfig(current => ({
      ...current,
      ...(historical ? {} : { watermark: Math.max(Number(current.watermark) || 0, watermark),
        cutoverAt: current.cutoverAt || finishedAt, lastSuccessfulSyncAt: finishedAt }),
      ...(firstLive ? { backfillGeneration: randomUUID(), backfillCursor: null, backfillComplete: false } : {}),
      ...(mode === 'BACKFILL' && current.backfillGeneration === config.backfillGeneration ? { backfillCursor: batch.resumeCursor, backfillComplete: !batch.hasMore,
        lastBackfillAt: finishedAt, backfillError: '' } : {}),
      ...(reconciliation ? { lastReconciliationAt: finishedAt } : {}),
      companyIdentity: batch.companyIdentity,
      lastSyncAttemptAt: attemptedAt, lastSyncError: '', consecutiveFailures: 0,
      lastSyncResult: { ...result, trigger, mode, uploaded, diagnostics: batch.diagnostics },
    }));
    await sendHeartbeat(next, 'HEALTHY', attemptedAt);
    // Processing runs independently of source export, including between syncs.
    void processQueue(lane, reconciliation ? { ...next, reportOnly: true } : next);
    progress({ stage: 'complete', message: `Source sync completed. ${uploaded} vouchers acknowledged; ERP processing continues independently.`, uploaded });
    return { message: reconciliation ? "Full report-only reconciliation completed." : "Sync completed successfully.", sourceDocuments: batch.documentCount, watermark: next.watermark, elapsedMs: Date.now() - startedMs, result, hasMore: batch.hasMore };
  } catch (error) {
    progress({ stage: 'failed', message: String(error.message || error), error: String(error.message || error) });
    const failed = await updateConfig(current => ({ ...current, lastSyncAttemptAt: attemptedAt,
      lastSyncError: String(error.message || error).slice(0, 1000),
      ...(lane === 'BACKFILL' ? { backfillError: String(error.message || error).slice(0, 1000) } : {}),
      consecutiveFailures: Number(current.consecutiveFailures || 0) + 1 }));
    await sendHeartbeat(failed, "FAILED", attemptedAt, failed.lastSyncError);
    throw error;
  } finally {
    running[lane] = false;
    laneProgress[lane] = { ...laneProgress[lane], running: false, finishedAt: new Date().toISOString() };
    syncProgress = { ...syncProgress, running: false, finishedAt: new Date().toISOString() };
  }
}

async function pollDashboardCommand() {
  if (commandPolling) return;
  commandPolling = true;
  let command = null;
  let config = null;
  try {
    config = await loadConfig();
    if (!canConnect(config)) return;
    const url = new URL("/api/dispatch/bridge/command", config.appUrl);
    url.searchParams.set("bridgeId", config.bridgeId);
    url.searchParams.set('modes', [...(!running.LIVE ? ['LIVE'] : []), ...(!running.BACKFILL ? ['BACKFILL', 'RECONCILIATION'] : [])].join(','));
    const response = await fetch(url, { headers: { Authorization: `Bearer ${config.token}` }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Dashboard command poll returned HTTP ${response.status}.`);
    command = (await response.json()).command;
    if (!command) return;
    void (async () => {
      let status = 'COMPLETED', error = '';
      try { await performSync('dashboard', command.mode); }
      catch (syncError) { status = 'FAILED'; error = String(syncError.message || syncError).slice(0, 1000); }
      await fetch(new URL('/api/dispatch/bridge/command', config.appUrl), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.token}` }, body: JSON.stringify({ bridgeId: config.bridgeId, commandId: command.commandId, status, error }), signal: AbortSignal.timeout(10_000) });
    })().catch(error => console.error(`[dashboard-sync] ${error.message || error}`));
  } catch (error) { console.error(`[dashboard-sync] ${error.message || error}`); }
  finally { commandPolling = false; }
}

async function processQueue(lane, config) {
  if (processingRunning[lane] || !canConnect(config)) return;
  processingRunning[lane] = true;
  try {
    const url = new URL('/api/dispatch/bridge/maintenance', config.appUrl);
    url.searchParams.set('mode', lane);
    url.searchParams.set('bridgeId', config.bridgeId);
    url.searchParams.set('company', config.companyName);
    url.searchParams.set('automatic', config.reportOnly === false ? '1' : '0');
    const startedMs = Date.now();
    const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${config.token}` }, signal: AbortSignal.timeout(290_000) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `Processing returned HTTP ${response.status}.`);
    laneProgress[lane] = { ...laneProgress[lane], processingError: '', processingResult: result, processingElapsedMs: Date.now() - startedMs, processedAt: new Date().toISOString() };
  } catch (error) {
    laneProgress[lane] = { ...laneProgress[lane], processingError: String(error.message || error) };
    console.error(`[processing:${lane}] ${error.message || error}`);
  } finally { processingRunning[lane] = false; }
}

// Each worker owns its lock. Slow ERP requests and historical exports never hold
// the current-source lock. Retry persisted backfill chunks after process restarts.
let backgroundTickRunning = false;
let processingArmed = false;
async function backgroundTick() {
  if (backgroundTickRunning) return;
  backgroundTickRunning = true;
  try {
    const config = await loadConfig();
    if (!canConnect(config)) return;
    if (!canAutoSync(config) && !processingArmed && !config.backfillStarted) return;
    void processQueue('LIVE', config);
    void processQueue('BACKFILL', config);
    if (!running.BACKFILL && !config.backfillComplete && (canAutoSync(config) || config.backfillStarted)) {
      void performSync('automatic', 'BACKFILL').catch(error => console.error(`[backfill] ${error.message || error}`));
    }
  } finally { backgroundTickRunning = false; }
}
setInterval(() => backgroundTick().catch(error => console.error(`[workers] ${error.message || error}`)), 2000).unref?.();

function scheduleAutoSync(config) {
  if (autoSyncTimer) clearInterval(autoSyncTimer);
  autoSyncTimer = null;
  nextAutoSyncAt = null;
  if (!canAutoSync(config)) return;
  const intervalMs = syncInterval(config) * 60_000;
  nextAutoSyncAt = new Date(Date.now() + intervalMs).toISOString();
  autoSyncTimer = setInterval(() => {
    nextAutoSyncAt = new Date(Date.now() + intervalMs).toISOString();
    performSync("automatic").catch((error) => console.error(`[auto-sync] ${new Date().toISOString()} ${error.message || error}`));
  }, intervalMs);
  autoSyncTimer.unref?.();
  if (!running.LIVE) void performSync('automatic').catch(error => console.error(`[auto-sync] ${error.message || error}`));
}

setInterval(() => {
  pollDashboardCommand().catch((error) => console.error(`[dashboard-sync] ${error.message || error}`));
  const now = new Date();
  loadConfig().then(async (config) => {
    const today = localDateKey(now);
    if (!canAutoSync(config) || running.BACKFILL || now.getHours() !== 2 || config.lastReconciliationAttemptDate === today) return;
    await updateConfig({ lastReconciliationAttemptDate: today });
    performSync("nightly", "RECONCILIATION").catch((error) => console.error(`[nightly-reconciliation] ${error.message || error}`));
  }).catch((error) => console.error(`[nightly-reconciliation] ${error.message || error}`));
}, 30_000).unref?.();

function json(response, status, value) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  response.end(JSON.stringify(value));
}

async function requestBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error("Request is too large.");
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

function localUiRequest(request) {
  return request.headers["x-bridge-ui"] === "1";
}

async function handle(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || "127.0.0.1"}`);
  if (request.method === 'GET' && url.pathname === '/api/status') {
    return json(response, 200, { ...syncProgress, running: anySyncRunning(), lanes: laneProgress, processing: processingRunning, bridgeVersion: BRIDGE_VERSION,
      elapsedSeconds: syncProgress.startedAt ? Math.floor((new Date(syncProgress.finishedAt || Date.now()) - new Date(syncProgress.startedAt)) / 1000) : 0,
    });
  }
  if (request.method === "GET" && url.pathname === "/") {
    const html = (await readFile(path.join(directory, "index.html"), "utf8")).replace("</body>", '<script src="/controls.js"></script></body>');
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'", "X-Frame-Options": "DENY" });
    return response.end(html);
  }
  if (request.method === "GET" && url.pathname === "/controls.js") {
    const script = await readFile(path.join(directory, "controls.js"));
    response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    return response.end(script);
  }
  if (request.method === "GET" && url.pathname === "/paras-offset-logo.png") {
    let logo;
    try { logo = await readFile(path.join(directory, "paras-offset-logo.png")); }
    catch { logo = await readFile(path.join(directory, "..", "public", "paras-offset-logo.png")); }
    response.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff" });
    return response.end(logo);
  }
  if (request.method === "GET" && url.pathname === "/api/config") {
    return json(response, 200, { ...(await loadConfig()), configPath, syncRunning: anySyncRunning(), running, nextAutoSyncAt });
  }
  if (request.method === "POST" && !localUiRequest(request)) return json(response, 403, { error: "Local bridge UI header required." });
  if (request.method === "POST" && url.pathname === "/api/config") {
    if (workersBusy()) return json(response, 409, { error: "Wait for the current sync to finish before changing the Tally source or bridge settings." });
    const current = await loadConfig();
    const input = await requestBody(request);
    const next = {
      ...current,
      appUrl: String(input.appUrl || "").trim().replace(/\/$/, ""),
      tallyUrl: String(input.tallyUrl || "").trim().replace(/\/$/, ""),
      companyName: String(input.companyName || "").trim(),
      voucherTypes: String(input.voucherTypes || "").split(",").map((item) => item.trim()).filter(Boolean).slice(0, 20),
      reportOnly: input.reportOnly !== false,
      autoSync: input.autoSync !== false,
      syncIntervalMinutes: Math.min(1440, Math.max(1, Number(input.syncIntervalMinutes) || 1)),
    };
    if (!/^https?:\/\//i.test(next.appUrl) || !/^https?:\/\//i.test(next.tallyUrl)) return json(response, 400, { error: "Enter valid hosted-app and Tally HTTP URLs." });
    if (!next.voucherTypes.length) return json(response, 400, { error: "Enter at least one finalized Tally voucher type." });
    const sourceChanged = next.companyName !== current.companyName || next.tallyUrl !== current.tallyUrl || next.voucherTypes.join("|") !== current.voucherTypes.join("|");
    if (current.reportOnly !== false && next.reportOnly === false) {
      next.backfillComplete = false;
      next.backfillCursor = null;
      next.backfillGeneration = randomUUID();
    }
    if (sourceChanged) {
      next.watermark = 0;
      next.backfillComplete = false;
      next.backfillStarted = false;
      next.backfillCursor = null;
      next.companyIdentity = "";
      next.cutoverAt = null;
      next.lastReconciliationAt = null;
      next.reportOnly = true;
    }
    await saveConfig(next);
    scheduleAutoSync(next);
    return json(response, 200, { message: "Bridge settings saved.", config: next });
  }
  if (request.method === "POST" && url.pathname === "/api/token/rotate") {
    if (workersBusy()) return json(response, 409, { error: 'Wait for the active workers before rotating the bridge token.' });
    const config = await rotateToken();
    return json(response, 200, { message: "A new bridge token was generated. Update the hosted application secret before syncing.", token: config.token });
  }
  if (request.method === "POST" && url.pathname === "/api/tally/test") {
    const result = await testTally(await loadConfig());
    return json(response, 200, result);
  }
  if (request.method === "POST" && url.pathname === "/api/sync") {
    try {
      return json(response, 200, await performSync("manual"));
    } catch (error) {
      if (error.code === "SYNC_RUNNING") return json(response, 409, { error: error.message });
      throw error;
    }
  }
  if (request.method === "POST" && url.pathname === "/api/backfill") {
    try { return json(response, 200, await performSync("manual", "BACKFILL")); }
    catch (error) { if (error.code === "SYNC_RUNNING") return json(response, 409, { error: error.message }); throw error; }
  }
  if (request.method === "POST" && url.pathname === "/api/reconciliation") {
    try { return json(response, 200, await performSync("manual", "RECONCILIATION")); }
    catch (error) { if (error.code === "SYNC_RUNNING") return json(response, 409, { error: error.message }); throw error; }
  }
  if (request.method === "POST" && url.pathname === "/api/cutover") {
    const config = await loadConfig();
    if (!config.reportOnly || !config.lastReconciliationAt || Date.now() - new Date(config.lastReconciliationAt).getTime() > 24 * 60 * 60_000) return json(response, 409, { error: "Complete a report-only full reconciliation within the last 24 hours before setting the live cutover watermark." });
    if (workersBusy()) return json(response, 409, { error: "Wait for the current sync to finish." });
    const snapshot = await readChangedVouchers({ ...config, watermark: 0, reportOnly: true }, { onBatch: async () => {} });
    if (config.companyIdentity && config.companyIdentity !== snapshot.companyIdentity) return json(response, 409, { error: "Tally company identity changed since the reconciliation. Run the report-only reconciliation again." });
    const next = { ...config, watermark: snapshot.maxAlterId, companyIdentity: snapshot.companyIdentity, cutoverAt: new Date().toISOString() };
    await saveConfig(next);
    return json(response, 200, { message: "Live watermark set to current Tally ALTERID after report-only reconciliation.", watermark: next.watermark });
  }
  return json(response, 404, { error: "Not found." });
}

const server = createServer((request, response) => {
  handle(request, response).catch((error) => json(response, 500, { error: String(error.message || error), code: error.code || "BRIDGE_ERROR" }));
});

server.listen(port, "127.0.0.1", async () => {
  const config = await loadConfig();
  scheduleAutoSync(config);
  console.log(`Paras Tally Bridge is running at http://127.0.0.1:${port}`);
  console.log(`Configuration: ${configPath}`);
  console.log(`Bridge ID: ${config.bridgeId}`);
  console.log(canAutoSync(config) ? `Automatic sync enabled every ${syncInterval(config)} minutes.` : "Automatic sync waits for completed bridge settings.");
  console.log("Open the local control panel to copy the generated token and configure the first sync.");
});
