import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sealAiKey, unsealAiKey, resolveAiConnection, publicAiConnection, normalizeAiUsage, listAiModels, claudeRequest, parseClaudeResponse } from '../src/lib/ai-provider.mjs';
import { extractionJsonSchema, extractionResultSchema } from '../src/lib/extraction-schema.js';
import { recoverExtractionRows } from '../src/lib/extraction-progress.mjs';
const secret = 'local-test-secret-with-at-least-32-characters';
test('encrypted keys are authenticated; public settings never return a credential; disconnect overrides env', () => {
  const key = 'test-provider-private-key'; const encrypted = sealAiKey(key, secret);
  assert.notEqual(encrypted, key); assert.equal(unsealAiKey(encrypted, secret), key);
  assert.throws(() => unsealAiKey(encrypted, 'wrong-secret'), /Reconnect/);
  const settings = { connections: { openai: { encryptedKey: encrypted, enabled: false } } };
  const connection = resolveAiConnection(settings, 'openai', { OPENAI_API_KEY: 'env-key' }, secret);
  assert.equal(connection.enabled, false); assert.equal(connection.key, key);
  assert.equal('key' in publicAiConnection(connection), false);
  assert.equal(JSON.stringify(publicAiConnection(connection)).includes(key), false);
  const damaged = resolveAiConnection({ connections: { openai: { encryptedKey: 'broken', enabled: true } } }, 'openai', { OPENAI_API_KEY: 'env-key' }, secret);
  assert.equal(damaged.enabled, false); assert.ok(damaged.credentialError);
  assert.equal(resolveAiConnection({ connections: { openai: { enabled: false } } }, 'openai', { OPENAI_API_KEY: 'env-key' }, secret).enabled, false);
});
test('usage includes incomplete-response tokens without double-counting caches/reasoning; missing usage is unknown', () => {
  assert.deepEqual(normalizeAiUsage('openai', { input_tokens: 100, output_tokens: 40, input_tokens_details: { cached_tokens: 30 }, output_tokens_details: { reasoning_tokens: 20 } }), { usageKnown: true, inputTokens: 100, outputTokens: 40, totalTokens: 140, cachedInputTokens: 30, cacheWriteTokens: 0, reasoningTokens: 20 });
  const claude = normalizeAiUsage('anthropic', { input_tokens: 100, output_tokens: 40, cache_read_input_tokens: 30, cache_creation_input_tokens: 10 });
  assert.equal(claude.totalTokens, 180); assert.equal(claude.inputTokens, 140);
  assert.equal(normalizeAiUsage('openai', null).totalTokens, null);
  assert.equal(normalizeAiUsage('openai', {}).usageKnown, false);
  assert.equal(normalizeAiUsage('openai', { input_tokens: 10 }).usageKnown, false);
  assert.equal(normalizeAiUsage('anthropic', { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: -1 }).usageKnown, false);
});
test('connection tests use GET-only model lists, paginate Claude and list non-PDF models without enabling them', async () => {
  const calls = [];
  const fetcher = async (url, options) => { calls.push({ url, ...options }); return { ok: true, json: async () => calls.length === 1 ? { data: [{ id: 'claude-test-a', capabilities: { pdf_input: { supported: true } } }], has_more: true, last_id: 'a' } : { data: [{ id: 'claude-test-b', capabilities: { pdf_input: { supported: false } } }], has_more: false } }; };
  const models = await listAiModels('anthropic', 'test-key', fetcher);
  assert.equal(models.length, 2); assert.equal(models[1].selectable, false);
  assert.ok(calls[1].url.includes('after_id=a')); assert.ok(calls.every(call => call.method === 'GET' && !call.body));
  const openai = await listAiModels('openai', 'test-key', async () => ({ ok: true, json: async () => ({ data: [{ id: 'gpt-example' }, { id: 'text-embedding-example' }, { id: 'gpt-example-audio' }] }) }));
  assert.equal(openai.filter(model => model.selectable).length, 1);
  await assert.rejects(listAiModels('openai', 'test-key', async () => ({ ok: false, status: 401 })), /HTTP 401/);
});
test('Claude formats PDF/image extraction as schema output or forced tool and rejects truncation', () => {
  const body = claudeRequest({ model: 'claude-test', instructions: 'extract', content: [], schema: { type: 'object' }, maxTokens: 16000, metadata: { structuredOutputs: true, maxOutputTokens: 8192 } });
  assert.equal(body.max_tokens, 8192); assert.equal(body.output_config.format.type, 'json_schema');
  const tool = claudeRequest({ model: 'claude-test', instructions: 'extract', content: [], schema: { type: 'object' }, maxTokens: 2048 });
  assert.equal(tool.tool_choice.name, 'register_extraction');
  assert.deepEqual(parseClaudeResponse({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'register_extraction', input: { entries: [] } }] }), { entries: [] });
  assert.throws(() => parseClaudeResponse({ stop_reason: 'max_tokens' }), /incomplete/);
});

