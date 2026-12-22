import { automaticSourceIssues } from './automatic-source.mjs';
import { bulkReviewSource } from './bulk-review.mjs';
import { approveBatchRow } from './batch-approval.mjs';
import { applyProductionPolicy, eligibleMachines, matchingMachineName } from './production-policy.mjs';
import { rankOperationCandidates } from './operation-matcher.mjs';
import { rankMachineCandidates } from './machine-matcher.mjs';
import { jobIdentityConflict } from './job-number-review.mjs';
import { loadGroupRows } from './erp-groups.mjs';
import { isCompletedWork } from './completed-work.mjs';
import { saveBlock, saveFailure } from './save-eligibility.mjs';
import { processingOutcome, processingSummary, logProcessing, temporaryFailure } from './processing-outcome.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { readPdfMachineCatalog } from './pdf-machine-catalog.mjs';

export function automaticSourceBlock(row) {
  const issues = automaticSourceIssues(row);
  return issues.length ? issues.map(issue => issue.reason).join('; ') : null;
}

// Fresh deterministic matchers; AI suggestions and old readiness are not authority.
// Shared promise caches are scoped to this request; failed reads are evicted.
export async function processAutomaticGroup({ db, queue, key, actor, read, discover, skillsFor, mapCandidates, scopeOperations, assess, semanticKey, excludeIds = [], budgetMs = 120000 }) {
  const rows = await loadGroupRows(db, key);
  if (!rows.length) throw new Error('Group not found. Refresh the group list.');
  const cache = new Map();
  function cached(name, action) {
    if (!cache.has(name)) cache.set(name, Promise.resolve().then(action).catch(error => { cache.delete(name); throw error; }));
    return cache.get(name);
  }
  function readArray(path) {
    return cached(path, async () => {
      const result = path === '/api/schedule/machines' ? await readPdfMachineCatalog(read) : await read(path);
      if (result.code !== 200 || !Array.isArray(result.body)) throw Object.assign(new Error(`ERP lookup failed (HTTP ${result.code}).`), { reasonCode: 'erp_lookup_failed', httpCode: result.code });
      return result.body;
    });
  }
  const results = [], eligible = [], preparationAttempts = new Map();
  const excluded = new Set(excludeIds);
  const started = Date.now();
  let prepared = 0, remaining = 0;
  // Serial preparation preserves per-operation duplicate checks and bounds
  // master lookup memory; the durable save queue executes three operations.
  for (const row of rows) {
    const id = String(row._id);
    if (excluded.has(id)) continue;
    if (prepared >= 20 || Date.now() - started >= budgetMs) { remaining++; continue; }
    prepared++;
    if (isCompletedWork(row)) { results.push(processingOutcome(row, { id, status: 'ALREADY_SAVED' }, 'matching')); continue; }
    if (['QUEUED', 'RUNNING'].includes(row.saveQueue?.status)) { results.push(processingOutcome(row, { id, status: row.saveQueue.status }, 'save')); continue; }
    if (row.status === 'MATCHED' && !saveBlock(row)) { eligible.push(id); continue; }
    let stage = 'validation', attempts = 0;
    while (attempts < 3) {
      attempts++;
      try {
        const sourceIssues = automaticSourceIssues(row);
        if (sourceIssues.length) throw Object.assign(new Error(sourceIssues.map(issue => issue.reason).join('; ')), { reasonCode: sourceIssues[0].code, issues: sourceIssues, recommendedAction: [...new Set(sourceIssues.map(issue => issue.action))].join(' ') });
        stage = 'matching';
        const source = applyProductionPolicy(bulkReviewSource({ ...row, autoReadiness: {} }));
        // Drop suggested IDs; only fresh matching below can supply them.
        const skills = await skillsFor(row);
        const search = await cached(`cards:${JSON.stringify([row.jobNumber, row.jobName, row.clientName, row.reference, row.processType, row.sourceGroup, row.sourceParty])}`, () => discover({ ...source, ...skills }, read));
        const card = search.suggested;
        if (!search.autoSelected || !card || card.closed || jobIdentityConflict(source, card)) throw Object.assign(new Error('Job Card identity is ambiguous, closed or conflicts with the source.'), { reasonCode: 'job_card_needs_review' });
        const [rawOperations, rawMachines] = await Promise.all([readArray(`/api/schedule/operations?status=all&jobCardNumber=${card.jobCardNumber}`), readArray('/api/schedule/machines')]);
        const mapped = mapCandidates(scopeOperations(rawOperations, card, search.cards.filter(item => item.jobCardNumber === card.jobCardNumber)), rawMachines);
        const machines = eligibleMachines(mapped.machines, source);
        const machine = rankMachineCandidates(machines, matchingMachineName(source), skills).autoSelected;
        if (!machine) throw Object.assign(new Error('No unambiguous source machine match.'), { reasonCode: 'machine_needs_review' });
        const operation = rankOperationCandidates(mapped.operations, { ...source, machineId: machine.id, filename: row.fileName, operationAliases: skills.operationAliases, learnedOperationAliases: skills.learnedOperationAliases }).autoSelected;
        if (!operation) throw Object.assign(new Error('No unambiguous ERP operation/item match.'), { reasonCode: 'operation_needs_review' });
        const selected = { ...source, jobCardNumber: Number(card.jobCardNumber), jobCardKey: card.cardKey, selectedOperationId: Number(operation.operationId), actualMachineId: Number(machine.id) };
        stage = 'validation';
        const approved = await approveBatchRow({ db, row, source: selected, actor, reviewNote: 'Automatic deterministic source and live ERP validation.', assess, semanticKey, automatic: true });
        if (approved.status === 'ALREADY_SAVED') results.push(processingOutcome(row, { id, ...approved }, stage, attempts));
        else { eligible.push(id); preparationAttempts.set(id, attempts); }
        break;
      } catch (error) {
        // Approval may have committed before a Mongo reply was lost. Reload
        // before retrying; never stamp a stale approval or replay a write.
        const current = await db.collection('entries').findOne({ _id: row._id });
        if (current?.status === 'MATCHED' && !saveBlock(current)) { eligible.push(id); break; }
        if (temporaryFailure(error) && attempts < 3 && Date.now() - started < Math.min(60000, budgetMs / 2) && current?.status === 'PENDING_REVIEW' && !current.attemptId && String(current.updatedAt) === String(row.updatedAt)) { await delay(200 * 2 ** (attempts - 1)); continue; }
        const result = processingOutcome(row, { id, status: current?.attemptId ? 'VERIFICATION_REQUIRED' : 'BLOCKED', ...saveFailure(error), recommendedAction: error.recommendedAction, httpCode: error.httpCode, retryable: temporaryFailure(error) }, stage, attempts);
        results.push(result); logProcessing(result);
        await db.collection('entries').updateOne({ _id: row._id, updatedAt: row.updatedAt, status: 'PENDING_REVIEW', attemptId: { $exists: false } }, { $set: { automaticProcessing: result } });
        break;
      }
    }
  }
  const enqueued = eligible.length ? await queue.enqueue(eligible, { directSave: false }) : { queued: 0, results: [] };
  const byId = new Map(rows.map(row => [String(row._id), row]));
  results.push(...enqueued.results.map(result => processingOutcome(byId.get(result.id), result, 'save', preparationAttempts.get(result.id) || 1)));
  return { ...enqueued, results, total: rows.length, remaining, summary: processingSummary(results), message: `${enqueued.queued} documents queued; ${results.filter(result => result.status === 'BLOCKED').length} require review.` };
}
