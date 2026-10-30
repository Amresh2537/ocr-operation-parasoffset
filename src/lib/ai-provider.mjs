import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export const AI_PROVIDERS = ['openai', 'anthropic'];
export function assertProvider(provider) {
  if (!AI_PROVIDERS.includes(provider)) throw new Error('Choose OpenAI or Claude.');
  return provider;
}
export function sealAiKey(key, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(`paras-ai:${secret}`).digest(), iv);
  const encrypted = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}
export function unsealAiKey(value, secret) {
  try {
    const payload = Buffer.from(value, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', createHash('sha256').update(`paras-ai:${secret}`).digest(), payload.subarray(0, 12));
    decipher.setAuthTag(payload.subarray(12, 28));
    return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8');
  } catch { throw new Error('Saved AI key could not be opened. Reconnect this provider.'); }
}
export const aiKeyFingerprint = key => createHash('sha256').update(key).digest('hex');
export function resolveAiConnection(settings, provider, env = process.env, secret) {
  assertProvider(provider);
  const saved = settings?.connections?.[provider];
  let key = '', credentialError = null;
  try { key = saved?.encryptedKey ? unsealAiKey(saved.encryptedKey, secret) : String(env[provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'] || '').trim(); }
  catch (error) { credentialError = error.message; }
  return { provider, credentialError, enabled: saved?.enabled !== false && Boolean(key), key,
    model: String(saved?.model || env[provider === 'openai' ? 'OPENAI_MODEL' : 'ANTHROPIC_MODEL'] || (provider === 'openai' ? 'gpt-5.6-luna' : '')),
    keySource: saved?.encryptedKey ? 'workspace' : key ? 'environment' : null,
    models: saved?.keyFingerprint && saved.keyFingerprint !== aiKeyFingerprint(key) ? [] : saved?.models || [], testedAt: saved?.testedAt || null, testStatus: saved?.enabled === false ? 'disconnected' : saved?.keyFingerprint && saved.keyFingerprint !== aiKeyFingerprint(key) ? 'untested' : saved?.testStatus || 'untested' };
}
export function publicAiConnection(connection) {
  const { key, ...publicValue } = connection;
  void key;
  return publicValue;
}
export function normalizeAiUsage(provider, usage) {
  const counters = usage ? [usage.input_tokens, usage.output_tokens,
    ...(provider === 'anthropic' ? [usage.cache_read_input_tokens ?? 0, usage.cache_creation_input_tokens ?? 0] : [])] : [];
  if (!usage || !counters.every(value => Number.isSafeInteger(value) && value >= 0)) return { usageKnown: false, inputTokens: null, outputTokens: null, totalTokens: null, cachedInputTokens: null, cacheWriteTokens: null, reasoningTokens: null };
  const input = Number(usage.input_tokens || 0), output = Number(usage.output_tokens || 0);
  const cached = provider === 'openai' ? Number(usage.input_tokens_details?.cached_tokens || 0) : Number(usage.cache_read_input_tokens || 0);
  const written = provider === 'anthropic' ? Number(usage.cache_creation_input_tokens || 0) : 0;
  // OpenAI input already includes cached tokens; Claude reports caches separately.
  const inputTokens = input + (provider === 'anthropic' ? cached + written : 0);
  return { usageKnown: true, inputTokens, outputTokens: output, totalTokens: inputTokens + output,
    cachedInputTokens: cached, cacheWriteTokens: written, reasoningTokens: provider === 'openai' ? Number(usage.output_tokens_details?.reasoning_tokens || 0)
      : Number.isSafeInteger(usage.output_tokens_details?.thinking_tokens) ? usage.output_tokens_details.thinking_tokens : null };
}
export function normalizeAiModel(provider, model) {
  const unsupported = provider === 'openai'
    ? /(?:embedding|whisper|tts|audio|realtime|transcribe|image|dall-e|moderation|search|instruct|codex)/i.test(model.id) || !/^(?:gpt-|chatgpt-|o[1-9])/i.test(model.id)
    : model.capabilities?.pdf_input?.supported === false || model.capabilities?.image_input?.supported === false;
  return { id: model.id, name: model.display_name || model.id, selectable: !unsupported,
    support: unsupported ? 'unsupported' : provider === 'anthropic' && model.capabilities?.pdf_input?.supported === true ? 'pdf_supported' : 'unverified',
    structuredOutputs: model.capabilities?.structured_outputs?.supported === true, maxOutputTokens: model.max_tokens > 0 ? model.max_tokens : null };
}
export async function listAiModels(provider, key, fetcher = fetch) {
  assertProvider(provider);
  if (!key) throw new Error('API key required.');
  const models = [], cursors = new Set();
  let cursor = '';
  do {
    const url = provider === 'openai' ? 'https://api.openai.com/v1/models' : `https://api.anthropic.com/v1/models?limit=1000${cursor ? `&after_id=${encodeURIComponent(cursor)}` : ''}`;
    const response = await fetcher(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20000), headers: provider === 'openai' ? { Authorization: `Bearer ${key}` } : { 'x-api-key': key, 'anthropic-version': '2023-06-01' } });
    if (!response.ok) throw new Error(`${provider === 'openai' ? 'OpenAI' : 'Claude'} connection test failed (HTTP ${response.status}). Check the API key and account access.`);
    const body = await response.json();
    if (!Array.isArray(body.data)) throw new Error('Provider returned an invalid model list.');
    models.push(...body.data.map(model => normalizeAiModel(provider, model)));
    cursor = provider === 'anthropic' && body.has_more ? body.last_id : '';
    if (body.has_more && provider === 'anthropic' && (!cursor || cursors.has(cursor))) throw new Error('Provider model pagination could not be completed.');
    cursors.add(cursor);
  } while (cursor);
  return [...new Map(models.map(model => [model.id, model])).values()].sort((a, b) => a.id.localeCompare(b.id));
}
export async function getClaudeModel(model, key, fetcher = fetch) {
  if (!key) throw new Error('API key required.');
  const response = await fetcher(`https://api.anthropic.com/v1/models/${encodeURIComponent(model)}`, {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
  });
  if (!response.ok) throw new Error(`Claude model access could not be verified (HTTP ${response.status}). Check your API key and model access.`);
  const body = await response.json();
  if (body.id !== model) throw new Error('Claude returned an unexpected model. Refresh models and try again.');
  return normalizeAiModel('anthropic', body);
}
export function claudeOutputSchema(schema) {
  if (Array.isArray(schema)) return schema.map(claudeOutputSchema);
  if (!schema || typeof schema !== 'object') return schema;
  return Object.fromEntries(Object.entries(schema).filter(([key]) => !['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minItems', 'maxItems', 'minLength', 'maxLength'].includes(key)).map(([key, value]) => [key, claudeOutputSchema(value)]));
}
export function claudeRequest({ model, instructions, content, schema, maxTokens, metadata, stage }) {
  const body = { model, max_tokens: Math.min(maxTokens, metadata?.maxOutputTokens || maxTokens), system: instructions, messages: [{ role: 'user', content }] };
  // Strict output compilation rejects schemas with more than 16 union fields.
  // Non-strict tool output retains nulls and is validated by the caller.
  if (metadata?.structuredOutputs && claudeUnionCount(schema) <= 16) body.output_config = { format: { type: 'json_schema', schema: claudeOutputSchema(schema) } };
  else {
    body.tools = [{ name: 'register_extraction', description: 'Return the extracted register data using the required schema.', input_schema: schema }];
    const autoOnly = /^claude-(?:(?:opus|sonnet)-5-5|(?:fable|mythos)-5-1)(?:-|$)/.test(model || '');
    body.tool_choice = autoOnly ? { type: 'auto' } : { type: 'tool', name: 'register_extraction' };
    body.system = `${instructions || ''}\n\nReturn the final extraction by calling register_extraction with all required fields. entries, warnings and uncertainties must be actual JSON arrays, never strings containing JSON. Do not return prose. Use null for missing values; never invent data.`;
  }
  // Haiku 5.5 defaults to adaptive thinking, which shares max_tokens with the
  // final JSON. Plate transcription needs this allowance for complete rows.
  if (stage === 'plate_register' && /^claude-haiku-5-5(?:-|$)/.test(model || '')) {
    body.thinking = { type: 'disabled' };
    body.output_config = { ...body.output_config, effort: 'medium' };
  }
  return body;
}
function claudeUnionCount(schema) {
  if (!schema || typeof schema !== 'object') return 0;
  if (Array.isArray(schema)) return schema.reduce((sum, item) => sum + claudeUnionCount(item), 0);
  const own = (Array.isArray(schema.type) && schema.type.length > 1) || (Array.isArray(schema.anyOf) && schema.anyOf.length > 1) ? 1 : 0;
  return own + Object.values(schema).reduce((sum, value) => sum + claudeUnionCount(value), 0);
}
export async function claudeHttpError(http, key) {
  let detail = '';
  try {
    const body = await http.json();
    if (typeof body.error?.message === 'string') detail = body.error.message;
  } catch { /* Retain the HTTP status for non-JSON provider errors. */ }
  detail = detail.replaceAll(key, '[redacted]').replace(/sk-ant-[\w-]+/g, '[redacted]').slice(0, 1500);
  const error = new Error(`Claude extraction request failed (HTTP ${http.status}). ${detail || 'Check model access, PDF support and output limits.'}`);
  error.httpCode = http.status;
  return error;
}
export function parseClaudeResponse(response) {
  if (response.stop_reason === 'max_tokens') throw new Error('Claude extraction is incomplete: the per-response output limit was reached (max_tokens). This is not API key expiry or an account credit-balance error. Split the register into fewer pages before retrying; thinking tokens also use the response allowance.');
  if (!['end_turn', 'tool_use'].includes(response.stop_reason)) throw new Error(`Claude extraction stopped (${response.stop_reason || 'unknown'}). Output is incomplete; review token limits.`);
  const tool = response.content?.find(block => block.type === 'tool_use' && block.name === 'register_extraction');
  if (tool) return tool.input;
  const text = response.content?.filter(block => block.type === 'text').map(block => block.text).join('') || '';
  return JSON.parse(text);
}
// Some non-strict tool responses encode an array/object as JSON text. Decode
// only those containers required by the schema; never coerce scalar evidence.
export function decodeAiJsonContainers(schema, value) {
  const types = Array.isArray(schema?.type) ? schema.type : [schema?.type];
  if (typeof value === 'string' && types.some(type => type === 'array' || type === 'object')) {
    try { value = JSON.parse(value); } catch { return value; }
  }
  if (types.includes('array') && Array.isArray(value)) return value.map(item => decodeAiJsonContainers(schema.items, item));
  if (types.includes('object') && value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decodeAiJsonContainers(schema.properties?.[key], item)]));
  }
  return value;
}