test('Haiku plate transcription reserves its output allowance for JSON without raising the token cap', () => {
  for (const structuredOutputs of [true, false]) {
    const request = claudeRequest({ model: 'claude-haiku-5-5', stage: 'plate_register', schema: { type: 'object' }, content: [], maxTokens: 16000, metadata: { structuredOutputs } });
    assert.deepEqual(request.thinking, { type: 'disabled' });
    assert.equal(request.output_config.effort, 'medium');
    assert.equal(request.max_tokens, 16000);
    if (structuredOutputs) assert.equal(request.output_config.format.type, 'json_schema');
    else assert.equal(request.tool_choice.name, 'register_extraction');
  }
  assert.equal(claudeRequest({ model: 'claude-haiku-5-5', stage: 'production_page', schema: {}, maxTokens: 12000 }).thinking, undefined);
  assert.equal(claudeRequest({ model: 'claude-sonnet-5-5', stage: 'plate_register', schema: {}, maxTokens: 16000 }).thinking, undefined);
  assert.throws(() => parseClaudeResponse({ stop_reason: 'max_tokens' }), /per-response output limit.*not API key expiry/);
  const usage = normalizeAiUsage('anthropic', { input_tokens: 14930, output_tokens: 16000, output_tokens_details: { thinking_tokens: 8059 } });
  assert.equal(usage.reasoningTokens, 8059);
  assert.equal(usage.totalTokens, 30930, 'thinking is already included in output tokens');
});

