import { createHash, randomUUID } from 'node:crypto';
import { groupAiDefaults, normalizeGroupAiConfig, validateGroupSuggestions } from './group-ai-policy.mjs';
const dayKey = date => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);
async function lock(db, key, now) {
  const collection = db.collection('group_ai_locks');
  await collection.deleteOne({ _id: key, expiresAt: { $lte: now } });
  const owner = randomUUID();
  try { await collection.insertOne({ _id: key, owner, expiresAt: new Date(now.getTime() + 600000) }); return { key, owner }; }
  catch (error) { if (error.code === 11000) return null; throw error; }
}
const unlock = (db, held) => held ? db.collection('group_ai_locks').deleteOne({ _id: held.key, owner: held.owner }) : null;
export async function runGroupAi({ db, key, config = groupAiDefaults, loadContext, generate, now = () => new Date() }) {
  config = normalizeGroupAiConfig(config);
  if (!config.enabled) return { status: 'OFF', message: 'AI off. Manual review and group confirmation remain available.' };
  let held;
  try {
    const context = await loadContext();
    if (!context.rows.length) return { status: 'EMPTY', message: 'No stored rows in this group.' };
    const fingerprint = createHash('sha256').update(JSON.stringify({ version: 1, key, input: context.input, rules: context.rules, model: context.model })).digest('hex');
    const cache = db.collection('group_ai_cache');
    const present = await cache.findOne({ _id: fingerprint });
    if (present?.result && new Date(present.expiresAt) > now()) return { status: 'READY', cached: true, cacheKey: fingerprint, ...validateGroupSuggestions(present.result, context, config) };
    held = await lock(db, `group:${fingerprint}`, now());
    if (!held) return { status: 'BUSY', message: 'Group suggestion is already being prepared. Continue manual review or check again.' };
    const repeated = await cache.findOne({ _id: fingerprint });
    if (repeated?.result && new Date(repeated.expiresAt) > now()) return { status: 'READY', cached: true, cacheKey: fingerprint, ...validateGroupSuggestions(repeated.result, context, config) };
    const day = dayKey(now());
    const dailyLock = await lock(db, `daily:${day}`, now());
    if (!dailyLock) return { status: 'BUSY', message: 'AI budget is busy. Manual review remains available.' };
    try {
      const usage = db.collection('group_ai_daily_usage');
      const current = await usage.findOne({ _id: day });
      if ((current?.used || 0) >= config.dailyLimit) return { status: 'LIMIT', message: 'Daily group AI call limit reached. Continue without AI.' };
      if (current) await usage.updateOne({ _id: day }, { $set: { used: current.used + 1, updatedAt: now() } });
      else await usage.insertOne({ _id: day, used: 1, updatedAt: now() });
    } finally { await unlock(db, dailyLock); }
    // Reservation counts failed/uncertain provider calls too. Never retry paid calls automatically.
    const result = await generate(context.input);
    const at = now();
    const record = { result, createdAt: at, expiresAt: new Date(at.getTime() + config.cacheHours * 3600000) };
    if (present) await cache.updateOne({ _id: fingerprint }, { $set: record });
    else await cache.insertOne({ _id: fingerprint, ...record });
    return { status: 'READY', cached: false, cacheKey: fingerprint, ...validateGroupSuggestions(result, context, config) };
  } catch {
    // Provider errors can contain credentials/request headers: never forward or log them.
    return { status: 'UNAVAILABLE', message: 'AI suggestion unavailable. Manual ERP review remains available.' };
  } finally { await unlock(db, held); }
}
