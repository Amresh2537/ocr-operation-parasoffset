import test from 'node:test';
import assert from 'node:assert/strict';
import { applicationModule } from './helpers/phase10-module-loader.mjs';
import { createMasterCache } from '../src/lib/master-cache.mjs';
import { plateValidation } from '../src/lib/plate-rules.mjs';
import { validatedAiPlateSelection } from '../src/lib/plate-match-policy.mjs';
const services = { database: async () => { throw new Error('Supply isolated DB'); }, pdfErpMasterRequest: async () => { throw new Error('No real ERP'); }, erpRequest: async () => { throw new Error('No real ERP'); }, requireAiConnection: async () => { throw new Error('AI disconnected'); }, generateExtractionJson: async () => { throw new Error('Supply test generator'); } };
const { matchPlateRows } = await applicationModule('src/lib/plate-matching.js', services, new Set(['src/lib/mongodb.js', 'src/lib/pdf-erp-cache.js', 'src/lib/erp.js', 'src/lib/ai-settings.js', 'src/lib/ai-generation.js']));
const connection = { provider: 'openai', model: 'test-model' };
const row = { jobNumber: '1205', jobDescription: 'Innovative Acrylic blade', component: 'Set-15', rawText: 'Set15 four colours faint 20a', specifications: 'CP26mm', action: 'made', sets: null, colours: 4, writtenPlates: null, workDate: '2026-09-30', uncertainties: [] };
function harness() {
  const cache = new Map(), calls = [], generated = [];
  const db = { collection: () => ({ findOne: async ({ _id }) => structuredClone(cache.get(_id) || null), insertOne: async item => { if (cache.has(item._id)) throw Object.assign(new Error('Duplicate'), { code: 11000 }); cache.set(item._id, item); }, updateOne: async ({ _id, status }, update) => {
    const record = cache.get(_id);
    if (!record || status && record.status !== status) return { modifiedCount: 0 };
    Object.assign(record, update.$set);
    for (const [key, amount] of Object.entries(update.$inc || {})) record[key] = (record[key] || 0) + amount;
    return { modifiedCount: 1 };
  } }) };
  const loader = createMasterCache(async path => {
    calls.push(path);
    if (path.endsWith('/job-names')) return { code: 200, body: { jobCardId: 42, jobNames: [{ name: 'ADVANCE ACRYLIC SHADE CARD', fmsEntryId: 17, jobNo: 2411 }, { name: 'ADVANCE ACRYLIC POCKET', fmsEntryId: 18, jobNo: 2412 }] } };
    return { code: 200, body: [{ id: 42, jobCardNumber: 1205, status: 'Artwork', jobNames: [{ name: 'ADVANCE ACRYLIC SHADE CARD' }, { name: 'ADVANCE ACRYLIC POCKET' }] }] };
  });
  const request = async (method, path) => { assert.equal(method, 'GET'); return loader.get(path); };
  const generate = async input => {
    generated.push(input);
    const batch = JSON.parse(input.content[0].text);
    return { selections: batch.map((item, index) => ({ index, cardKey: item.candidates[0].cardKey, itemKey: 'fms:17', confidence: 94, reason: 'Main acrylic shade card; this row has no pocket indication.' })) };
  };
  return { db, request, generate, connection, cache, calls, generated };
}
test('one number search and cached item lookup replace broad repeated searches; AI chooses from verified keys', async () => {
  const h = harness(); const result = await matchPlateRows([row, { ...row, rawText: 'Second independent form' }], h);
  assert.deepEqual(h.calls, ['/api/job-cards?search=1205', '/api/job-cards/42/job-names']);
  assert.equal(h.generated.length, 1);
  assert.equal(result[0].selection.method, 'ai'); assert.equal(result[0].selection.itemKey, 'fms:17'); assert.equal(result[0].selection.autoSelected, true);
  assert.ok(h.generated[0].maxTokens > 2000);
  assert.ok(h.generated[0].context.fileId.startsWith('plate-match:'));
  assert.equal(row.sets, null);
  const repeat = await matchPlateRows([row], h);
  assert.equal(repeat[0].selection.itemKey, 'fms:17'); assert.equal(h.generated.length, 1);
});
test('pocket component distinguishes its ERP item without another AI generation', async () => {
  const h = harness(); const result = await matchPlateRows([{ ...row, component: 'Pocket 1A' }], h);
  assert.equal(result[0].selection.itemKey, 'fms:18'); assert.equal(result[0].selection.autoSelected, true); assert.equal(h.generated.length, 0);
});
test('AI cannot invent ERP item keys or auto-select a mismatching job number', async () => {
  const h = harness(); h.generate = async input => ({ selections: [{ index: 0, cardKey: JSON.parse(input.content[0].text)[0].candidates[0].cardKey, itemKey: 'invented', confidence: 100, reason: 'Wrong' }] });
  const result = await matchPlateRows([row], h);
  assert.equal(result[0].selection.autoSelected, false);
  assert.equal(validatedAiPlateSelection({ cardKey: 'other', itemKey: 'fms:18', confidence: 100, reason: 'Wrong' }, result[0].candidates), null);
  const value = validatedAiPlateSelection({ cardKey: result[0].candidates[0].cardKey, itemKey: 'fms:18', confidence: 100, reason: 'Check' }, [{ ...result[0].candidates[0], idMatch: false }]);
  assert.equal(value.autoSelected, false);
});
test('a failed paid suggestion is retained and is not automatically billed again', async () => {
  const h = harness(); let attempts = 0; h.generate = async () => { attempts++; throw new Error('AI timeout'); };
  await matchPlateRows([row], h); await matchPlateRows([row], h);
  assert.equal(attempts, 1); assert.equal([...h.cache.values()][0].status, 'failed');
});
test('concurrent viewers receive running status and can retrieve its terminal failure without a duplicate AI call', async () => {
  const h = harness(); let release, started;
  const entered = new Promise(resolve => { started = resolve; });
  h.generate = async () => { started(); return new Promise((resolve, reject) => { release = () => reject(new Error('OpenAI extraction ended with status incomplete.')); }); };
  const first = matchPlateRows([row], h); await entered;
  const [waiting] = await matchPlateRows([row], h);
  assert.equal(waiting.selection.aiStatus, 'running');
  release(); await first;
  const [failed] = await matchPlateRows([row], h);
  assert.equal(failed.selection.aiStatus, 'failed');
  assert.match(failed.selection.reason, /incomplete/);
});
test('an explicit retry atomically claims a failed suggestion and concurrent retries share its result', async () => {
  const h = harness(), generate = h.generate;
  h.generate = async () => { throw new Error('Output token limit'); };
  await matchPlateRows([row], h);
  h.generate = generate;
  const results = await Promise.all([matchPlateRows([row], { ...h, retryAi: true }), matchPlateRows([row], { ...h, retryAi: true })]);
  assert.equal(h.generated.length, 1);
  assert.ok(results.some(result => result[0].selection.autoSelected));
  assert.equal([...h.cache.values()][0].retryCount, 1);
  assert.equal((await matchPlateRows([row], h))[0].selection.aiStatus, 'completed');
});
test('an old running claim is shown as interrupted and is never automatically or explicitly re-billed', async () => {
  const h = harness(); await matchPlateRows([row], h);
  const record = [...h.cache.values()][0]; record.status = 'running'; record.requestStartedAt = new Date(Date.now() - 7 * 60 * 1000);
  const [result] = await matchPlateRows([row], { ...h, retryAi: true });
  assert.equal(result.selection.aiStatus, 'interrupted'); assert.equal(h.generated.length, 1);
});
test('cancelled plates skip ERP and AI matching entirely', async () => {
  const h = harness(); const result = await matchPlateRows([{ ...row, action: 'cancelled' }], h);
  assert.equal(h.calls.length, 0); assert.equal(h.generated.length, 0); assert.equal(result[0].selection.method, 'not_applicable');
});
test('review acknowledges uncertain transcription but cannot waive missing counts or identity conflicts', async () => {
  const h = harness(), [result] = await matchPlateRows([row], h), candidate = result.candidates[0];
  const selected = { ...row, jobDescription: 'ADVANCE ACRYLIC SHADE CARD', component: 'Main', sets: 1, itemKey: 'fms:17', uncertainties: ['Cropped specification'], reviewed: true };
  assert.equal(plateValidation(selected, candidate).canApprove, true);
  assert.equal(plateValidation({ ...selected, sets: null }, candidate).canApprove, false);
  assert.equal(plateValidation({ ...selected, writtenPlates: 3 }, candidate).canApprove, false);
  assert.equal(plateValidation({ ...selected, action: 'cancelled', sets: null, colours: null }, null).canApprove, true);
});
