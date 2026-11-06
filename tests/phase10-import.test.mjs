import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ObjectId } from 'mongodb';
import { matches } from './helpers/memory-save-db.mjs';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { suppliedProductionFiles, suppliedSourceSpecs, jsonOnlySource } from '../src/lib/production-view.mjs';
import { prepareSuppliedImport, commitSuppliedImport } from '../src/lib/supplied-import.mjs';
const data = JSON.parse(readFileSync(new URL('../public/pdf-extraction-3-files.json', import.meta.url)));
let state, rollback = false;

const db = { client: { startSession: () => ({ withTransaction: async callback => { const before = structuredClone(state); try { await callback(); } catch (error) { state = before; throw error; } }, endSession: async () => {} }) }, collection: name => ({
  findOne: async q => state[name].find(row => matches(row, q)),
  find: q => ({ limit() { return this; }, toArray: async () => state[name].filter(row => matches(row, q)) }),
  insertOne: async row => { const _id = new ObjectId(); state[name].push({ ...row, _id }); return { insertedId: _id }; },
  insertMany: async rows => { state[name].push(...rows.map(row => ({ ...row, _id: new ObjectId() }))); if (rollback) state[name].pop(); },
  deleteMany: async q => { state[name] = state[name].filter(row => !matches(row, q)); },
  updateOne: async (q, update) => { Object.assign(state[name].find(row => matches(row, q)), update.$set); return { modifiedCount: 1 }; },
}) };
const { POST } = await applicationModule('src/app/api/imports/pre-extracted/route.js', { database: async () => db, hasErpSession: async () => true, acquireExtractionLock: async () => true, releaseExtractionLock: async () => {}, downloadDrivePdf: async id => Buffer.from(`pdf-${id}`), errorResponse: e => Response.json({ error: e.message }, { status: 400 }) }, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/http.js', 'src/lib/drive.js', 'src/lib/auto-extraction.mjs']));
function reset() {
  rollback = false;
  state = { files: suppliedSourceSpecs.map((spec, i) => ({ _id: new ObjectId(`507f1f77bcf86cd79943901${i}`), name: spec.target, driveFileId: `drive-${i}` })), entries: [], import_backups: [], learned_rules: [] };
  return { fileIds: Object.fromEntries(suppliedSourceSpecs.map((spec, i) => [spec.document, String(state.files[i]._id)])), sourceChecks: Object.fromEntries(suppliedSourceSpecs.map(spec => [spec.document, { pageCount: spec.pages, rowCount: spec.rows, confirmed: true }])) };
}
const call = body => POST(new Request('http://mock/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
test('bundled JSON and explicit source selectors match the current public JSON', () => {
  assert.deepEqual(data, JSON.parse(readFileSync(new URL('../src/data/pre-extracted-production.json', import.meta.url))));
  assert.deepEqual(suppliedProductionFiles, data.documents.map(d => d.fileName));
});
test('selection is mandatory; matching filenames cannot trigger an import', async () => {
  const input = reset(); delete input.fileIds[suppliedSourceSpecs[0].document];
  assert.equal((await call(input)).status, 400); assert.equal(state.import_backups.length, 0);
});

test('supplied JSON cannot restore OCR data over a completed and cleaned PDF', async () => {
  const input = reset();
  state.files[0].storageCompactedAt = new Date();
  const response = await call({ ...input, sourceDocuments: [suppliedSourceSpecs[0].document] });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /cleaned/);
  assert.equal(state.entries.length, 0);
  assert.equal(state.import_backups.length, 0);
});

test('cleanup after supplied-import preflight also blocks the transactional replacement', async () => {
  const input = reset();
  const [plan] = await prepareSuppliedImport(db, [data.documents[0]], input);
  assert.equal(plan.status, 'READY');
  state.files[0].storageCompactedAt = new Date();
  await assert.rejects(commitSuppliedImport(db, plan, () => { throw Error('No new entry should be made'); }, 'test', () => ''), /completed and cleaned/);
  assert.equal(state.entries.length, 0);
  assert.equal(state.import_backups.length, 0);
});
test('supplied JSON preserves ignored/cancelled/rejected rows without asking to approve them again', async () => {
  const input = reset();
  const existing = ['IGNORED', 'REJECTED', 'CANCELLED'].map((status, index) => ({
    ...data.documents[0].entries[index], _id: new ObjectId(), fileId: state.files[0]._id,
    rowIndex: index, status, ignoredBy: 'shivani',
  }));
  state.entries.push(...existing);
  const response = await call({ ...input, sourceDocuments: ['printing__1_.pdf'] });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.importedRows, 42);
  assert.equal(body.results[0].preserved, 3);
  for (const row of existing) assert.equal(state.entries.find(value => String(value._id) === String(row._id)), row);
});
test('wrong/missing page count, wrong row count and reused source block before mutation', async () => {
  for (const mutation of [x => x.sourceChecks[suppliedSourceSpecs[0].document].pageCount = 9, x => x.sourceChecks[suppliedSourceSpecs[0].document].confirmed = false, x => x.sourceChecks[suppliedSourceSpecs[0].document].rowCount = 50, x => x.fileIds[suppliedSourceSpecs[1].document] = x.fileIds[suppliedSourceSpecs[0].document]]) {
    const input = reset(); mutation(input); assert.equal((await call(input)).status, 400); assert.equal(state.entries.length, 0); assert.equal(state.import_backups.length, 0);
  }
});
test('135 rows linked by ID; printing wrong 50 backed up before replacement; process report matches', async () => {
  const input = reset(); const old = Array.from({ length: 50 }, (_, i) => ({ _id: new ObjectId(), fileId: state.files[0]._id, rowIndex: i, status: 'PENDING_REVIEW', processType: 'LAMINATION' })); state.entries.push(...old);
  const response = await call(input); assert.equal(response.status, 200); const body = await response.json();
  assert.equal(body.importedRows, 135); assert.deepEqual(body.results.map(r => [r.expected, r.loaded]), [[45, 45], [49, 49], [41, 41]]);
  assert.equal(state.import_backups[0].entries.length, 50); assert.deepEqual(state.import_backups[0].entries, old);
  assert.deepEqual(body.results[0].storedProcesses, { PRINTING: 40, VARNISH: 5 });
  for (const [i, spec] of suppliedSourceSpecs.entries()) { const rows = state.entries.filter(row => String(row.fileId) === String(state.files[i]._id)); assert.equal(rows.length, spec.rows); assert.ok(rows.every(row => row.driveFileId === `drive-${i}`)); }
});
test('protected file is skipped and exact protected list returned; preflight never writes', async () => {
  const input = reset(); const original = { ...data.documents[1].entries[0], _id: new ObjectId(), fileId: state.files[1]._id, rowIndex: 0, status: 'MATCHED' }; state.entries.push(original);
  const before = state.entries.slice(); const preflight = await (await call({ ...input, preflight: true })).json(); assert.equal(state.import_backups.length, 0); assert.deepEqual(state.entries, before); assert.equal(preflight.results[1].status, 'PROTECTED_CONFIRMATION_REQUIRED');
  const body = await (await call(input)).json(); assert.equal(body.importedRows, 86); assert.equal(body.results[1].protectedRows[0].id, String(original._id)); assert.equal(body.results[1].status, 'PROTECTED_CONFIRMATION_REQUIRED'); assert.equal(state.entries.find(row => String(row._id) === String(original._id)), original);
});
test('explicit preservation retains protected row intact; mismatched protected quantity blocks', async () => {
  const input = reset(); const original = { ...data.documents[1].entries[0], _id: new ObjectId(), fileId: state.files[1]._id, rowIndex: 0, status: 'TRIAL_SAVED', trialCompletionId: 'trial-1' }; state.entries.push(original);
  input.preserveProtectedIds = { [suppliedSourceSpecs[1].document]: [String(original._id)] };
  const body = await (await call(input)).json(); assert.equal(body.results[1].preserved, 1); assert.equal(state.entries.find(row => String(row._id) === String(original._id)), original);
  const next = reset(); original.quantity += 1; original.fileId = state.files[1]._id; state.entries.push(original); const blocked = await (await call(next)).json(); assert.equal(blocked.results[1].status, 'PROTECTED_CONFLICT');
});
test('stored count mismatch rolls replacement and backup back atomically', async () => {
  const input = reset(); state.entries.push({ _id: new ObjectId(), fileId: state.files[0]._id, status: 'PENDING_REVIEW' }); rollback = true;
  assert.equal((await call(input)).status, 400); assert.equal(state.entries.length, 1); assert.equal(state.import_backups.length, 0);
});
test('the three supplied sources and linked renamed sources cannot use AI extraction', () => {
  for (const spec of suppliedSourceSpecs) assert.equal(jsonOnlySource({ name: spec.target }), true);
  assert.equal(jsonOnlySource({ name: 'renamed.pdf', suppliedJsonOnly: true }), true); assert.equal(jsonOnlySource({ name: 'other.pdf' }), false);
});

test('real extraction route blocks supplied sources before claiming rows or invoking AI', async () => {
  reset();
  const { POST: extract } = await applicationModule('src/app/api/imports/[id]/extract/route.js', {
    database: async () => ({ collection: () => ({ findOne: async () => state.files[0], updateOne: async () => { throw new Error('Must not claim JSON-only source'); } }) }),
    hasErpSession: async () => true,
    recoverStaleExtractions: async () => {},
    requireAiConnection: async () => { throw new Error('Must not invoke AI'); },
    errorResponse: e => Response.json({ error: e.message }, { status: 500 }),
  }, new Set(['src/lib/mongodb.js', 'src/lib/erp.js', 'src/lib/extraction-policy.js', 'src/lib/ai-settings.js', 'src/lib/http.js', 'src/lib/drive.js', 'src/lib/auto-extraction.mjs']));
  for (const body of [{}, { reextract: true }]) {
    const response = await extract(new Request('http://mock/extract', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: String(state.files[0]._id) }) });
    assert.equal(response.status, 409); assert.match((await response.json()).error, /supplied JSON only/);
  }
});


