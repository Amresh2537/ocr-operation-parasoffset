import "server-only";
import { ensureLiveSaveIndex } from "./live-save-index.mjs";
import { runMongoSetup } from "./mongo-work.mjs";
import { MongoClient } from "mongodb";
import { requireEnv } from "./config";

const globalForMongo = globalThis;

async function connectedClient({ interactive = false } = {}) {
  const uri = requireEnv("MONGODB_URI");
  const key = interactive ? '__parasInteractiveMongoPromise' : '__parasMongoPromise';
  if (!globalForMongo[key]) {
    // Keep small interactive reads out of the pool used by extraction, full
    // history transfers and index setup. Otherwise the first group request can
    // spend its entire deadline waiting behind unrelated background work.
    const client = new MongoClient(uri, { maxPoolSize: interactive ? 6 : 10, maxConnecting: interactive ? 4 : 2, waitQueueTimeoutMS: 10_000, serverSelectionTimeoutMS: 10_000, connectTimeoutMS: 10_000,
      // maxTimeMS only bounds server execution. A dropped connection after
      // selection must also release interactive reads and their pool slots.
      ...(interactive ? { socketTimeoutMS: 15_000 } : {}),
    });
    globalForMongo[key] = client.connect().catch(async (error) => {
      globalForMongo[key] = null;
      await client.close().catch(() => {});
      throw error;
    });
  }
  return globalForMongo[key];
}

