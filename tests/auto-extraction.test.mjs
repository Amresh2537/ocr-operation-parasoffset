import test from 'node:test';
import assert from 'node:assert/strict';
import { nextAutomaticExtraction, extractionAttemptKey, acquireExtractionLock, releaseExtractionLock } from '../src/lib/auto-extraction.mjs';

const ready = { erpLoggedIn: true, mongodb: true, openai: true, googleConnected: true };
const queued = id => ({ id, name: `${id}.pdf`, status: 'QUEUED' });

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
