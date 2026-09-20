import "server-only";
import { MongoClient } from "mongodb";
import { requireEnv } from "./config";

const globalForMongo = globalThis;

export async function database() {
  const uri = requireEnv("MONGODB_URI");
  if (!globalForMongo.__parasMongoPromise) {
    const client = new MongoClient(uri, { maxPoolSize: 10 });
    globalForMongo.__parasMongoPromise = client.connect();
  }
  const client = await globalForMongo.__parasMongoPromise;
  const db = client.db(process.env.MONGODB_DB || "paras_pdf_extraction");
  await Promise.all([
    db.collection("files").createIndex({ driveFileId: 1, modifiedTime: 1 }, { unique: true }),
    db.collection("files").createIndex({ status: 1, updatedAt: -1 }),
    db.collection("files").createIndex({ contentHash: 1 }, { sparse: true }),
    db.collection("files").createIndex({ sourceSignature: 1 }, { sparse: true }),
    db.collection("entries").createIndex({ fileId: 1, rowIndex: 1 }, { unique: true }),
    db.collection("entries").createIndex({ sourceFingerprint: 1 }, { sparse: true }),
    db.collection("entries").createIndex({ semanticKey: 1, status: 1 }),
    db.collection("entries").createIndex({ attemptId: 1 }, { sparse: true }),
  ]);
  return db;
}
