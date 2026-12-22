import './lib/server-runtime.mjs';
import { MongoClient } from 'mongodb';
import { writeFile } from 'node:fs/promises';
import { dispatchSourceReferences } from '../bridge/dispatch-references.mjs';
import { parseClientAliases, withClientAliases } from '../src/lib/dispatch-client-aliases.mjs';
import { standingInstructionMatches, listStandingInstructions } from '../src/lib/dispatch-standing-instructions.mjs';
import { listPostingRules } from '../src/lib/dispatch-posting-rules.mjs';
import { matchDispatchLearning } from '../src/lib/dispatch-learning.mjs';
import { dispatchHoldReason } from '../src/lib/dispatch-hold-reason.mjs';
const { getClientAliases } = await import('../src/lib/dispatch-erp-client.js');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, socketTimeoutMS: 20000 });
const report = { startedAt: new Date().toISOString(), readOnly: true, databaseWrites: 0, erpWrites: 0 };
const output = `reports/dispatch-rule-coverage-${Date.now()}.json`;
const countBy = (rows, fn) => rows.reduce((counts, row) => {
  const key = String(fn(row) ?? 'NONE'); counts[key] = (counts[key] || 0) + 1; return counts;
}, {});
try {
  await client.connect(); const db = client.db(process.env.MONGODB_DB);
  const companyKey = String(process.env.TALLY_COMPANY_NAME || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!companyKey || db.databaseName !== 'parasoffset') throw Error('Unexpected company/database.');
  const fields = ['companyKey','voucherNumber','voucherGuid','voucherTypeName','voucherDate','partyName','quantityRole',
    'processingState','flags','evaluatedAt','updatedAt','policyRecheckToken','appliedLearningRules','appliedStandingInstructions',
    'postingRuleAudit','clientAliasEvidence','linkedInvoiceMatch','sourceFingerprint','sourceAlterId','overrides',
    'jobReference','serialReference','challanNo','linkedDnNos','itemName','description','quantity','unit','proposedPayloads',
    'source.description','source.stockItemName','source.narration','source.orderTerms','source.invoice.dispatchDocumentNumber',
    'dispatchDocumentNumber','invoiceContext.dispatchDocumentNumber','sourceOriginal.dispatchDocumentNumber',
    'reviewHold','lastTechnicalError','erpTransactionId'];
  const [rows, standing, posting, learning, workers, runs] = await Promise.all([
    db.collection('dispatch_lines').find({ companyKey, sourcePresent: true }, { projection:
      Object.fromEntries(fields.map(key => [key, 1])), maxTimeMS: 15000 }).toArray(),
    listStandingInstructions(db, { companyKey, includeInactive: true }),
    listPostingRules(db, { companyKey, includeInactive: true }),
    db.collection('dispatch_learning_rules').find({ companyKey }, { maxTimeMS: 10000 }).toArray(),
    db.collection('dispatch_settings').find({ _id: { $in: ['automatic-worker','ai-worker','received-automation','approved-period-posting'] } }, {
      projection: { _id: 1, enabled: 1, status: 1, heartbeatAt: 1, lastCompletedAt: 1, lastResult: 1, lastError: 1, updatedAt: 1 }, maxTimeMS: 10000 }).toArray(),
    db.collection('dispatch_push_runs').find({ companyKey }, { projection: { _id: 1, status: 1, cursor: 1,
      totals: 1, startedAt: 1, updatedAt: 1, lastResult: 1 }, maxTimeMS: 10000 }).sort({ updatedAt: -1 }).limit(6).toArray(),
  ]);
  const terminal = ['POSTED','ALREADY_RECORDED','FORCE_CLOSED','REJECTED','SOURCE_OPTIONAL'];
  const pending = rows.filter(row => row.quantityRole !== 'charge_only' && !terminal.includes(row.processingState));
  report.scope = { activeLines: rows.length, pendingLines: pending.length,
    completedStates: countBy(rows.filter(row => terminal.includes(row.processingState)), row => row.processingState) };
  report.rules = { standing, posting, learning };
  report.workers = workers; report.runs = runs;
  report.pending = { states: countBy(pending, row => row.processingState),
    holdCategories: countBy(pending, row => dispatchHoldReason(row).category),
    blockingFlags: countBy(pending.flatMap(row => (row.flags || []).filter(flag => ['block','technical'].includes(flag.severity))), flag => flag.code),
    savedAliasEvidence: countBy(pending, row => row.clientAliasEvidence?.status || 'NOT_SAVED'),
    savedAliasErrors: countBy(pending.filter(row => row.clientAliasEvidence?.error), row => row.clientAliasEvidence.error),
    missingEvaluation: pending.filter(row => !row.evaluatedAt).length,
    recheckTokenPresent: pending.filter(row => row.policyRecheckToken).length,
    hasStandingApplication: pending.filter(row => row.appliedStandingInstructions?.length).length,
    hasLearningApplication: pending.filter(row => row.appliedLearningRules?.length).length,
    hasPostingRuleAudit: pending.filter(row => row.postingRuleAudit?.length).length,
  };
  report.standingCoverage = standing.filter(rule => rule.active).map(rule => {
    const matching = pending.filter(raw => {
      const row = dispatchSourceReferences(raw);
      return (row.proposedPayloads?.length ? row.proposedPayloads : [{}]).some(payload => standingInstructionMatches(rule, row, payload));
    });
    const recorded = matching.filter(row => row.appliedStandingInstructions?.some(applied =>
      applied.ruleId === rule.ruleId && applied.companyKey === rule.companyKey && applied.version === rule.version));
    return { ruleId: rule.ruleId, mode: rule.mode, version: rule.version, matchingPending: matching.length,
      currentVersionRecorded: recorded.length, matchingWithoutSavedPayload: matching.filter(row => !row.proposedPayloads?.length).length,
      matchingWithoutCurrentApplication: matching.filter(row => !recorded.includes(row)).slice(0, 12)
        .map(row => ({ invoice: row.voucherNumber, state: row.processingState, evaluatedAt: row.evaluatedAt })) };
  });
  const learningGaps = pending.flatMap(raw => {
    const row = dispatchSourceReferences(raw), expected = matchDispatchLearning(row, learning).applied;
    const missing = expected.filter(rule => !row.appliedLearningRules?.some(applied => String(applied.id) === String(rule.id) && applied.version === rule.version));
    return missing.length ? [{ invoice: row.voucherNumber, rules: missing }] : [];
  });
  report.learningCoverage = { matchingWithoutCurrentSavedApplication: learningGaps.length, examples: learningGaps.slice(0, 12) };
  const buyers = [...new Set(pending.map(row => row.partyName).filter(Boolean))];
  report.aliasProbes = [];
  console.log(JSON.stringify({ stage: 'coverage-loaded', scope: report.scope, pending: report.pending, buyers: buyers.length,
    standingRules: standing.length, postingRules: posting.length, learningRules: learning.length }));
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, buyers.length) }, async () => {
    while (next < buyers.length) {
      const name = buyers[next++], buyerRows = pending.filter(row => row.partyName === name);
      let evidence;
      try { const body = await getClientAliases(name); evidence = { status: 'VERIFIED', aliases: parseClientAliases(body) }; }
      catch (error) { evidence = { status: 'UNAVAILABLE', code: error.code || error.name, reason: error.message }; }
      const result = { buyer: name, pendingLines: buyerRows.length, ...evidence };
      if (evidence.status === 'VERIFIED') {
        result.aliasAwareStandingCoverage = await withClientAliases(name, async () => evidence.aliases, () => standing.filter(rule => rule.active)
          .filter(rule => buyerRows.some(raw => standingInstructionMatches(rule, dispatchSourceReferences(raw))))
          .map(rule => rule.ruleId));
      }
      report.aliasProbes.push(result);
      if (report.aliasProbes.length % 25 === 0) console.log(JSON.stringify({ stage: 'alias-probes', completed: report.aliasProbes.length, total: buyers.length }));
    }
  }));
  report.aliasSummary = { buyers: buyers.length, statuses: countBy(report.aliasProbes, row => row.status),
    errors: countBy(report.aliasProbes.filter(row => row.code), row => row.code) };
  report.complete = true;
} catch (error) {
  report.complete = false; report.error = { name: error.name, code: error.code, reason: error.message }; process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  await writeFile(output, JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ output, complete: report.complete, aliasSummary: report.aliasSummary,
    standingCoverage: report.standingCoverage, learningCoverage: report.learningCoverage, error: report.error }, null, 2));
  await client.close();
}
