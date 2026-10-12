import test from 'node:test';
import assert from 'node:assert/strict';
import { nextAutomaticExtraction, extractionAttemptKey, acquireExtractionLock, releaseExtractionLock } from '../src/lib/auto-extraction.mjs';

const ready = { erpLoggedIn: true, mongodb: true, openai: true, googleConnected: true };
const queued = id => ({ id, name: `${id}.pdf`, status: 'QUEUED' });
test('page processing rotates fairly between waiting PDFs', () => {
  const recent = { ...queued('recent'), updatedAt: new Date('2026-10-12T16:00:00Z') };
  const waiting = { ...queued('waiting'), updatedAt: new Date('2026-10-12T15:00:00Z') };
  assert.equal(nextAutomaticExtraction([recent, waiting], ready).id, 'waiting');
});

test('automatically starts only new queued PDFs; preserves supplied JSON, extracted, duplicate and failed sources', () => {
  const files = [
    { ...queued('json'), suppliedJsonOnly: true },
    { ...queued('legacy'), name: 'printing (6).pdf' },
    ...['EXTRACTED', 'DUPLICATE', 'FAILED'].map(status => ({ ...queued(status), status })),
    queued('new'), queued('next'),
  ];
  assert.equal(nextAutomaticExtraction(files, ready).id, 'new');
  const attempted = new Set([extractionAttemptKey(queued('new'))]);
  assert.equal(nextAutomaticExtraction(files, ready, attempted).id, 'next');
  assert.equal(nextAutomaticExtraction([...files, { status: 'EXTRACTING' }], ready), null);
  assert.equal(nextAutomaticExtraction(files, { ...ready, openai: false }), null);
  assert.equal(nextAutomaticExtraction(files, { ...ready, erpLoggedIn: false }), null);
  assert.equal(nextAutomaticExtraction(files, { ...ready, googleConnected: false }), null);
});

test('shared lock serializes competing tabs and only its owner can release it; expired leases recover', async () => {
  let record;
  const db = { collection: () => ({
    async deleteOne(query) {
      if (record && record._id === query._id && (!query.owner || record.owner === query.owner)
        && (!query.expiresAt || record.expiresAt <= query.expiresAt.$lte)) record = null;
    },
    async insertOne(next) {
      if (record) throw Object.assign(new Error('duplicate'), { code: 11000 });
      record = next;
    },
  }) };
  const now = new Date('2026-10-10T07:00:00Z');
  const acquired = await Promise.all(['tab-a', 'tab-b'].map(owner => acquireExtractionLock(db, owner, now)));
  assert.equal(acquired.filter(Boolean).length, 1);
  const owner = record.owner;
  await releaseExtractionLock(db, 'other');
  assert.equal(record.owner, owner);
  assert.equal(await acquireExtractionLock(db, 'other', now), false);
  assert.equal(await acquireExtractionLock(db, 'recovered', new Date(now.getTime() + 16 * 60 * 1000)), true);
  await releaseExtractionLock(db, owner);
  assert.equal(record.owner, 'recovered');
  await releaseExtractionLock(db, 'recovered');
  assert.equal(record, null);
});

test('only explicitly transient failures automatically resume checkpointed OCR within retry limits', () => {
  const failed = { ...queued('retry'), status: 'PARTIAL', extractionMode: 'page-checkpoint-v1', pageAttempts: 1, attempts: 1, extractionRetryable: true, automaticRetryAt: new Date(0) };
  assert.equal(nextAutomaticExtraction([failed], ready).id, 'retry');
  assert.equal(nextAutomaticExtraction([{ ...failed, pageAttempts: 3 }], ready), null);
  assert.equal(nextAutomaticExtraction([{ ...failed, extractionRetryable: false }], ready), null);
  assert.equal(nextAutomaticExtraction([{ ...failed, automaticRetryAt: new Date(Date.now() + 60000) }], ready), null);
});

import { recoverStaleExtractions } from '../src/lib/extraction-policy.js';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
test('interrupted OCR recovers only stale claims and resumes an unfinished checkpoint within retry limits', async () => {
  const now = new Date();
  const files = [{ ...queued('stale'), status: 'EXTRACTING', updatedAt: new Date(now - 16 * 60000), entryCount: 2, extractionMode: 'page-checkpoint-v1', pageAttempts: 1 },
    { ...queued('live'), status: 'EXTRACTING', updatedAt: now }];
  const db = memorySaveDb({ files });
  assert.equal(await recoverStaleExtractions(db, now), 1);
  assert.equal(files[0].status, 'PARTIAL'); assert.equal(files[0].extractionRetryable, true);
  assert.equal(files[1].status, 'EXTRACTING');
  assert.equal(nextAutomaticExtraction([files[0]], ready).id, 'stale');
});
