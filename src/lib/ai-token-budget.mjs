import { randomUUID } from 'node:crypto';

const ID = 'ai-token-budget';
const initial = () => ({ limit: null, usedTokens: 0, reservedTokens: 0, unknownCalls: 0, reservations: [], version: 0, startedAt: null });
export function publicTokenBudget(record = initial()) {
  const { limit, usedTokens, reservedTokens, startedAt, unknownCalls = 0 } = record;
  return { limit, usedTokens, reservedTokens, startedAt, unknownCalls,
    remainingTokens: limit == null ? null : Math.max(0, limit - usedTokens - reservedTokens) };
}
export async function getTokenBudget(db) {
  return publicTokenBudget(await db.collection('app_settings').findOne({ _id: ID }) || initial());
}
async function ensureBudget(db) {
  const collection = db.collection('app_settings');
  await collection.updateOne({ _id: ID }, { $setOnInsert: initial() }, { upsert: true });
  return collection;
}
export async function saveTokenBudget(db, limit, userId) {
  if (limit !== null && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error('Token limit must be a positive whole number, or blank for unlimited.');
  const collection = await ensureBudget(db);
  for (let attempt = 0; attempt < 20; attempt++) {
    const record = await collection.findOne({ _id: ID });
    if (limit !== null && record.unknownCalls > 0) throw new Error('An unlimited AI call has unreported usage. A cumulative token limit cannot be verified; keep unlimited until its usage is reconciled.');
    if (limit !== null && record.reservations.some(item => !item.limited)) throw new Error('Wait for running AI calls to finish before setting a token limit.');
    if (limit !== null && limit < record.usedTokens + record.reservedTokens) throw new Error('Token limit cannot be lower than tokens already used or reserved for running calls.');
    const result = await collection.updateOne({ _id: ID, version: record.version }, {
      $set: { limit, startedAt: record.startedAt || (limit !== null ? new Date() : null), updatedAt: new Date(), updatedBy: String(userId || 'admin') }, $inc: { version: 1 },
    });
    if (result.matchedCount) return getTokenBudget(db);
  }
  throw new Error('AI token budget is busy. Try saving again.');
}
export async function reserveTokens(db, inputTokens, maxTokens) {
  const collection = await ensureBudget(db);
  for (let attempt = 0; attempt < 20; attempt++) {
    const record = await collection.findOne({ _id: ID });
    const limited = record.limit !== null;
    if (limited && (!Number.isSafeInteger(inputTokens) || inputTokens < 0)) throw new Error('Token limit changed. Retry extraction so input tokens can be counted.');
    const outputTokens = limited ? Math.min(maxTokens, record.limit - record.usedTokens - record.reservedTokens - inputTokens) : maxTokens;
    if (outputTokens < 16) throw new Error('AI token limit reached, or this PDF exceeds the remaining budget. Increase the limit in Connections to continue.');
    const reservation = { id: randomUUID(), limited, tokens: limited ? inputTokens + outputTokens : 0, outputTokens };
    const result = await collection.updateOne({ _id: ID, version: record.version }, {
      $push: { reservations: reservation }, $inc: { reservedTokens: reservation.tokens, version: 1 },
    });
    if (result.matchedCount) return reservation;
  }
  throw new Error('AI token budget is busy. Retry extraction.');
}
export async function settleTokens(db, reservation, usage, sent) {
  // Missing usage after sending might still be billed: keep the full allowance charged.
  const charged = sent ? (usage.usageKnown ? usage.totalTokens : reservation.tokens) : 0;
  const collection = db.collection('app_settings');
  const record = await collection.findOne({ _id: ID });
  await collection.updateOne({ _id: ID, 'reservations.id': reservation.id }, {
    $pull: { reservations: { id: reservation.id } },
    $inc: { reservedTokens: -reservation.tokens, usedTokens: record.startedAt ? charged : 0,
      unknownCalls: record.startedAt && sent && !reservation.limited && !usage.usageKnown ? 1 : 0, version: 1 },
  });
}
