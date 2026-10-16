import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient, ObjectId } from 'mongodb';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { claimOtpSend } from '../src/lib/otp-send-limit.mjs';

// Explicit opt-in; no live ERP calls. Each run owns a fresh, isolated database.
test('real MongoDB: extraction rollback, index collisions and claim ownership', {
  skip: process.env.PRODUCTION_MONGO_TEST !== '1', timeout: 60_000,
}, async () => {
  const uri = process.env.TEST_MONGODB_URI || process.env.MONGODB_URI;
  assert.ok(uri, 'Set TEST_MONGODB_URI (or MONGODB_URI) for the isolated MongoDB check.');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
  const name = `paras_rt_${randomUUID().replaceAll('-', '').slice(0, 24)}`;
  let created = false;
  try {
    await client.connect().catch(() => { throw Error('MongoDB test connection failed. Check network access and database permissions.'); });
    const db = client.db(name);
    await db.collection('entries').createIndex({ fileId: 1, rowIndex: 1 }, { unique: true });
    created = true;
    const { persistExtraction } = await applicationModule('src/lib/extraction-store.mjs', {}, new Set());
    const fileId = new ObjectId();
    const saved = { _id: new ObjectId(), fileId, rowIndex: 0, page: 1, sourceRow: 'Row 1', status: 'SAVED', completionId: 123 };
    const pending = { _id: new ObjectId(), fileId, rowIndex: 1, page: 1, sourceRow: 'Row 2', status: 'PENDING_REVIEW' };
    await db.collection('files').insertOne({ _id: fileId, name: 'test.pdf', status: 'EXTRACTING', extractionClaimId: 'owner' });
    await db.collection('entries').insertMany([saved, pending]);
    const row = index => ({ entry: { page: 1, sourceRow: `Row ${index + 3}`, quantity: index + 1 }, rowIndex: index, fingerprint: `new-${index}` });
    const input = { fileId, claimId: 'owner', preparedEntries: [row(0)], filePatch: { status: 'EXTRACTED', documentComplete: true, warnings: [], extractorVersion: 'test' } };
    // Force a duplicate-key failure AFTER deleteMany. Mongo must restore the old rows.
    await assert.rejects(persistExtraction(db, { ...input, preparedEntries: [row(1), {...row(2),rowIndex:1}] }), error => error.code === 11000);
    assert.deepEqual(await db.collection('entries').find({ fileId }).sort({ rowIndex: 1 }).toArray(), [saved, pending]);
    assert.equal((await db.collection('files').findOne({ _id: fileId })).status, 'EXTRACTING');
    await assert.rejects(persistExtraction(db, { ...input, claimId: 'expired' }), error => error.status === 409);
    const result = await persistExtraction(db, input);
    assert.equal(result.protectedCount, 1);
    assert.deepEqual(await db.collection('entries').findOne({ _id: saved._id }), saved);
    assert.equal(await db.collection('entries').countDocuments({ fileId }), 2);
    assert.equal((await db.collection('entries').findOne({ fileId, status: 'PENDING_REVIEW' })).rowIndex, 1);
    assert.equal((await db.collection('files').findOne({ _id: fileId })).status, 'EXTRACTED');
    const now = new Date();
    const sends = await Promise.allSettled(Array.from({ length: 5 }, () => claimOtpSend(db, 'test-phone', now)));
    assert.equal(sends.filter(result => result.status === 'fulfilled').length, 1);
    assert.ok(sends.filter(result => result.status === 'rejected').every(result => result.reason.status === 429));
    await claimOtpSend(db, 'test-phone', new Date(now.getTime() + 60_001));
  } finally {
    // Restricted application credentials may delete documents but not databases.
    // Clean only this run's two collections; leave their empty indexes in place.
    try {
      if (created) {
        await client.db(name).collection('entries').deleteMany({});
        await client.db(name).collection('files').deleteMany({});
        await client.db(name).collection('otp_send_limits').deleteMany({});
      }
    } finally { await client.close(); }
  }
});