export async function database({ ensureIndexes = true, interactive = false } = {}) {
  const client = await connectedClient({ interactive });
  const db = client.db(process.env.MONGODB_DB || "paras_pdf_extraction");
  // Listing/auth reads need the connection, not dozens of index-management
  // round trips on every cold function. Write callers retain the default gate.
  if (!ensureIndexes) return db;
  if (!globalForMongo.__parasMongoIndexPromise) globalForMongo.__parasMongoIndexPromise = runMongoSetup([
    () => db.collection("workspace_operations").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    () => db.collection("ai_usage").createIndex({ startedAt: -1 }),
    () => db.collection("ai_usage").createIndex({ provider: 1, model: 1, startedAt: -1 }),
    () => db.collection("files").createIndex({ driveFileId: 1, modifiedTime: 1 }, { unique: true }),
    () => db.collection("files").createIndex({ status: 1, updatedAt: -1 }),
    () => db.collection("files").createIndex({ updatedAt: -1 }),
    () => db.collection("files").createIndex({ contentHash: 1 }, { sparse: true }),
    () => db.collection("files").createIndex({ sourceSignature: 1 }, { sparse: true }),
    () => db.collection("entries").createIndex({ fileId: 1, rowIndex: 1 }, { unique: true }),
    () => db.collection("entries").createIndex({ fileName: 1 }),
    () => db.collection("entries").createIndex({ status: 1, jobCardNumber: 1, selectedOperationId: 1 }),
    () => db.collection("entries").createIndex({ rowId: 1 }, { sparse: true }),
    () => db.collection("entries").createIndex({ sourceFingerprint: 1 }, { sparse: true }),
    () => db.collection("entries").createIndex({ semanticKey: 1, status: 1 }),
    () => db.collection("entries").createIndex({ attemptId: 1 }, { sparse: true }),
    () => db.collection("production_save_attempts").createIndex({ sourceEntryId: 1, createdAt: -1 }),
    () => db.collection("production_save_attempts").createIndex({ attemptId: 1 }, { sparse: true }),
    () => db.collection("production_save_attempts").createIndex({ actor: 1, actorDisplayName: 1 }),
    () => db.collection("production_save_queue").createIndex({ actor: 1, status: 1, createdAt: 1 }),
    () => db.collection("production_save_queue").createIndex({ entryId: 1, createdAt: -1 }),
    () => ensureLiveSaveIndex(db.collection("entries")),
    () => db.collection("operation_alias_learning").createIndex({ group: 1, sourceKey: 1 }, { unique: true }),
    () => db.collection("machine_alias_learning").createIndex({ sourceKey: 1 }, { unique: true }),
    () => db.collection("learned_rules").createIndex({ group: 1, party: 1, active: 1 }),
    () => db.collection("auth_challenges").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    () => db.collection("auth_challenges").createIndex({ phone: 1, sentAt: -1 }),
    () => db.collection("otp_send_limits").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    // Dashboard sorts need their own leading keys; status/company-prefixed
    // indexes cannot serve unfiltered latest-record queries.
    () => db.collection("plate_imports").createIndex({ createdAt: -1 }),
    () => db.collection("plate_imports").createIndex({ erpUpdatedAt: -1, createdAt: -1 }),
    () => db.collection("plate_drive_queue").createIndex({ status: 1, createdAt: 1 }),
    () => db.collection("dispatch_documents").createIndex({ companyKey: 1, voucherGuid: 1 }, { unique: true }),
    () => db.collection("dispatch_documents").createIndex({ sourceUpdatedAt: -1 }),
    () => db.collection("dispatch_documents").createIndex({ voucherDate: -1, voucherTypeName: 1 }),
    () => db.collection("dispatch_lines").createIndex({ companyKey: 1, voucherGuid: 1, lineIdentity: 1 }, { unique: true }),
    () => db.collection("dispatch_lines").createIndex({ processingState: 1, updatedAt: -1 }),
    () => db.collection("dispatch_learning_rules").createIndex({ companyKey: 1, buyerKey: 1, active: 1 }),
    () => db.collection("dispatch_standing_instructions").createIndex({ companyKey: 1, active: 1 }),
    () => db.collection("dispatch_ai_reviews").createIndex({ companyKey: 1, lineId: 1, startedAt: -1 }),
    () => db.collection("dispatch_ai_locks").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    () => db.collection("dispatch_lines").createIndex({ updatedAt: -1 }),
    () => db.collection("dispatch_lines").createIndex({ sourcePresent: 1, processingState: 1, voucherDate: 1, voucherNumber: 1, sourceLineIndex: 1, _id: 1 }, { name: "dispatch_processing_document_order" }),
    () => db.collection("dispatch_lines").createIndex({ sourcePresent: 1, processingState: 1 }),
    () => db.collection("dispatch_lines").createIndex({ voucherDate: -1, sourcePresent: 1 }),
    () => db.collection("dispatch_lines").createIndex({ voucherDate: -1, companyKey: 1, voucherTypeName: 1, voucherNumber: 1, voucherGuid: 1, sourceLineIndex: 1, lineIdentity: 1, _id: 1 }, { name: 'dispatch_register_order', collation: { locale: 'en', numericOrdering: true } }),
    () => db.collection("dispatch_sync_runs").createIndex({ syncId: 1 }, { unique: true }),
    () => db.collection("dispatch_sync_runs").createIndex({ bridgeId: 1, startedAt: -1 }),
    () => db.collection("dispatch_sync_runs").createIndex({ startedAt: -1 }),
    () => db.collection("tally_sheet_sync_audit").createIndex({ spreadsheetId: 1, at: -1, _id: -1 }),
    () => db.collection("dispatch_audit").createIndex({ timestamp: -1 }),
    () => db.collection("dispatch_audit").createIndex({ ruleResult: 1, date: -1, docNo: 1, timestamp: -1, _id: -1 }),
    () => db.collection("dispatch_audit").createIndex({ ruleResult: 1, timestamp: -1, _id: -1 }),
    () => db.collection("dispatch_audit").createIndex({ syncId: 1, ruleResult: 1, timestamp: -1 }),
    () => db.collection("dispatch_audit").createIndex({ outcome: 1, timestamp: -1, 'actor.type': 1 }),
    () => db.collection("dispatch_sync_commands").createIndex({ bridgeId: 1, status: 1, requestedAt: 1 }),
    () => db.collection("dispatch_sync_commands").createIndex({ requestedAt: -1 }),
  ]).catch((error) => { globalForMongo.__parasMongoIndexPromise = null; throw error; });
  await globalForMongo.__parasMongoIndexPromise;
  return db;
}

export async function trialDatabase() {
  const client = await connectedClient();
  const db = client.db(process.env.PDF_TRIAL_MONGODB_DB || "paras_pdf_extraction_trial");
  if (!globalForMongo.__parasTrialIndexPromise) globalForMongo.__parasTrialIndexPromise = db.collection("trial_completions")
    .createIndex({ submissionKey: 1 }, { unique: true }).catch((error) => { globalForMongo.__parasTrialIndexPromise = null; throw error; });
  await globalForMongo.__parasTrialIndexPromise;
  return db;
}