// Exercise the real generation wrapper with an in-memory ledger and stub providers.
test('production schema avoids Claude strict union limit without dropping nullable fields', () => {
  const body = claudeRequest({ model: 'claude-test', content: [], schema: extractionJsonSchema, maxTokens: 12000, metadata: { structuredOutputs: true } });
  assert.equal(body.output_config, undefined);
  assert.equal(body.tool_choice.name, 'register_extraction');
  assert.deepEqual(body.tools[0].input_schema, extractionJsonSchema);
  const boundary = count => ({ type: 'object', properties: Object.fromEntries(Array.from({ length: count }, (_, index) => [`field${index}`, { anyOf: [{ type: 'string' }, { type: 'null' }] }])) });
  assert.ok(claudeRequest({ schema: boundary(16), maxTokens: 100, metadata: { structuredOutputs: true } }).output_config);
  assert.ok(claudeRequest({ schema: boundary(17), maxTokens: 100, metadata: { structuredOutputs: true } }).tools);
  for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-1', 'claude-mythos-5-1']) {
    const modern = claudeRequest({ model, schema: extractionJsonSchema, maxTokens: 12000, metadata: { structuredOutputs: true } });
    assert.deepEqual(modern.tool_choice, { type: 'auto' });
    assert.match(modern.system, /calling register_extraction/);
  }
});
const ledger = [];
let connection = { provider: 'openai', model: 'gpt-test', key: 'test-key' }, nextResponse, apiCalls = 0, providerError;
globalThis.__aiTest = {
  getTokenBudget: async () => ({ limit: null }),
  reserveTokens: async (db, inputTokens, maxTokens) => ({ id: 'test-reservation', tokens: 0, outputTokens: maxTokens }),
  settleTokens: async () => {},
  database: async () => ({ collection: () => ({ insertOne: async item => { ledger.push({ ...item }); return { insertedId: ledger.length - 1 }; }, updateOne: async ({ _id }, { $set }) => Object.assign(ledger[_id], $set) }) }),
  requireAiConnection: async () => connection,
  OpenAI: class { constructor(options) { assert.equal(options.maxRetries, 0); this.responses = { create: async () => { apiCalls++; if (providerError) throw providerError; return nextResponse; } }; } },
};
const source = readFileSync(new URL('../src/lib/ai-generation.js', import.meta.url), 'utf8').replace('import "server-only";', '').replace("import OpenAI from 'openai';", 'const { OpenAI } = globalThis.__aiTest;').replace("import { database } from './mongodb';", 'const { database } = globalThis.__aiTest;').replace("import { requireAiConnection } from './ai-settings';", 'const { requireAiConnection } = globalThis.__aiTest;').replace("'./ai-provider.mjs'", JSON.stringify(new URL('../src/lib/ai-provider.mjs', import.meta.url).href)).replace("import { getTokenBudget, reserveTokens, settleTokens } from './ai-token-budget.mjs';", 'const { getTokenBudget, reserveTokens, settleTokens } = globalThis.__aiTest;').replace("import { getTokenBudget } from './ai-token-budget.mjs';", 'const getTokenBudget = async () => ({ limit: null, usedTokens: 0, reservedTokens: 0 });');
const { generateExtractionJson } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const request = () => generateExtractionJson({ connection, context: { fileName: 'test.pdf', contentHash: 'verified-pdf-hash' }, stage: 'printing_header', schema: { type: 'object' }, instructions: 'extract', content: [], maxTokens: 2048 });
test('real generation wrapper records billed incomplete responses and does not retry', async () => {
  nextResponse = { status: 'incomplete', id: 'response-test', usage: { input_tokens: 50, output_tokens: 20 } };
  const before = apiCalls; await assert.rejects(request(), /incomplete/);
  assert.equal(apiCalls, before + 1); assert.equal(ledger.at(-1).status, 'incomplete'); assert.equal(ledger.at(-1).totalTokens, 70);
  assert.equal(ledger.at(-1).contentHash, 'verified-pdf-hash');
  assert.equal(JSON.stringify(ledger).includes('test-key'), false);
});
test('provider HTTP 401 remains a provider error and is recorded with unknown usage without leaking credentials', async () => {
  providerError = Object.assign(new Error('sensitive test-key'), { status: 401 });
  await assert.rejects(request(), error => !error.status && /HTTP 401/.test(error.message) && !error.message.includes('test-key'));
  assert.equal(ledger.at(-1).usageKnown, false); assert.equal(ledger.at(-1).totalTokens, null); providerError = null;
});
test('generation keeps transient provider status for automatic retry without leaking SDK details', async () => {
  providerError = Object.assign(new Error('sensitive test-key'), { status: 429 });
  try { await assert.rejects(request(), error => error.httpCode === 429 && !error.status && !error.message.includes('test-key')); }
  finally { providerError = null; }
});
test('disconnect/configuration change blocks a further paid request before ledger intent', async () => {
  const snapshot = { ...connection }; connection = { ...connection, model: 'gpt-new' }; const before = apiCalls, rows = ledger.length;
  await assert.rejects(generateExtractionJson({ connection: snapshot, stage: 'production_register' }), /configuration changed/);
  assert.equal(apiCalls, before); assert.equal(ledger.length, rows); connection = snapshot;
});
test('real Claude Haiku 5.5 generation converts PDF content and records exact usage', async () => {
  const savedFetch = globalThis.fetch; const prior = connection; connection = { provider: 'anthropic', model: 'claude-haiku-5-5', key: 'test-key' };
  globalThis.fetch = async (url, options) => { assert.equal(url, 'https://api.anthropic.com/v1/messages'); const body = JSON.parse(options.body); assert.equal(body.messages[0].content[0].source.media_type, 'application/pdf'); return { ok: true, json: async () => ({ id: 'message-test', stop_reason: 'tool_use', usage: { input_tokens: 12, output_tokens: 5 }, content: [{ type: 'tool_use', name: 'register_extraction', input: { complete: true, entries: [] } }] }) }; };
  try { const result = await generateExtractionJson({ connection, stage: 'production_register', content: [{ type: 'input_file', file_data: 'data:application/pdf;base64,TEST' }], schema: { type: 'object' }, maxTokens: 16000 }); assert.equal(result.complete, true); assert.equal(ledger.at(-1).totalTokens, 17); assert.equal(ledger.at(-1).status, 'completed'); }
  finally { globalThis.fetch = savedFetch; connection = prior; }
});

