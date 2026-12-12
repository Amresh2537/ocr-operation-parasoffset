import { ObjectId } from 'mongodb';
import { dispatchPendingStates } from './dispatch-entry-list.mjs';

const retryable = new Set(['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR']);

// Scan the whole client scope with a stable cursor, independently of UI filters.
// Keep requests small enough for live ERP validation and never replay unknown writes.
export async function recheckClientRules(db, { id, after, through }, actor, { prepare, evaluate, post, writesEnabled = false }) {
  const collection = db.collection('dispatch_lines');
  const selected = await collection.findOne({ _id: new ObjectId(id) });
  if (!selected) throw Object.assign(Error('Dispatch item not found.'), { status: 404 });
  if (!selected.companyKey || !selected.partyName?.trim())
    throw Object.assign(Error('This item needs a company and client before checking rules.'), { status: 409 });
  const scope = { companyKey: selected.companyKey, partyName: selected.partyName };
  if (!through) {
    const latest = await collection.find(scope, { projection: { _id: 1 } }).sort({ _id: -1 }).limit(1).toArray();
    through = String(latest[0]._id);
  }
  const rows = await collection.find({ ...scope,
    _id: { $lte: new ObjectId(through), ...(after ? { $gt: new ObjectId(after) } : {}) },
    processingState: { $in: dispatchPendingStates },
    quantityRole: { $nin: ['charge_only', 'accounting_only'] },
  }, { projection: { _id: 1 }, maxTimeMS: 8000 }).sort({ _id: 1 }).limit(3).toArray();
  const results = [];
  for (const row of rows) {
    try {
      // Recheck eligibility after concurrent workers or invoice preparation.
      const current = await collection.findOne({ _id: row._id, ...scope });
      if (!current) continue;
      if (!retryable.has(current.processingState) || current.sourcePresent !== true
        || current.attemptId || current.erpTransactionId) {
        results.push({ id: String(row._id), state: current.processingState, skipped: true });
        continue;
      }
      await prepare(db, row._id, actor);
      // Post only this checked item. Voucher-wide automatic posting can consume
      // ready siblings before the cursor reaches them, losing their results.
      let line = await evaluate(db, row._id, { actor, autoPost: false });
      if (writesEnabled && !line.reportOnly && line.syncMode === 'LIVE' && line.processingState === 'READY_TO_POST')
        line = await post(db, row._id, { actor, expectedVersion: line.version, manualPost: true });
      results.push({ id: String(row._id), state: line.processingState,
        reportOnly: Boolean(line.reportOnly || line.syncMode !== 'LIVE'),
        aliasesUnavailable: line.clientAliasEvidence?.status === 'unavailable',
        blockers: (line.flags || []).filter(flag => flag.severity === 'block').map(flag => flag.reason),
      });
    } catch (error) {
      const message = String(error.message || error);
      results.push({ id: String(row._id), state: 'ERROR', error: message, blockers: [message] });
    }
  }
  return { partyName: selected.partyName, through, after: rows.length ? String(rows.at(-1)._id) : after,
    done: rows.length < 3, results };
}
