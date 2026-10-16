import { randomUUID } from 'node:crypto';

// Longer than the route's 300s execution budget. No worker retries an expired
// in-flight job; it must first be reconciled against the durable entry intent.
export const SAVE_LEASE_MS = 10 * 60 * 1000;
export const operationLockKey = row => `operation:${Number(row.jobCardNumber)}:${Number(row.selectedOperationId)}`;

export async function acquireSaveLock(db, key, now = new Date()) {
  const owner = randomUUID();
  const locks = db.collection('production_save_locks');
  const document = { _id: key, owner, expiresAt: new Date(now.getTime() + SAVE_LEASE_MS) };
  try {
    // The usual case is an unlocked operation. Let the unique _id claim it in
    // one round trip; only clean expired locks after an actual collision.
    await locks.insertOne(document);
    return { key, owner };
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
  const expired = await locks.deleteOne({ _id: key, expiresAt: { $lte: now } });
  if (!expired.deletedCount) return null;
  try {
    await locks.insertOne(document);
    return { key, owner };
  } catch (error) {
    if (error.code === 11000) return null;
    throw error;
  }
}

export async function releaseSaveLock(db, lock) {
  if (lock) await db.collection('production_save_locks').deleteOne({ _id: lock.key, owner: lock.owner });
}
