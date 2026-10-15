import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { memorySaveDb } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';

let calls, fail, release, wait;
const services = {
  plateMime: () => 'application/pdf', storePlateSource: async () => { calls.stores++; return 'gridfs-source'; },
  extractPlateSource: async () => { calls.extractions++; if (wait) await new Promise(resolve => { release = resolve; }); if (fail) throw Error('AI response incomplete'); return [{ rowId: 'source-row' }]; },
  GridFSBucket: class { async delete() { calls.deletes++; } },
};
const { importPlateRegister, extractPlateImport } = await applicationModule('src/lib/plate-import.js', services, new Set(['src/lib/plate-processing.js', 'mongodb']));
const buffer = Buffer.from('%PDF-test-content');
function setup(state = {}) {
  calls = { stores: 0, extractions: 0, deletes: 0 }; fail = false; wait = false;
  const db = memorySaveDb(state), collection = db.collection.bind(db);
  db.collection = name => ({ ...collection(name), createIndex: async () => {} });
  return db;
}

test('Drive and manual imports reuse the same hash without replacing reviewed rows or storing another source', async () => {
  const hash = createHash('sha256').update(buffer).digest('hex');
  const db = setup({ plate_imports: [{ _id: 'reviewed', contentHash: hash, status: 'review', rows: [{ reviewed: true }] }] });
  const result = await importPlateRegister(db, { buffer, name: 'different.pdf', actor: { userId: 7 }, automaticExtraction: true });
  assert.equal(result.duplicate, true); assert.equal(result.record._id, 'reviewed');
  assert.deepEqual(result.record.rows, [{ reviewed: true }]); assert.equal(calls.stores, 0);
});

test('new automatic imports keep their actor/source and extract to review exactly once', async () => {
  const db = setup();
  const { record } = await importPlateRegister(db, { buffer, name: 'plate.pdf', actor: { userId: 7 }, automaticExtraction: true, sourceLink: 'folder' });
  assert.equal(record.createdBy, '7'); assert.equal(record.automaticExtraction, true); assert.equal(record.sourceLink, 'folder');
  const result = await extractPlateImport(db, record._id);
  assert.equal(result.status, 'review'); assert.equal(result.version, 1); assert.equal(result.rows.length, 1);
  assert.equal(await extractPlateImport(db, record._id), null); assert.equal(calls.extractions, 1);
});

test('manual and automatic extraction race through the same atomic register claim', async () => {
  const db = setup({ plate_imports: [{ _id: 'one', status: 'uploaded', version: 0 }] });
  wait = true;
  const automatic = extractPlateImport(db, 'one'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(await extractPlateImport(db, 'one', { retry: true }), null);
  assert.equal(calls.extractions, 1); release(); await automatic;
});

test('failed AI extraction is durable and only an explicit retry can send another request', async () => {
  const db = setup({ plate_imports: [{ _id: 'one', status: 'uploaded', version: 0 }] }); fail = true;
  await assert.rejects(extractPlateImport(db, 'one'), /incomplete/);
  assert.equal(db.state.plate_imports[0].status, 'extraction_failed');
  assert.equal(await extractPlateImport(db, 'one'), null); assert.equal(calls.extractions, 1);
  fail = false; assert.equal((await extractPlateImport(db, 'one', { retry: true })).status, 'review');
  assert.equal(calls.extractions, 2);
});
