import test from 'node:test';
import assert from 'node:assert/strict';
import { ObjectId } from 'mongodb';
import { compressDispatchXml, expandDispatchXml, compressDispatchSources, expandDispatchSources } from '../src/lib/dispatch-source-compression.mjs';
import { dispatchSourceFingerprint, dispatchLineSourceChanged, normalizeTallySource } from '../src/lib/dispatch-source-refresh.mjs';
import { dispatchCompressionUpdate, dispatchCompressionRestore, assertDispatchCompressionReader } from '../src/lib/dispatch-compression-migration.mjs';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { createHash } from 'node:crypto';

const xml = `<VOUCHER>${'<NARRATION>हिन्दी source &amp; exact evidence</NARRATION>'.repeat(200)}</VOUCHER>`;
test('XML compression preserves Unicode evidence exactly and is idempotent', () => {
  const packed = compressDispatchXml(xml);
  assert.ok(Buffer.byteLength(packed) < Buffer.byteLength(xml));
  assert.equal(expandDispatchXml(packed), xml);
  assert.equal(compressDispatchXml(packed), packed);
  assert.equal(compressDispatchXml('<VOUCHER/>'), '<VOUCHER/>');
});
test('corrupt, oversized and checksum-mismatched sources fail explicitly', () => {
  assert.throws(() => expandDispatchXml('~dispatch-gzip-v1:broken'));
  assert.throws(() => expandDispatchXml(compressDispatchXml(xml).replace(/:([a-f0-9]{64}):/, `:${'0'.repeat(64)}:`)), /checksum/);
  assert.throws(() => expandDispatchXml(compressDispatchXml(xml).replace(/v1:\d+:/, 'v1:999999999:')));
});
test('only raw XML fields change; BSON identities, dates, amounts and posting state survive', () => {
  const source = { _id: new ObjectId(), at: new Date(), amount: '123.45', processingState: 'POSTED', source: { tallyXml: xml },
    lines: [{ source: { tallyXml: xml }, description: xml }], sourceOriginal: { source: { tallyXml: xml } } };
  const packed = compressDispatchSources(source);
  assert.equal(packed._id, source._id);
  assert.equal(packed.at, source.at);
  assert.equal(packed.lines[0].description, xml);
  assert.deepEqual(expandDispatchSources(packed), source);
  assert.equal(source.source.tallyXml, xml);
});

test('compressed source has identical fingerprints and cannot falsely reopen a posted line', () => {
  const line = { lineIdentity: 'l1', itemName: 'Book', quantity: 10, source: { tallyXml: xml } };
  const document = { voucherGuid: 'v1', alterId: 1, date: '2026-04-01', lines: [line], source: { tallyXml: xml } };
  const stored = compressDispatchSources(document);
  const fingerprint = dispatchSourceFingerprint(document, line);
  assert.equal(dispatchSourceFingerprint(stored, stored.lines[0]), fingerprint);
  assert.equal(dispatchLineSourceChanged(stored, document, line, { sourceAlterId: 1, sourcePresent: true, processingState: 'POSTED', sourceFingerprint: fingerprint }), false);
  assert.deepEqual(normalizeTallySource(stored), normalizeTallySource(document));
});

test('migration changes only raw XML, preserves status/version, and skips concurrent source changes', async () => {
  const row = { _id: new ObjectId(), version: 9, processingState: 'POSTED', source: { tallyXml: xml }, sourceFingerprint: 'same' };
  const db = memorySaveDb({ dispatch_lines: [row] });
  const plan = dispatchCompressionUpdate(row);
  assert.deepEqual(Object.keys(plan.update.$set), ['source.tallyXml']);
  row.source.tallyXml = '<NEW-VERSION/>';
  assert.equal((await db.collection('dispatch_lines').updateOne(plan.filter, plan.update)).matchedCount, 0);
  row.source.tallyXml = xml;
  assert.equal((await db.collection('dispatch_lines').updateOne(plan.filter, plan.update)).matchedCount, 1);
  assert.equal(row.version, 9);
  assert.equal(row.processingState, 'POSTED');
  assert.equal(row.sourceFingerprint, 'same');
  assert.equal(expandDispatchXml(row.source.tallyXml), xml);
  assert.equal(dispatchCompressionUpdate(row), null);
  const restore = dispatchCompressionRestore({ _id: row._id, original: plan.original, compressed: plan.update.$set });
  assert.equal((await db.collection('dispatch_lines').updateOne(restore.filter, restore.update)).matchedCount, 1);
  assert.equal(row.source.tallyXml, xml);
  assert.equal(row.processingState, 'POSTED');
  assert.equal(row.version, 9);
  assert.throws(() => dispatchCompressionRestore({ _id: row._id, original: { processingState: 'POSTED' }, compressed: { processingState: 'ERROR' } }), /Invalid/);
});

test('migration refuses missing, disabled or mismatched live reader capabilities', async () => {
  const options = { token: 'test', database: 'paras' };
  await assert.rejects(assertDispatchCompressionReader('https://app.test', { ...options, fetcher: async () => new Response('', { status: 401 }) }), /not ready/);
  await assert.rejects(assertDispatchCompressionReader('https://app.test', { ...options, fetcher: async () => Response.json({ format: 'dispatch-gzip-v1', database: 'paras', writersEnabled: false }) }), /before migration/);
  const sample = `<VOUCHER>${'<SOURCE>compression readiness</SOURCE>'.repeat(100)}</VOUCHER>`;
  const valid = { format: 'dispatch-gzip-v1', database: 'paras', writersEnabled: true, proof: createHash('sha256').update(sample).digest('hex') };
  assert.deepEqual(await assertDispatchCompressionReader('https://app.test', { ...options, fetcher: async () => Response.json(valid) }), valid);
  await assert.rejects(assertDispatchCompressionReader('https://app.test', { ...options, fetcher: async () => Response.json({ ...valid, database: 'other' }) }), /before migration/);
});
