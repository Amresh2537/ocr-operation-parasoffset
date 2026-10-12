import { jsonOnlySource } from './production-view.mjs';
import { canRetryExtraction } from './extraction-policy.js';

export const extractionAttemptKey = file => `${file.id}:${Number(file.attempts || 0)}`;
export const queuedExtractionFiles = files => files.filter(file => file.status === 'QUEUED' && !jsonOnlySource(file));
export const automaticExtractionEligible = (file, now = Date.now()) => !jsonOnlySource(file) && (file.status === 'QUEUED'
  || (file.extractionRetryable === true && canRetryExtraction(file) && Number(file.pageAttempts ?? file.attempts ?? 0) < 3
    && new Date(file.automaticRetryAt || 0).getTime() <= now));

export function nextAutomaticExtraction(files, configured, attempted = new Set()) {
  if (!configured.erpLoggedIn || !configured.mongodb || !configured.openai || !(configured.googleConnected || configured.driveAuth)) return null;
  if (files.some(file => file.status === 'EXTRACTING')) return null;
  return files.find(file => automaticExtractionEligible(file) && !attempted.has(extractionAttemptKey(file))) || null;
}

// Shared across browsers/users, including manual extraction requests.
export async function acquireExtractionLock(db, owner, now = new Date()) {
  const locks = db.collection('pdf_extraction_locks');
  await locks.deleteOne({ _id: 'queue', expiresAt: { $lte: now } });
  try {
    await locks.insertOne({ _id: 'queue', owner, expiresAt: new Date(now.getTime() + 15 * 60 * 1000) });
    return true;
  } catch (error) {
    if (error.code === 11000) return false;
    throw error;
  }
}

export async function releaseExtractionLock(db, owner) {
  await db.collection('pdf_extraction_locks').deleteOne({ _id: 'queue', owner });
}