test('an in-flight extraction blocks JSON import before any backup/replacement', async () => {
  const input=reset();state.files[0].status='EXTRACTING';assert.equal((await call(input)).status,400);assert.equal(state.import_backups.length,0);
});

test('post-press-only replacement preserves all three protected records and leaves other files untouched', async () => {
  const input = reset();
  const protectedSpecs = [[3, null, 1615], [8, 'Day Row 2', 3960], [8, 'Night Row 5', 1530]];
  const protectedRows = protectedSpecs.map(([page, sourceRow, quantity], index) => {
    const source = data.documents[1].entries.find(row => row.page === page && row.quantity === quantity && (!sourceRow || row.sourceRow.endsWith(sourceRow)));
    assert.ok(source);
    return { ...source, _id: new ObjectId(), fileId: state.files[1]._id, rowIndex: index, status: index ? 'TRIAL_SAVED' : 'MATCHED', ...(index ? { trialCompletionId: `trial-${index}` } : { reviewed: true }), rawText: `Day | Section: legacy section ${index} | Row: 4`, sectionLabel: `legacy section ${index}`, events: [{ status: 'protected history' }] };
  });
  const other = { _id: new ObjectId(), fileId: state.files[0]._id, rowIndex: 0, status: 'PENDING_REVIEW' };
  state.entries.push(other, ...protectedRows, { _id: new ObjectId(), fileId: state.files[1]._id, rowIndex: 30, status: 'PENDING_REVIEW', processType: 'FITTING' });
  const body = await (await call({ ...input, sourceDocuments: ['post_press__1_.pdf'], preserveProtectedIds: { 'post_press__1_.pdf': protectedRows.map(row => String(row._id)) } })).json();
  assert.equal(body.results.length, 1); assert.equal(body.importedRows, 46); assert.equal(body.results[0].preserved, 3);
  assert.equal(state.entries.filter(row => String(row.fileId) === String(state.files[1]._id)).length, 49);
  for (const row of [other, ...protectedRows]) assert.equal(state.entries.find(item => item._id === row._id), row);
  assert.deepEqual(state.import_backups[0].entries.slice(0, 3), protectedRows);
  const missing = state.entries.find(row => String(row.fileId) === String(state.files[1]._id) && row.page === 2);
  assert.equal(missing.sourceOperationMissing, true); assert.equal(missing.processType, null);
});