test('real Plates generation sends bounded non-thinking Haiku requests and never retries a truncated result', async () => {
  const prior = connection, savedFetch = globalThis.fetch;
  connection = { provider: 'anthropic', model: 'claude-haiku-5-5', key: 'test-key' };
  let calls = 0;
  globalThis.fetch = async (_url, options) => {
    calls++;
    const body = JSON.parse(options.body);
    assert.deepEqual(body.thinking, { type: 'disabled' });
    assert.equal(body.max_tokens, 16000);
    return { ok: true, json: async () => ({ stop_reason: 'max_tokens', usage: { input_tokens: 10, output_tokens: 16000 }, content: [] }) };
  };
  try {
    await assert.rejects(generateExtractionJson({ connection, stage: 'plate_register', content: [], schema: { type: 'object' }, maxTokens: 16000 }), /per-response output limit/);
    assert.equal(calls, 1);
    assert.equal(ledger.at(-1).status, 'incomplete');
    assert.equal(ledger.at(-1).totalTokens, 16010);
  } finally { connection = prior; globalThis.fetch = savedFetch; }
});

let settings = {}, settingsWrites = 0;
test('Claude tool output is saved and valid rows survive a validation failure', async () => {
  const prior = connection, savedFetch = globalThis.fetch;
  connection = { provider: 'anthropic', model: 'claude-test', key: 'test-key' };
  const row = Object.fromEntries(Object.keys(extractionJsonSchema.properties.entries.items.properties).map(key => [key, null]));
  Object.assign(row, { page: 18, sourceRow: 'Page 18 Row 1', rawText: 'Visible production row', extractionConfidence: 80, uncertainties: [] });
  const output = { complete: true, warnings: [], entries: [row, { ...row, sourceRow: '', extractionConfidence: -1 }] };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'register_extraction', input: output }] }) });
  try {
    const result = await generateExtractionJson({ connection, stage: 'production_page', content: [], schema: extractionJsonSchema, maxTokens: 12000,
      validate: value => extractionResultSchema.parse(value), recover: text => recoverExtractionRows(text, value => extractionResultSchema.shape.entries.element.parse(value)) });
    assert.equal(result.complete, false);
    assert.equal(result.entries.length, 1);
    assert.deepEqual(JSON.parse(ledger.at(-1).rawOutput), output);
    assert.equal(ledger.at(-1).status, 'incomplete');
    output.entries = JSON.stringify([row]);
    let decoded = await generateExtractionJson({ connection, stage: 'production_page', content: [], schema: extractionJsonSchema, maxTokens: 12000,
      validate: value => extractionResultSchema.parse(value), recover: text => recoverExtractionRows(text, value => extractionResultSchema.shape.entries.element.parse(value)) });
    assert.equal(decoded.complete, true);
    assert.equal(decoded.entries.length, 1);
    // Truncated JSON inside a tool string must recover only complete valid rows.
    output.entries = `[${JSON.stringify(row)},{"page":18`;
    decoded = await generateExtractionJson({ connection, stage: 'production_page', content: [], schema: extractionJsonSchema, maxTokens: 12000,
      validate: value => extractionResultSchema.parse(value), recover: text => recoverExtractionRows(text, value => extractionResultSchema.shape.entries.element.parse(value)) });
    assert.equal(decoded.complete, false);
    assert.equal(decoded.entries.length, 1);
  } finally { connection = prior; globalThis.fetch = savedFetch; }
});
test('Claude HTTP validation details survive in the error and ledger with keys redacted', async () => {
  const savedFetch = globalThis.fetch, prior = connection;
  connection = { provider: 'anthropic', model: 'claude-test', key: 'test-key' };
  globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'Schema union limit exceeded test-key sk-ant-other-secret' } }) });
  try {
    await assert.rejects(request(), /HTTP 400.*Schema union limit exceeded \[redacted\] \[redacted\]/);
    assert.match(ledger.at(-1).error, /Schema union limit exceeded/);
    assert.equal(JSON.stringify(ledger).includes('sk-ant-other-secret'), false);
    assert.equal(JSON.stringify(ledger).includes('test-key'), false);
  } finally { globalThis.fetch = savedFetch; connection = prior; }
});
const savedEnv = { key: process.env.OPENAI_API_KEY, model: process.env.OPENAI_MODEL, mongo: process.env.MONGODB_URI, provider: process.env.AI_PROVIDER };
process.env.MONGODB_URI = 'mock-only'; process.env.AI_PROVIDER = 'openai';
process.env.OPENAI_API_KEY = 'environment-test-key'; process.env.OPENAI_MODEL = 'gpt-test';
globalThis.__aiSettingsTest = {
  sessionSecret: () => secret,
  database: async () => ({ collection: () => ({ findOne: async () => settings, updateOne: async (filter, update) => {
    settingsWrites++;
    for (const [path, value] of Object.entries(update.$set || {})) { const keys = path.split('.'); let target = settings; for (const key of keys.slice(0, -1)) target = target[key] ||= {}; target[keys.at(-1)] = value; }
    for (const path of Object.keys(update.$unset || {})) { const keys = path.split('.'); let target = settings; for (const key of keys.slice(0, -1)) target = target[key] ||= {}; delete target[keys.at(-1)]; }
  } }) }),
};
const settingsSource = readFileSync(new URL('../src/lib/ai-settings.js', import.meta.url), 'utf8').replace('import "server-only";', '').replace("import { database } from './mongodb';", 'const { database } = globalThis.__aiSettingsTest;').replace("import { sessionSecret } from './session-secret.mjs';", 'const { sessionSecret } = globalThis.__aiSettingsTest;').replace("'./ai-provider.mjs'", JSON.stringify(new URL('../src/lib/ai-provider.mjs', import.meta.url).href)).replace("import { getTokenBudget, reserveTokens, settleTokens } from './ai-token-budget.mjs';", 'const { getTokenBudget, reserveTokens, settleTokens } = globalThis.__aiTest;').replace("import { getTokenBudget } from './ai-token-budget.mjs';", 'const getTokenBudget = async () => ({ limit: null, usedTokens: 0, reservedTokens: 0 });');
const settingsModule = await import(`data:text/javascript;base64,${Buffer.from(settingsSource).toString('base64')}`);
test('real settings service encrypts key, requires listed model and persists a fail-closed disconnect without env fallback', async () => {
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [{ id: 'gpt-test' }, { id: 'text-embedding-test' }] }) });
  try {
    const state = await settingsModule.updateAiSettings({ action: 'connect', provider: 'openai', apiKey: 'workspace-secret-key' }, { user: { userId: 'admin' } });
    assert.equal(JSON.stringify(state).includes('workspace-secret-key'), false);
    assert.equal(state.connections.openai.testStatus, 'verified'); assert.equal(unsealAiKey(settings.connections.openai.encryptedKey, secret), 'workspace-secret-key');
    await assert.rejects(settingsModule.updateAiSettings({ action: 'select', provider: 'openai', model: 'unlisted-model' }, {}), /available/);
    await assert.rejects(settingsModule.updateAiSettings({ action: 'select', provider: 'openai', model: 'text-embedding-test' }, {}), /available/);
    await settingsModule.updateAiSettings({ action: 'select', provider: 'openai', model: 'gpt-test' }, {});
    const disconnected = await settingsModule.updateAiSettings({ action: 'disconnect', provider: 'openai' }, {});
    assert.equal(disconnected.enabled, false); assert.equal(settings.connections.openai.encryptedKey, undefined);
    await assert.rejects(settingsModule.requireAiConnection(), /disconnected/);
    const before = settingsWrites; await assert.rejects(settingsModule.updateAiSettings({ action: 'test', provider: 'openai' }, {}), /disconnected/); assert.equal(settingsWrites, before);
  } finally { globalThis.fetch = fetchBefore; }
});
test('failed replacement connection keeps the previous credential and does not log/save the supplied secret', async () => {
  settings = { connections: { openai: { enabled: true, encryptedKey: sealAiKey('original-workspace-key', secret), testStatus: 'verified' } } };
  const fetchBefore = globalThis.fetch; globalThis.fetch = async () => ({ ok: false, status: 401 });
  const before = JSON.stringify(settings);
  try { await assert.rejects(settingsModule.updateAiSettings({ action: 'connect', provider: 'openai', apiKey: 'rejected-secret-key' }, {}), /HTTP 401/); assert.equal(JSON.stringify(settings), before); }
  finally { globalThis.fetch = fetchBefore; }
});
test('environment key rotation invalidates cached verification/model access', () => {
  const original = resolveAiConnection({ connections: { openai: { enabled: true, keyFingerprint: 'old-fingerprint', testStatus: 'verified', models: [{ id: 'gpt-test' }] } } }, 'openai', { OPENAI_API_KEY: 'new-key' }, secret);
  assert.equal(original.testStatus, 'untested'); assert.deepEqual(original.models, []);
});
test('Connections switches models within a provider and selects only one active provider', async () => {
  settings = { activeProvider: 'openai', connections: {
    openai: { enabled: true, model: 'gpt-a', models: [{ id: 'gpt-a', selectable: true }, { id: 'gpt-b', selectable: true }] },
    anthropic: { enabled: true, encryptedKey: sealAiKey('claude-test-key', secret), model: 'claude-a', models: [{ id: 'claude-a', selectable: true }, { id: 'claude-haiku-5-5', selectable: true }] },
  } };
  const admin = { user: { userId: 'admin' } };
  let state = await settingsModule.updateAiSettings({ action: 'select', provider: 'openai', model: 'gpt-b' }, admin);
  assert.equal(state.model, 'gpt-b');
  state = await settingsModule.updateAiSettings({ action: 'select', provider: 'anthropic', model: 'claude-haiku-5-5' }, admin);
  assert.equal(state.activeProvider, 'anthropic');
  assert.equal(state.model, 'claude-haiku-5-5');
  assert.equal(state.connections.openai.model, 'gpt-b');
  assert.equal((await settingsModule.requireAiConnection()).provider, 'anthropic');
  assert.equal((await settingsModule.requireAiConnection()).model, 'claude-haiku-5-5');
});
test('Haiku activation verifies a missing cached model directly without generating or loading the full list', async () => {
  const savedFetch = globalThis.fetch;
  settings = { activeProvider: 'openai', connections: { anthropic: { enabled: true, encryptedKey: sealAiKey('claude-test-key', secret), models: [] } } };
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    calls++;
    assert.equal(url, 'https://api.anthropic.com/v1/models/claude-haiku-5-5');
    assert.equal(options.method, 'GET');
    assert.equal(options.body, undefined);
    return { ok: true, json: async () => ({ id: 'claude-haiku-5-5', capabilities: { pdf_input: { supported: true } } }) };
  };
  try {
    const state = await settingsModule.updateAiSettings({ action: 'select', provider: 'anthropic', model: 'claude-haiku-5-5' }, {});
    assert.equal(state.model, 'claude-haiku-5-5');
    assert.equal((await settingsModule.requireAiConnection()).metadata.support, 'pdf_supported');
    assert.equal(calls, 1);
    // Failed access and incompatible models must leave the active settings intact.
    for (const response of [{ ok: false, status: 403 }, { ok: true, json: async () => ({ id: 'claude-unavailable', capabilities: { pdf_input: { supported: false } } }) }]) {
      globalThis.fetch = async () => response;
      const before = JSON.stringify(settings);
      await assert.rejects(settingsModule.updateAiSettings({ action: 'select', provider: 'anthropic', model: 'claude-unavailable' }, {}), /access|available/);
      assert.equal(JSON.stringify(settings), before);
    }
  } finally { globalThis.fetch = savedFetch; }
});

