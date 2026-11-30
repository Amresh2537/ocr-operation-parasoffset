import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { dispatchSourceReferences } from '../../bridge/dispatch-references.mjs';
import { dispatchAiSourceSignature, dispatchAiPolicyId } from './dispatch-ai-policy.mjs';
import { dispatchPartyKey } from './dispatch-party-name.mjs';

export const dispatchAiDecisionSchema = z.object({
  decision: z.enum(['correct', 'recheck', 'hold']), confidence: z.number().min(0).max(100), explanation: z.string().trim().min(1).max(1500),
  corrections: z.object({ jobCardNo: z.string().regex(/^\d{1,10}$/).nullable(), serialReference: z.string().regex(/^\d{1,10}$/).nullable(),
    orderId: z.number().int().positive().nullable(), linkedDnNos: z.string().max(500).nullable() }).strict(),
  evidence: z.array(z.object({ field: z.enum(['jobCardNo', 'serialReference', 'linkedDnNos']), quote: z.string().min(1).max(500) }).strict()).max(10),
}).strict();

export function dispatchAiEligible(row) {
  return ['REVIEW_REQUIRED', 'ERROR'].includes(row.processingState) && row.sourcePresent && !row.attemptId && !row.erpTransactionId
    && !row.reviewHold && !['charge_only', 'accounting_only'].includes(row.quantityRole);
}

export function validateDispatchAiCorrections(row, context, raw, minConfidence = 98) {
  const decision = dispatchAiDecisionSchema.parse(raw);
  if (decision.decision === 'hold' || decision.confidence < minConfidence || context.truncated) return { decision: 'hold', explanation: decision.explanation, values: {} };
  const source = dispatchSourceReferences(row), values = {};
  const sourceText = String(context.sourceText || '');
  for (const [field, value] of Object.entries(decision.corrections)) {
    if (value == null) continue;
    const current = field === 'jobCardNo' ? source.jobReference : field === 'orderId' ? row.overrides?.values?.orderId : source[field];
    if (String(current ?? '') === String(value)) continue;
    if (field !== 'orderId') {
      const proof = decision.evidence.find(item => item.field === field && sourceText.includes(item.quote));
      const references = field === 'linkedDnNos' ? value.split(/[\s,]+/).filter(Boolean) : [value];
      if (!proof || !references.length || references.some(reference => !proof.quote.includes(reference)))
        throw Error('AI reference correction has no exact supporting source quotation.');
      if (field !== 'linkedDnNos' && !new RegExp(`(^|\\D)${value}(\\D|$)`).test(proof.quote)) throw Error('AI reference is not a complete printed number.');
      const label = field === 'jobCardNo' ? '(?:JOB(?:\\s*(?:CARD|NO\\.?))?|J/?C)' : '(?:S\\.?\\s*NO\\.?|SERIAL(?:\\s*NO\\.?)?|S/N)';
      if (field !== 'linkedDnNos' && !new RegExp(`\\b${label}\\s*[:#.=-]*\\s*0*${value}(?=\\D|$)`, 'i').test(proof.quote))
        throw Error('AI reference quotation does not identify the matching JOB or S.No label.');
    }
    if (field === 'linkedDnNos' && /delivery|^dn$/i.test(source.voucherTypeName || '')) throw Error('AI cannot invent a prerequisite DN for a delivery document.');
    values[field] = value;
  }
  if (values.orderId) {
    const order = context.orders.find(order => Number(order.id) === values.orderId);
    const job = values.jobCardNo || source.jobReference;
    if (!order || Number(order.jobCardNo) !== Number(job) || dispatchPartyKey(order.partyName) !== dispatchPartyKey(source.partyName))
      throw Error('AI selected an order outside the live JOB/customer evidence.');
  }
  if (decision.decision === 'recheck' && Object.keys(values).length) throw Error('A recheck decision cannot contain field changes.');
  return { ...decision, values };
}

async function reserveDailyCall(db, policy, now) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
  const key = `${policy.companyKey}:${day}`;
  const locks = db.collection('dispatch_ai_locks'), owner = randomUUID();
  await locks.deleteOne({ _id: key, expiresAt: { $lte: now } });
  try { await locks.insertOne({ _id: key, owner, expiresAt: new Date(now.getTime() + 60000) }); }
  catch (error) { if (error.code === 11000) return false; throw error; }
  try {
    const usage = db.collection('dispatch_ai_daily_usage');
    const current = await usage.findOne({ _id: key });
    if ((current?.used || 0) >= Math.min(100, Math.max(1, policy.dailyLimit || 20))) return false;
    if (current) await usage.updateOne({ _id: key }, { $inc: { used: 1 }, $set: { updatedAt: now } });
    else await usage.insertOne({ _id: key, used: 1, companyKey: policy.companyKey, day, updatedAt: now });
    return true;
  } finally { await locks.deleteOne({ _id: key, owner }); }
}

