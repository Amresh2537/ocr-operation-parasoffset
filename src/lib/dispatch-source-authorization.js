import "server-only";
import { dispatchPostingStatus, dispatchSourceIssues } from './dispatch-posting-status.mjs';
import { appendDispatchAudit } from './dispatch-audit';

// A company-wide automatic-posting authorization can release a source-review
// hold only after its required fields and item allocation are complete.
export async function releaseAuthorizedDispatchSources(db, policy, scope = {}, { limit = 100 } = {}) {
  if (!policy?.enabled || !policy.sourceReviewAuthorized || !policy.companyKey) return { released: 0, blocked: 0 };
  const rows = await db.collection('dispatch_lines').find({ ...scope, companyKey: policy.companyKey,
    sourcePresent: true, reviewHold: { $exists: true }, processingState: { $in: ['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR'] },
    attemptId: { $in: [null] },
  }, { projection: { companyKey: 1, voucherGuid: 1, voucherNumber: 1, voucherDate: 1, voucherTypeName: 1,
    sourcePresent: 1, sourceAlterId: 1, sourceFingerprint: 1, quantityRole: 1, itemName: 1, description: 1,
    quantity: 1, physicalUnit: 1, unit: 1, partyName: 1, challanNo: 1, jobReference: 1, serialReference: 1,
    invoiceContext: 1, detailedSalesImportId: 1, detailedJsonMapping: 1, tallyRecoEvidence: 1, tallyJsonEvidence: 1, reviewHold: 1, overrides: 1,
    processingState: 1, version: 1, flags: 1, postingStatus: 1, updatedAt: 1 }, maxTimeMS: 8000,
  }).sort({ 'postingStatus.checkedAt': 1, _id: 1 }).limit(limit).toArray();
  const now = new Date(), actor = { type: 'automatic-source-approval', userId: policy.enabledBy };
  let released = 0, blocked = 0;
  const documents = new Set();
  for (const row of rows) {
    const version = Number(row.version || 0);
    if (row.postingStatus?.sourceVersion === version && now - new Date(row.postingStatus.checkedAt) < 5 * 60_000) continue;
    const period = policy.manualReviewApprovedPeriod;
    const explicitlyApproved = period && row.voucherDate >= period.from && row.voucherDate <= period.to;
    const normalize = value => String(value ?? '').replace(/_x000D_/gi, '').replace(/\s+/g, ' ').trim();
    const conflicts = (row.tallyJsonEvidence?.conflicts || row.tallyRecoEvidence?.conflicts || []).filter(item => normalize(item.existing) !== normalize(item.incoming));
    const issues = dispatchSourceIssues(explicitlyApproved ? { ...row, reviewHold: undefined } : row);
    if (conflicts.length) issues.push({ code: 'source_export_conflict', reason: 'Different source values still require reconciliation.' });
    const canRelease = !issues.length && row.quantityRole !== 'accounting_only';
    const next = canRelease ? { ...row, reviewHold: undefined, version: version + 1 } : row;
    const postingStatus = { ...dispatchPostingStatus(next), checkedAt: now, sourceVersion: canRelease ? version + 1 : version };
    const set = { postingStatus, ...(canRelease ? { postingApproval: { at: now, actor, generation: policy.generation,
      mode: 'automatic', importId: row.reviewHold.importId }, updatedAt: now } : {}) };
    const changed = await db.collection('dispatch_lines').updateOne({ _id: row._id,
      version: row.version === undefined ? { $exists: false } : row.version, processingState: row.processingState,
      'reviewHold.importId': row.reviewHold.importId, attemptId: { $in: [null] },
    }, { $set: set, ...(canRelease ? { $unset: { reviewHold: '' }, $inc: { version: 1 } } : {}) });
    if (!changed.modifiedCount) continue;
    if (!canRelease) { blocked++; continue; }
    released++; documents.add(row.voucherGuid);
    await appendDispatchAudit(db, { ...next, ...set }, { actor, outcome: row.processingState,
      message: 'Saved automatic-posting authorization released complete source details. Fresh ERP matching and duplicate checks still apply.', resolved: false });
  }
  for (const voucherGuid of documents) {
    const remaining = await db.collection('dispatch_lines').countDocuments({ companyKey: policy.companyKey, voucherGuid,
      sourcePresent: true, reviewHold: { $exists: true } });
    if (!remaining) await db.collection('dispatch_documents').updateOne({ companyKey: policy.companyKey, voucherGuid },
      { $unset: { reviewHold: '' }, $set: { updatedAt: now } });
  }
  return { released, blocked };
}
