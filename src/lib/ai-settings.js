import "server-only";
import { database } from './mongodb';
import { sessionSecret } from './session-secret.mjs';
import { getTokenBudget } from './ai-token-budget.mjs';
import { aiKeyFingerprint, assertProvider, resolveAiConnection, publicAiConnection, sealAiKey, listAiModels, getClaudeModel } from './ai-provider.mjs';
const ID = 'ai-connections';

export async function getAiSettings({ signal } = {}) {
  const db = await database({ ensureIndexes: false, interactive: true });
  return await db.collection('app_settings').findOne({ _id: ID }, { maxTimeMS: 5000, signal }) || {};
}
export async function getAiPublicState({ queueOnly = false, signal } = {}) {
  const settings = process.env.MONGODB_URI ? await getAiSettings({ signal }) : {};
  const provider = assertProvider(settings.activeProvider || process.env.AI_PROVIDER || 'openai');
  const connections = Object.fromEntries(['openai', 'anthropic'].map(name => [name, publicAiConnection(resolveAiConnection(settings, name, process.env, sessionSecret()))]));
  if (queueOnly) return { activeProvider: provider, enabled: connections[provider].enabled, model: connections[provider].model,
    connections: Object.fromEntries(Object.entries(connections).map(([name, connection]) => [name, { enabled: connection.enabled, model: connection.model, testStatus: connection.testStatus }])) };
  const tokenBudget = process.env.MONGODB_URI ? await getTokenBudget(await database({ ensureIndexes: false, interactive: true })) : { limit: null, usedTokens: 0, reservedTokens: 0, remainingTokens: null, startedAt: null };
  return { activeProvider: provider, enabled: connections[provider].enabled, model: connections[provider].model, connections, tokenBudget };
}
export async function requireAiConnection({ provider: requestedProvider } = {}) {
  const settings = await getAiSettings();
  const provider = assertProvider(requestedProvider || settings.activeProvider || process.env.AI_PROVIDER || 'openai');
  const connection = resolveAiConnection(settings, provider, process.env, sessionSecret());
  if (!connection.enabled) throw new Error('AI extraction is disconnected. Connect a provider in Connections, or use extracted JSON.');
  if (!connection.model) throw new Error('Select an extraction model in Connections.');
  const metadata = connection.models.find(model => model.id === connection.model);
  if (metadata?.selectable === false) throw new Error('This model does not support PDF extraction. Choose another model.');
  return { ...connection, metadata };
}
export async function updateAiSettings(input, session) {
  const { action, provider, apiKey, model } = input;
  assertProvider(provider);
  if (action !== 'connect' && apiKey?.trim()) throw new Error('Use Connect / update key to change the credential.');
  const db = await database();
  const previous = await getAiSettings();
  const current = resolveAiConnection(previous, provider, process.env, sessionSecret());
  const path = `connections.${provider}`;
  const set = { updatedAt: new Date(), updatedBy: String(session.user?.userId || 'admin') }, unset = {};
  if (action === 'disconnect') {
    set[`${path}.enabled`] = false; set[`${path}.testStatus`] = 'disconnected';
    unset[`${path}.encryptedKey`] = ''; unset[`${path}.testedAt`] = ''; unset[`${path}.models`] = '';
  } else if (action === 'connect' || action === 'test') {
    const key = apiKey?.trim() || current.key;
    if (action === 'test' && !current.enabled && !apiKey?.trim()) throw new Error('Provider disconnected. Use Connect to enable it.');
    let models;
    try { models = await listAiModels(provider, key); }
    catch (error) {
      // A failed replacement key must not change the current credential or its test state.
      if (!apiKey?.trim()) await db.collection('app_settings').updateOne({ _id: ID }, { $set: { [`${path}.testStatus`]: 'failed', [`${path}.testedAt`]: new Date() } }, { upsert: true });
      throw error;
    }
    set[`${path}.keyFingerprint`] = aiKeyFingerprint(key); set[`${path}.models`] = models; set[`${path}.testStatus`] = 'verified'; set[`${path}.testedAt`] = new Date();
    if (action === 'connect') { set[`${path}.enabled`] = true; if (apiKey?.trim()) set[`${path}.encryptedKey`] = sealAiKey(key, sessionSecret()); }
  } else if (action === 'select') {
    if (!current.enabled) throw new Error('Connect this provider before selecting it.');
    let chosen = current.models.find(item => item.id === model);
    if (!chosen && provider === 'anthropic' && /^claude-[\w-]+$/.test(model || '')) {
      chosen = await getClaudeModel(model, current.key);
      if (chosen.selectable) {
        set[`${path}.models`] = [...current.models, chosen];
        set[`${path}.keyFingerprint`] = aiKeyFingerprint(current.key);
        set[`${path}.testStatus`] = 'verified';
        set[`${path}.testedAt`] = new Date();
      }
    }
    if (!chosen?.selectable) throw new Error('Refresh models and select an available PDF extraction model.');
    set.activeProvider = provider; set[`${path}.model`] = model;
  } else throw new Error('Unknown AI connection action.');
  await db.collection('app_settings').updateOne({ _id: ID }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { upsert: true });
  return getAiPublicState();
}
export async function aiUsageReport() {
  const db = await database();
  const [history, totals] = await Promise.all([
    db.collection('ai_usage').find({}, { projection: { rawUsage: 0, rawOutput: 0, parsedResult: 0 } }).sort({ startedAt: -1 }).limit(50).toArray(),
    db.collection('ai_usage').aggregate([{ $group: { _id: { provider: '$provider', model: '$model' }, calls: { $sum: 1 }, inputTokens: { $sum: '$inputTokens' }, outputTokens: { $sum: '$outputTokens' }, totalTokens: { $sum: '$totalTokens' }, cachedInputTokens: { $sum: '$cachedInputTokens' }, cacheWriteTokens: { $sum: '$cacheWriteTokens' }, unreportedCalls: { $sum: { $cond: [{ $eq: ['$usageKnown', true] }, 0, 1] } } } }]).toArray(),
  ]);
  return { history: history.map(({ _id, ...record }) => ({ id: String(_id), ...record })), totals, scope: 'Calls recorded by this app since tracking was enabled. Unreported usage is unknown, not zero.' };
}