export async function runDispatchAiReview(db, io, { limit = 1 } = {}) {
  const policy = await db.collection('dispatch_settings').findOne({ _id: dispatchAiPolicyId });
  if (!policy?.enabled || !policy.companyKey || policy.provider !== 'anthropic') return { status: 'OFF', reviewed: 0 };
  if (io.companyKey !== undefined && io.companyKey !== policy.companyKey) return { status: 'OFF', reviewed: 0 };
  let connection;
  try { connection = await io.connection(); }
  catch { return { status: 'UNAVAILABLE', reviewed: 0, reason: 'Claude connection is unavailable. Check Connections.' }; }
  if (connection.provider !== 'anthropic') return { status: 'UNAVAILABLE', reviewed: 0, reason: 'This fallback requires the saved Claude connection.' };
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const rows = await db.collection('dispatch_lines').find({ companyKey: policy.companyKey, sourcePresent: true,
    processingState: { $in: ['REVIEW_REQUIRED', 'ERROR'] }, attemptId: { $in: [null] }, erpTransactionId: { $in: [null] },
    voucherDate: { $gte: '2026-04-01', $lte: today }, quantityRole: { $nin: ['charge_only', 'accounting_only'] },
    $or: [{ reviewHold: { $exists: false } }, { reviewHold: null }],
  }).sort({ aiReviewedAt: 1, voucherDate: -1, sourceLineIndex: 1 }).limit(20).toArray();
  const result = { status: 'IDLE', reviewed: 0, posted: 0, held: 0, results: [] };
  const startedAt = Date.now();
  let contextFailures = 0;
  for (const row of rows) {
    if (Date.now() - startedAt > 60000 || contextFailures >= 3 || result.reviewed >= Math.min(3, Math.max(1, policy.maxPerRun || 1), limit)) break;
    if (!dispatchAiEligible(row)) continue;
    let context;
    try { context = await io.context(row); } catch {
      contextFailures++;
      await db.collection('dispatch_lines').updateOne({ _id: row._id }, { $set: { aiReviewedAt: new Date(),
        aiReview: { state: 'DEFERRED', reason: 'Live ERP review context is unavailable; no AI request was sent.' } } });
      continue;
    }
    const inputHash = createHash('sha256').update(JSON.stringify([1, String(row._id), dispatchAiSourceSignature(row),
      row.flags || [], context.input, connection.model])).digest('hex');
    const reviews = db.collection('dispatch_ai_reviews');
    // A durable unique claim prevents repeated paid calls, including unknown provider outcomes.
    try { await reviews.insertOne({ _id: inputHash, lineId: row._id, companyKey: row.companyKey, generation: policy.generation,
      status: 'STARTED', sourceSignature: dispatchAiSourceSignature(row), startedAt: new Date(), provider: 'anthropic', model: connection.model }); }
    catch (error) { if (error.code === 11000) continue; throw error; }
    if (!(await reserveDailyCall(db, policy, new Date()))) {
      await reviews.deleteOne({ _id: inputHash, status: 'STARTED' });
      result.status = 'LIMIT'; break;
    }
    result.reviewed++;
    const actor = { type: 'automatic-ai-review', userId: policy.enabledBy, generation: policy.generation, reviewId: inputHash };
    try {
      const raw = await io.generate(connection, context.input, inputHash);
      const decision = validateDispatchAiCorrections(row, context, raw, Math.max(95, policy.minConfidence || 98));
      await reviews.updateOne({ _id: inputHash }, { $set: { decision, status: 'REVIEWED', reviewedAt: new Date() } });
      const currentPolicy = await db.collection('dispatch_settings').findOne({ _id: dispatchAiPolicyId });
      const current = await db.collection('dispatch_lines').findOne({ _id: row._id });
      if (!currentPolicy?.enabled || currentPolicy.generation !== policy.generation || !current || !dispatchAiEligible(current)
        || Number(current.version || 0) !== Number(row.version || 0) || dispatchAiSourceSignature(current) !== dispatchAiSourceSignature(row))
        throw Error('Policy or document changed during AI review. No correction applied.');
      let updated = current;
      if (decision.decision !== 'hold') {
        updated = Object.keys(decision.values).length ? await io.correct(current, decision.values, actor)
          : await io.recheck(current, actor);
      }
      const ready = updated.processingState === 'READY_TO_POST' && decision.decision !== 'hold';
      await reviews.updateOne({ _id: inputHash }, { $set: { status: ready ? 'READY_TO_POST' : 'HELD',
        approvedSourceSignature: ready ? dispatchAiSourceSignature(updated) : null,
        authorizedUntil: new Date(Date.now() + 5 * 60_000) } });
      if (ready && policy.autoPost) updated = await io.post(updated, actor);
      const posted = ['POSTED', 'ALREADY_RECORDED'].includes(updated.processingState);
      result.posted += Number(posted); result.held += Number(!posted);
      const outcome = { lineId: String(row._id), voucher: row.voucherNumber, state: updated.processingState,
        decision: decision.decision, explanation: decision.explanation };
      await reviews.updateOne({ _id: inputHash }, { $set: { status: posted ? 'POSTED' : 'HELD', outcome, finishedAt: new Date() } });
      await db.collection('dispatch_lines').updateOne({ _id: row._id }, { $set: { aiReviewedAt: new Date(), aiReview: { id: inputHash, ...outcome } } });
      result.results.push(outcome);
    } catch {
      // Provider errors may include credentials. Details stay in the shared AI usage ledger.
      await reviews.updateOne({ _id: inputHash }, { $set: { status: 'HELD', reason: 'AI review could not safely finish. Normal ERP review remains required.', finishedAt: new Date() } });
      await db.collection('dispatch_lines').updateOne({ _id: row._id }, { $set: { aiReviewedAt: new Date(), aiReview: { id: inputHash, state: 'HELD', reason: 'AI review could not safely finish; manual review remains available.' } } });
      result.held++;
    }
  }
  if (result.reviewed) result.status = 'COMPLETE';
  else if (contextFailures) { result.status = 'UNAVAILABLE'; result.reason = 'Live ERP review context is unavailable; no AI request was sent.'; }
  return result;
}
