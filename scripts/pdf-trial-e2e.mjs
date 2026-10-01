import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import OpenAI from "openai";
import { MongoClient } from "mongodb";
import { createSessionJwt } from "../src/lib/jwt-session.mjs";
import { sessionSecret } from "../src/lib/session-secret.mjs";
import { extractionJsonSchema, extractionResultSchema } from "../src/lib/extraction-schema.js";
import { EXTRACTION_PROMPT } from "../src/lib/prompt.js";
import { propagateProductionDates } from "../src/lib/production-date.mjs";

if (process.env.PDF_ERP_WRITE_MODE !== "trial") throw new Error("Set PDF_ERP_WRITE_MODE=trial before running this test.");
if (!process.env.MONGODB_URI || !process.env.OPENAI_API_KEY) throw new Error("MongoDB and OpenAI test credentials are required.");

async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const runId = randomUUID().slice(0, 8);
const sourceDbName = `paras_pdf_extraction_e2e_${runId}`;
const trialDbName = `paras_pdf_extraction_e2e_saves_${runId}`;
const pdf = await readFile(new URL("../fixtures/pdf-extraction/printing-cd4c.pdf", import.meta.url));
const started = performance.now();
const response = await new OpenAI({ apiKey: process.env.OPENAI_API_KEY }).responses.create({
  model: process.env.OPENAI_MODEL || "gpt-5.6-luna", store: false, max_output_tokens: 16000,
  instructions: EXTRACTION_PROMPT,
  input: [{ role: "user", content: [{ type: "input_file", filename: "printing-cd4c.pdf", file_data: `data:application/pdf;base64,${pdf.toString("base64")}` }] }],
  text: { format: { type: "json_schema", name: "production_register", strict: true, schema: extractionJsonSchema } },
});
if (response.status !== "completed" || !response.output_text) throw new Error(`OpenAI extraction did not complete: ${response.status}`);
const extracted = extractionResultSchema.parse(JSON.parse(response.output_text));
const entry = propagateProductionDates(extracted.entries)[0];
if (!entry || entry.quantity !== 123 || entry.workDate !== "2026-08-29" || !/print/i.test(entry.processType || "") || !/CD.?102.?4/i.test(entry.sourceMachineName || "")) {
  throw new Error(`Fixture extraction mismatch: ${JSON.stringify({ rows: extracted.entries.length, quantity: entry?.quantity, date: entry?.workDate, process: entry?.processType, machine: entry?.sourceMachineName })}`);
}
const extractionMs = Math.round(performance.now() - started);

const mongo = new MongoClient(process.env.MONGODB_URI);
let app;
try {
  await mongo.connect();
  const sourceDb = mongo.db(sourceDbName);
  const trialDb = mongo.db(trialDbName);
  const fileId = (await sourceDb.collection("files").insertOne({ name: "printing-cd4c.pdf", driveFileId: `fixture-${runId}`, modifiedTime: new Date().toISOString(), status: "EXTRACTED", entryCount: 1, createdAt: new Date(), updatedAt: new Date() })).insertedId;
  const entryId = (await sourceDb.collection("entries").insertOne({ ...entry, fileId, fileName: "printing-cd4c.pdf", driveFileId: `fixture-${runId}`, rowIndex: 0, documentComplete: extracted.complete, originalSource: entry, extractionConfidence: entry.extractionConfidence, status: "PENDING_REVIEW", reviewed: false, createdAt: new Date(), updatedAt: new Date() })).insertedId;
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, MONGODB_DB: sourceDbName, PDF_TRIAL_MONGODB_DB: trialDbName, PDF_ERP_WRITE_MODE: "trial" },
    stdio: "ignore",
  });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { const ping = await fetch(origin, { signal: AbortSignal.timeout(1000) }); if (ping.status) break; }
    catch { await new Promise((resolve) => setTimeout(resolve, 500)); }
    if (attempt === 59) throw new Error("Trial app did not start.");
  }
  const token = createSessionJwt({ userId: `pdf-e2e-${runId}`, phone: "919999999999" }, sessionSecret());
  const headers = { Cookie: `paras_erp_session=${token}`, "Content-Type": "application/json" };
  const body = {
    jobNumber: entry.jobNumber, jobCardNumber: 933, clientName: entry.clientName,
    jobName: entry.jobName, jobNameSearch: entry.jobNameSearch, reference: entry.reference,
    sourceMachineName: entry.sourceMachineName, shift: entry.shift, processType: entry.processType,
    colour: entry.colour, printSpec: entry.printSpec, workDate: entry.workDate, quantity: entry.quantity,
    unit: entry.unit, side: entry.side, operator: entry.operator,
    selectedOperationId: 15723, actualMachineId: 5,
    remarks: "Synthetic PDF fixture trial verification", reviewNote: "Synthetic PDF page checked for trial test.", warningAccepted: true,
  };
  const reviewStart = performance.now();
  const reviewResponse = await fetch(`${origin}/api/entries/${entryId}/review`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
  const reviewResult = await reviewResponse.json();
  if (!reviewResponse.ok) throw new Error(`Review failed: ${reviewResult.error || reviewResponse.status}`);
  const reviewMs = Math.round(performance.now() - reviewStart);
  const saveStart = performance.now();
  const saveResponse = await fetch(`${origin}/api/entries/${entryId}/save`, { method: "POST", headers, signal: AbortSignal.timeout(120_000) });
  const saveResult = await saveResponse.json();
  if (!saveResponse.ok || saveResult.mode !== "trial") throw new Error(`Trial save failed: ${saveResult.error || saveResponse.status}`);
  const saveMs = Math.round(performance.now() - saveStart);
  const savedRow = await sourceDb.collection("entries").findOne({ _id: entryId });
  const trialRecord = await trialDb.collection("trial_completions").findOne({ sourceEntryId: String(entryId) });
  if (savedRow?.status !== "TRIAL_SAVED" || !trialRecord || !trialRecord.payload || trialRecord.payload.completedQty !== 123) throw new Error("Trial database result did not match the reviewed PDF row.");
  console.log(JSON.stringify({ result: "PASS", sourceDbName, trialDbName, fixture: "printing-cd4c.pdf", extractedRows: extracted.entries.length, reviewStatus: savedRow.status, trialCompletionId: String(trialRecord._id), liveErpPost: false, ms: { extraction: extractionMs, review: reviewMs, trialSave: saveMs } }));
} finally {
  app?.kill("SIGTERM");
  await mongo.close();
}
