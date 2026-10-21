import { resolveCompletedRows } from './completed-work.mjs';

// Persist the same verified evidence used by the pending-work filter. Listing
// used to resolve copies only in memory, leaving their stored status pending.
// No ERP calls or writes are needed; uncertain attempts remain unresolved.
export async function reconcileCompletedWork(db, rows, savedRows = rows) {
  const resolved = resolveCompletedRows(rows, savedRows);
  const entries = db.collection('entries');
  const result = [];
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const completed = resolved[index];
    if (completed === row || !['MATCHED', 'PENDING_REVIEW'].includes(row.status)) {
      result.push(row);
      continue;
    }
    // Bind the transition to the snapshot, including queue ownership and every
    // duplicate-key field. A concurrent review/save must win over this read.
    const filter = { _id: row._id, status: row.status, attemptId: { $exists: false } };
    for (const field of ['updatedAt', 'jobCardNumber', 'selectedOperationId', 'operationId', 'quantity', 'workDate', 'shift', 'sourceRow', 'sectionLabel', 'rawText', 'rawHeaderText']) {
      filter[field] = row[field] === undefined ? { $exists: false } : row[field];
    }
    filter['saveQueue.status'] = row.saveQueue?.status ?? { $exists: false };
    const now = new Date();
    const changed = await entries.updateOne(filter, {
      $set: { status: 'ALREADY_SAVED', existingCompletion: completed.existingCompletion, duplicateBlockedAt: now, updatedAt: now },
      $unset: { error: '', duplicateBlockedReason: '', lastValidationError: '', lastValidationReasonCode: '',
        pendingWarnings: '', pendingSaveWarnings: '', pendingSaveWarningToken: '', pendingSaveWarningIssuedAt: '' },
      $push: { events: { at: now, status: 'ALREADY_SAVED', completionId: completed.existingCompletion.completionId,
        sourceEntryId: completed.existingCompletion.sourceEntryId, message: 'Stored ERP completion verified; duplicate source marked complete without a new ERP write.' } },
    });
    if (changed.modifiedCount) result.push({ ...completed, updatedAt: now });
    else {
      const current = await entries.findOne({ _id: row._id }, { projection: { 'autoReadiness.candidates': 0 } });
      if (current) result.push(current);
    }
  }
  return result;
}
