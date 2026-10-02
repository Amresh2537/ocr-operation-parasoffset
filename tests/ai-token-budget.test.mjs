import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getTokenBudget, saveTokenBudget, reserveTokens, settleTokens } from '../src/lib/ai-token-budget.mjs';

function memoryDb() {
  let record;
  const ledger = [];
  const settings = {
    findOne: async () => record ? structuredClone(record) : null,
    updateOne: async (filter, update, options) => {
      if (!record && options?.upsert) { record = { _id: filter._id, ...structuredClone(update.$setOnInsert) }; return { matchedCount: 0 }; }
      if (!record || (filter.version !== undefined && filter.version !== record.version)
        || (filter['reservations.id'] && !record.reservations.some(item => item.id === filter['reservations.id']))) return { matchedCount: 0 };
      Object.assign(record, update.$set);
      for (const [key, value] of Object.entries(update.$inc || {})) record[key] += value;
      if (update.$push) record.reservations.push(structuredClone(update.$push.reservations));
      if (update.$pull) record.reservations = record.reservations.filter(item => item.id !== update.$pull.reservations.id);
      return { matchedCount: 1 };
    },
  };
  return { ledger, collection: name => name === 'app_settings' ? settings : {
    insertOne: async item => { ledger.push({ ...item }); return { insertedId: ledger.length - 1 }; },
    updateOne: async ({ _id }, { $set }) => Object.assign(ledger[_id], $set),
  } };
}
const known = totalTokens => ({ usageKnown: true, totalTokens });
test('optional budget defaults to unlimited and saving preserves cumulative usage', async () => {
  const db = memoryDb();
  assert.equal((await getTokenBudget(db)).limit, null);
  const unlimited = await reserveTokens(db, null, 1000);
  await assert.rejects(saveTokenBudget(db, 1000, 'admin'), /running AI calls/);
  await settleTokens(db, unlimited, known(500), true);
  assert.equal((await getTokenBudget(db)).usedTokens, 0);
  await saveTokenBudget(db, 1000, 'admin');
  const first = await reserveTokens(db, 200, 300);
  await settleTokens(db, first, known(250), true);
  await saveTokenBudget(db, 2000, 'admin');
  assert.equal((await getTokenBudget(db)).usedTokens, 250);
  await saveTokenBudget(db, null, 'admin');
  const second = await reserveTokens(db, null, 1000);
  await settleTokens(db, second, known(100), true);
  await saveTokenBudget(db, 1000, 'admin');
  assert.equal((await getTokenBudget(db)).remainingTokens, 650);
  for (const limit of [0, -1, 1.5, undefined]) await assert.rejects(saveTokenBudget(db, limit), /positive whole/);
  await assert.rejects(saveTokenBudget(db, 349), /already used/);
});
test('atomic reservations stop concurrent PDFs from spending the same allowance', async () => {
  const db = memoryDb(); await saveTokenBudget(db, 1000);
  const results = await Promise.allSettled([reserveTokens(db, 200, 800), reserveTokens(db, 200, 800)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const reservation = results.find(result => result.status === 'fulfilled').value;
  assert.equal((await getTokenBudget(db)).reservedTokens, 1000);
  await assert.rejects(saveTokenBudget(db, 999), /reserved/);
  await settleTokens(db, reservation, known(600), true);
  await settleTokens(db, reservation, known(600), true); // Settlement retries cannot charge twice.
  assert.equal((await getTokenBudget(db)).usedTokens, 600);
  const next = await reserveTokens(db, 200, 800);
  assert.equal(next.outputTokens, 200);
  await settleTokens(db, next, { usageKnown: false }, true);
  assert.equal((await getTokenBudget(db)).remainingTokens, 0);
  await assert.rejects(reserveTokens(db, 0, 800), /limit reached/);
});
test('calls not sent release reservations and enabling a budget requires counted input', async () => {
  const db = memoryDb(); await saveTokenBudget(db, 1000);
  await assert.rejects(reserveTokens(db, null, 800), /limit changed/);
  const reservation = await reserveTokens(db, 200, 800);
  await settleTokens(db, reservation, { usageKnown: false }, false);
  assert.equal((await getTokenBudget(db)).remainingTokens, 1000);
});
test('unreported unlimited usage after budget tracking prevents an unverifiable cumulative limit', async () => {
  const db = memoryDb(); await saveTokenBudget(db, 1000); await saveTokenBudget(db, null);
  const reservation = await reserveTokens(db, null, 800);
  await settleTokens(db, reservation, { usageKnown: false }, true);
  assert.equal((await getTokenBudget(db)).unknownCalls, 1);
  await assert.rejects(saveTokenBudget(db, 1000), /unreported usage/);
});

let db, connection, response, inputCount = 100, countError, generationError, generationCalls = 0, countCalls = 0, sentPayload;
globalThis.__budgetGenerationTest = {
  database: async () => db,
  requireAiConnection: async () => connection,
  OpenAI: class {
    constructor(options) {
      assert.equal(options.maxRetries, 0);
      this.responses = {
        inputTokens: { count: async payload => { countCalls++; assert.ok(payload.text.format.schema); if (countError) throw countError; return { input_tokens: inputCount }; } },
        create: async payload => { generationCalls++; sentPayload = payload; if (generationError) throw generationError; return response; },
      };
    }
  },
};
const source = readFileSync(new URL('../src/lib/ai-generation.js', import.meta.url), 'utf8')
  .replace('import "server-only";', '')
  .replace("import OpenAI from 'openai';", 'const { OpenAI } = globalThis.__budgetGenerationTest;')
  .replace("import { database } from './mongodb';", 'const { database } = globalThis.__budgetGenerationTest;')
  .replace("import { requireAiConnection } from './ai-settings';", 'const { requireAiConnection } = globalThis.__budgetGenerationTest;')
  .replace("'./ai-provider.mjs'", JSON.stringify(new URL('../src/lib/ai-provider.mjs', import.meta.url).href))
  .replace("'./ai-token-budget.mjs'", JSON.stringify(new URL('../src/lib/ai-token-budget.mjs', import.meta.url).href));
const { generateExtractionJson } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
function reset(provider = 'openai') {
  db = memoryDb(); connection = { provider, key: 'private-test-key', model: `${provider}-test` };
  response = { status: 'completed', output_text: '{}', usage: { input_tokens: 100, output_tokens: 200 } };
  countError = null; generationError = null; inputCount = 100; generationCalls = 0; countCalls = 0;
}
const request = () => generateExtractionJson({ connection, stage: 'test', instructions: 'extract', schema: { type: 'object' }, content: [{ type: 'input_file', file_data: 'data:application/pdf;base64,TEST' }], maxTokens: 800 });
test('OpenAI generation counts PDF and schema, caps output, settles actual usage and blocks before overspending', async () => {
  reset(); await saveTokenBudget(db, 500);
  await request();
  assert.equal(sentPayload.max_output_tokens, 400); assert.equal(countCalls, 1);
  assert.equal((await getTokenBudget(db)).usedTokens, 300);
  inputCount = 200;
  await assert.rejects(request(), /limit reached/);
  assert.equal(generationCalls, 1);
  inputCount = 100; countError = new Error('private-test-key');
  await assert.rejects(request(), error => /could not be verified/.test(error.message) && !error.message.includes('private-test-key'));
  assert.equal(generationCalls, 1);
});
test('unlimited generation skips counting; failed and incomplete calls retain their budget charges', async () => {
  reset(); await request(); assert.equal(countCalls, 0); assert.equal(sentPayload.max_output_tokens, 800);
  await saveTokenBudget(db, 1000);
  response = { status: 'incomplete', usage: { input_tokens: 100, output_tokens: 100 } };
  await assert.rejects(request(), /incomplete/);
  assert.equal((await getTokenBudget(db)).usedTokens, 200);
  generationError = Object.assign(new Error('private-test-key'), { status: 401 });
  await assert.rejects(request(), /HTTP 401/);
  assert.equal((await getTokenBudget(db)).remainingTokens, 0);
  assert.equal(db.ledger.at(-1).maxOutputTokens, 700);
});
test('Claude shares the budget, counts identical PDF/tool inputs and reserves a buffer for estimates', async () => {
  reset('anthropic'); await saveTokenBudget(db, 1000);
  const previousFetch = globalThis.fetch;
  let counted, generated;
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    if (url.endsWith('/count_tokens')) { counted = body; return { ok: true, json: async () => ({ input_tokens: 100 }) }; }
    generated = body;
    return { ok: true, json: async () => ({ stop_reason: 'tool_use', usage: { input_tokens: 100, output_tokens: 100 }, content: [{ type: 'tool_use', name: 'register_extraction', input: {} }] }) };
  };
  try {
    await request();
    assert.deepEqual(counted.messages, generated.messages); assert.deepEqual(counted.tools, generated.tools);
    assert.equal(counted.max_tokens, undefined); assert.equal(generated.max_tokens, 644);
    assert.equal((await getTokenBudget(db)).usedTokens, 200);
    connection = { provider: 'openai', key: 'private-test-key', model: 'openai-test' };
    await request(); assert.equal((await getTokenBudget(db)).usedTokens, 500);
  } finally { globalThis.fetch = previousFetch; }
});
