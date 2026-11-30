import { createHash, randomUUID } from 'node:crypto';
import { dispatchWorkerHealth } from './dispatch-worker-health.mjs';
const receivedAutomationId = 'received-automation';

const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const company = env => String(env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
const writes = env => String(env.DISPATCH_WRITE_ENABLED).toLowerCase() === 'true';
const view = policy => ({ enabled: Boolean(policy?.enabled), version: Number(policy?.version || 0),
  companyKey: policy?.companyKey || null, sourceReviewAuthorized: Boolean(policy?.sourceReviewAuthorized) });

export async function dispatchAutomationStatus(db, env = process.env) {
  const [policy, worker] = await Promise.all([
    db.collection('dispatch_settings').findOne({ _id: receivedAutomationId }),
    db.collection('dispatch_settings').findOne({ _id: 'automatic-worker' }, { projection: {
      companyKey: 1, status: 1, heartbeatAt: 1, lastCompletedAt: 1, lastError: 1,
    } }),
  ]);
  return { ...view(policy), enabled: Boolean(policy?.enabled && policy.companyKey === company(env)),
    configuredCompanyKey: company(env), writesEnabled: writes(env), worker: dispatchWorkerHealth(worker, company(env)),
    scope: 'company', notes: ['Enabled is authorization, not proof of completed posting. Inspect run results and posting summary.',
      'Customer-scoped processing can run through dispatch_process_pending while this general queue is paused.'] };
}

export async function setDispatchAutomation(db, input, actor, env = process.env) {
  if (!actor?.userId || !['mcp', 'user'].includes(actor.type)) throw fail('An authenticated user instruction is required.', 403);
  if (!company(env) || input.companyKey !== company(env)) throw fail('Use the exact configured company key.');
  if (input.enabled && !writes(env)) throw fail('ERP writes are disabled on this server; configure DISPATCH_WRITE_ENABLED=true.', 503);
  const collection = db.collection('dispatch_settings');
  const previous = await collection.findOne({ _id: receivedAutomationId });
  if (previous?.companyKey && previous.companyKey !== input.companyKey) throw fail('The saved automation company differs.');
  if (Number(previous?.version || 0) !== input.version) throw fail('Automation changed. Read its current status first.');
  const next = { enabled: input.enabled, companyKey: input.companyKey, sourceReviewAuthorized: input.enabled,
    version: input.version + 1, generation: randomUUID(), enabledBy: String(actor.userId), updatedAt: new Date() };
  const event = { actor, at: next.updatedAt, note: input.note, before: view(previous), after: view(next) };
  if (previous) {
    const result = await collection.updateOne({ _id: receivedAutomationId,
      version: previous.version === undefined ? { $exists: false } : input.version,
      generation: previous.generation === undefined ? { $exists: false } : previous.generation,
    }, { $set: next, $push: { history: event } });
    if (!result.matchedCount) throw fail('Automation changed. Read its current status first.');
  } else {
    try { await collection.insertOne({ _id: receivedAutomationId, ...next, history: [event] }); }
    catch (error) { if (error.code === 11000) throw fail('Automation changed. Read its current status first.'); throw error; }
  }
  return { ...view(next), scope: 'company' };
}

// Explicit customer work uses the existing durable voucher queue, independently
// of company-wide automation. Every step still rechecks source and ERP guards.
export async function processMcpPending(db, input, actor, { startReceivedPush, stepReceivedPush }, env = process.env) {
  if (!company(env) || input.companyKey !== company(env)) throw fail('Use the exact configured company key.');
  if (!writes(env)) throw fail('ERP writes are disabled on this server.', 503);
  const buyer = input.buyer.trim();
  if (!buyer) throw fail('An exact customer name is required.', 400);
  const escaped = buyer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const scope = { companyKey: input.companyKey, partyName: { $regex: `^${escaped}$`, $options: 'i' } };
  const key = `mcp-pending:${createHash('sha256').update(JSON.stringify([input.companyKey, buyer.toLowerCase()])).digest('hex')}`;
  let run = await startReceivedPush(db, actor, { key, scope });
  const deadline = Date.now() + 120_000;
  for (let step = 0; step < input.maxVouchers && run?.status === 'RUNNING' && Date.now() < deadline; step++) {
    try { run = await stepReceivedPush(db, run.runId, key); }
    catch (error) { if (error.status === 409) return { buyer, run, busy: true, message: error.message }; throw error; }
  }
  return { buyer, run, morePending: run?.status === 'RUNNING',
    message: 'DNs precede invoices. Held items retain their blockers; only verified ERP writes count as posted. Repeat this tool if morePending is true.' };
}
