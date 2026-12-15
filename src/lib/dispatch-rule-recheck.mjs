import { ObjectId } from 'mongodb';
import { dispatchPendingStates } from './dispatch-entry-list.mjs';

const retryable = new Set(['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR']);

// Scan the whole client scope with a stable cursor, independently of UI filters.
// Keep requests small enough for live ERP validation and never replay unknown writes.
export async function recheckClientRules(db, { id, after, through, phase }, actor, { prepare, evaluate, post, writesEnabled = false }) {
  if (phase !== undefined && !['deliveries', 'invoices'].includes(phase)) throw Object.assign(Error('Invalid client rule check phase.'), { status: 400 });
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
    // Finish the entire delivery pass before invoices, including when invoice
    // IDs are older than their pending DNs. Each pass has its own stable cursor.
    ...(phase ? { voucherTypeName: phase === 'deliveries' ? /delivery|^dn$/i : { $not: /delivery|^dn$/i } } : {}),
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
      let line = await evaluate(db, row._id, { actor, autoPost: false, strictDocument: true });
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
  const nextPhase = phase === 'deliveries' && rows.length < 3;
  return { partyName: selected.partyName, through,
    phase: nextPhase ? 'invoices' : phase,
    after: nextPhase ? undefined : rows.length ? String(rows.at(-1)._id) : after,
    // Older open browser tabs omit phase and retain their original single-pass
    // cursor contract. New clicks explicitly start the delivery-first pass.
    done: phase !== 'deliveries' && rows.length < 3, results };
}