let session = null, mutationCalls = 0, usageReads = 0, budgetWrites = 0;
globalThis.__aiRouteTest = {
  database: async () => ({}), saveTokenBudget: async () => { budgetWrites++; },
  erpSession: async () => session, isErpAdminSession: value => Boolean(value?.admin),
  getAiPublicState: async () => ({ enabled: false }), updateAiSettings: async () => { mutationCalls++; return {}; },
  aiUsageReport: async () => { usageReads++; return { history: [], totals: [] }; },
};
const routeSource = readFileSync(new URL('../src/app/api/ai/route.js', import.meta.url), 'utf8').replace("import { z } from 'zod';", `import { z } from '${new URL('../node_modules/zod/index.js', import.meta.url).href}';`).replace(/import \{([^}]+)\} from '@\/lib\/[^']+';/g, (_, names) => `const { ${names} } = globalThis.__aiRouteTest;`);
const route = await import(`data:text/javascript;base64,${Buffer.from(routeSource).toString('base64')}`);
const post = body => route.POST(new Request('http://localhost/api/ai', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
test('real AI endpoint requires session/admin and validates requests without echoing API keys', async () => {
  session = null; assert.equal((await route.GET()).status, 401); assert.equal((await post({})).status, 401);
  session = { admin: false }; assert.equal((await post({ action: 'disconnect', provider: 'openai' })).status, 403);
  const regular = await (await route.GET()).json(); assert.equal('usage' in regular, false); assert.equal(usageReads, 0); assert.equal(mutationCalls, 0);
  session = { admin: true }; const invalid = await post({ action: 'bad', provider: 'openai', apiKey: 'never-echo-secret' }); assert.equal(invalid.status, 400); assert.equal((await invalid.text()).includes('never-echo-secret'), false);
  assert.equal((await post({ action: 'disconnect', provider: 'openai' })).status, 200); assert.equal(mutationCalls, 1);
  await route.GET(new Request('http://localhost/api/ai?usage=0')); assert.equal(usageReads, 0);
  await route.GET(); assert.equal(usageReads, 1);
  if (savedEnv.mongo === undefined) delete process.env.MONGODB_URI; else process.env.MONGODB_URI = savedEnv.mongo;
  if (savedEnv.provider === undefined) delete process.env.AI_PROVIDER; else process.env.AI_PROVIDER = savedEnv.provider;
  if (savedEnv.key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = savedEnv.key;
  if (savedEnv.model === undefined) delete process.env.OPENAI_MODEL; else process.env.OPENAI_MODEL = savedEnv.model;
});

test('token budget endpoint accepts optional limits only for admins and rejects invalid limits', async () => {
  session = { admin: false }; assert.equal((await post({ action: 'budget', tokenLimit: 1000 })).status, 403);
  session = { admin: true };
  for (const tokenLimit of [0, -1, 1.5, '1000', Number.MAX_SAFE_INTEGER + 1]) assert.equal((await post({ action: 'budget', tokenLimit })).status, 400);
  assert.equal((await post({ action: 'budget' })).status, 400);
  assert.equal(budgetWrites, 0);
  assert.equal((await post({ action: 'budget', tokenLimit: 1000 })).status, 200);
  assert.equal((await post({ action: 'budget', tokenLimit: null })).status, 200);
  assert.equal(budgetWrites, 2);
});
