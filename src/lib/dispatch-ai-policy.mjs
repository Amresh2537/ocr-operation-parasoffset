import { createHash, randomUUID } from 'node:crypto';
import { effectiveDispatchSource } from './dispatch-effective-source.mjs';

export const dispatchAiPolicyId = 'ai-fallback';
export async function setDispatchAiPolicy(db, input, actor) {
  const fail = message => Object.assign(Error(message), { status: 409 });
  if (!actor?.userId || !['mcp', 'user'].includes(actor.type)) throw fail('An authenticated user instruction is required.');
  const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!companyKey) throw fail('The dispatch company is not configured.');
  const collection = db.collection('dispatch_settings');
  const previous = await collection.findOne({ _id: dispatchAiPolicyId });
  if (Number(previous?.version || 0) !== input.version) throw fail('AI fallback settings changed. Read the latest settings first.');
  if (previous?.companyKey && previous.companyKey !== companyKey) throw fail('The saved AI fallback company differs.');
  const next = { enabled: input.enabled, companyKey, provider: 'anthropic', autoPost: input.autoPost,
    dailyLimit: input.dailyLimit, minConfidence: 98, maxPerRun: 1, version: input.version + 1,
    generation: randomUUID(), updatedAt: new Date(), enabledBy: String(actor.userId) };
  const event = { at: next.updatedAt, actor, before: previous ? { enabled: previous.enabled, autoPost: previous.autoPost, version: previous.version } : null,
    after: { enabled: next.enabled, autoPost: next.autoPost, version: next.version } };
  if (previous) {
    const saved = await collection.updateOne({ _id: dispatchAiPolicyId, ...(previous.version === undefined ? { version: { $exists: false } } : { version: input.version }) },
      { $set: next, $push: { history: event } });
    if (!saved.matchedCount) throw fail('AI fallback settings changed. Read the latest settings first.');
  } else {
    try { await collection.insertOne({ _id: dispatchAiPolicyId, ...next, history: [event] }); }
    catch (error) { if (error.code === 11000) throw fail('AI fallback settings changed. Read the latest settings first.'); throw error; }
  }
  return next;
}
export function dispatchAiSourceSignature(row) {
  const source = effectiveDispatchSource(row);
  const fields = ['companyKey', 'voucherGuid', 'sourceAlterId', 'sourceFingerprint', 'voucherNumber', 'voucherTypeName', 'voucherDate',
    'partyName', 'itemName', 'description', 'quantity', 'unit', 'jobReference', 'serialReference', 'challanNo', 'linkedDnNos', 'rate', 'amount'];
  return createHash('sha256').update(JSON.stringify([fields.map(field => source[field] ?? null), row.overrides?.values || {},
    Boolean(row.overrides?.confirmQuantityException)])).digest('hex');
}
export async function dispatchAiPostingAllowed(db, row, actor) {
  if (actor?.type !== 'automatic-ai-review' || !actor.reviewId || !actor.generation || !row) return false;
  const [policy, review] = await Promise.all([
    db.collection('dispatch_settings').findOne({ _id: dispatchAiPolicyId }),
    db.collection('dispatch_ai_reviews').findOne({ _id: actor.reviewId }),
  ]);
  return Boolean(policy?.enabled && policy.autoPost && policy.generation === actor.generation && policy.companyKey === row.companyKey
    && review?.status === 'READY_TO_POST' && review.generation === policy.generation && review.companyKey === row.companyKey
    && String(review.lineId) === String(row._id) && review.approvedSourceSignature === dispatchAiSourceSignature(row)
    && new Date(review.authorizedUntil) > new Date());
}
