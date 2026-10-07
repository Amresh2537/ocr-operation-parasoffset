export function rejectionReason(code, text = '') {
  const reason = String(text).toLowerCase();
  if (code === 'needs_verification') return { code, message: 'ERP ka result confirm nahi hua. Pehle Verify ERP karein; dobara submit na karein.' };
  if (/duplicate|already.*(saved|entered|completed)/.test(reason) || /duplicate/.test(code || '')) return { code: 'duplicate', message: 'Ye production entry pehle se maujood hai. Purani row/completion check karein.' };
  if (/quantity|qty|pending|excess/.test(reason) || /quantity|qty_over_pending/.test(code || '')) return { code: 'qty_over_pending', message: 'ERP ne quantity accept nahi ki. Qty aur fresh pending check karein; excess ke liye explicit approval chahiye.' };
  if (/operation.*(closed|complete)|closed.*operation/.test(reason)) return { code: 'operation_closed', message: 'Selected ERP operation closed hai. Sahi open operation choose karein.' };
  if (/machine/.test(reason)) return { code: 'machine_invalid', message: 'Selected machine ERP operation ke liye valid nahi hai. Machine dropdown se sahi machine choose karein.' };
  if (/job.*(card|closed)|\bjc\b/.test(reason)) return { code: 'job_card_invalid', message: 'Selected Job Card valid ya open nahi hai. JC aur uski financial year check karein.' };
  if (/operation/.test(reason)) return { code: 'operation_invalid', message: 'Selected operation valid nahi hai. Is JC ka sahi operation choose karein.' };
  if (/date|workdate/.test(reason)) return { code: 'date_invalid', message: 'ERP ne production date accept nahi ki. PDF se date check karke correct karein.' };
  if (/permission|forbidden|unauthori[sz]ed/.test(reason)) return { code: 'permission_denied', message: 'ERP user ko is entry ki permission nahi mili. Access check karein.' };
  return { code: 'erp_rejected', message: 'ERP ne entry reject ki. Qty, JC, operation aur machine check karke correct karein.' };
}
export function definiteRejection(row) {
  return row?.status === 'ERP_REJECTED' && row.attemptId && Number(row.httpCode) >= 400 && Number(row.httpCode) < 500 && ![408, 499].includes(Number(row.httpCode)) && !row.completionId;
}
export async function reopenRejectedRow({ db, id, attemptId, actor, remark }) {
  const entries = db.collection('entries');
  const row = await entries.findOne({ _id: id });
  if (!row) throw new Error('Row not found.');
  if (['QUEUED', 'RUNNING'].includes(row.saveQueue?.status)) throw new Error('Wait for this row’s queue result.');
  if (row.status === 'VERIFICATION_REQUIRED' || row.status === 'SENDING') throw Object.assign(new Error(rejectionReason('needs_verification').message), { reasonCode: 'needs_verification' });
  if (!row.attemptId && ['PENDING_REVIEW', 'MATCHED'].includes(row.status) && row.rejectionRepair?.attemptId === attemptId && row.rejectionRepair?.actor === String(actor)) return row;
  if (!definiteRejection(row) || row.attemptId !== attemptId) throw new Error('Only the current definite ERP rejection can be corrected. Refresh or Verify ERP first.');
  const attempt = await db.collection('production_save_attempts').findOne({ sourceEntryId: String(id), attemptId, outcome: 'ERP_REJECTED' });
  if (!attempt || Number(attempt.httpCode) !== Number(row.httpCode)) throw new Error('Definite rejection audit could not be verified. Verify ERP before retrying.');
  const now = new Date();
  const previous = { attemptId, httpCode: row.httpCode, payload: row.payload, response: row.response, submissionError: row.submissionError, rejectedAt: attempt.finishedAt || row.updatedAt, repairedBy: String(actor), repairRemark: remark, repairedAt: now };
  const changed = await entries.updateOne({ _id: id, status: 'ERP_REJECTED', attemptId, updatedAt: row.updatedAt, 'saveQueue.status': { $nin: ['QUEUED', 'RUNNING'] } }, {
    $set: { status: 'PENDING_REVIEW', reviewed: false, updatedAt: now, rejectionRepair: { attemptId, actor: String(actor), at: now } },
    $unset: { attemptId: '', payload: '', submissionKey: '', saveQueue: '', error: '', response: '', httpCode: '', submissionError: '', completionId: '', groupConfirmation: '', groupReviewHolds: '', savePrevalidation: '', sourceReviewApproval: '', jobIdentityResolution: '', jobNumberMatchReview: '', issueResolutions: '', pendingWarnings: '', pendingSaveWarnings: '', pendingSaveWarningToken: '', pendingSaveWarningIssuedAt: '', acceptedSaveWarnings: '', acceptedWarnings: '', duplicateBlockedReason: '' },
    $push: { rejectionHistory: previous, events: { at: now, status: 'PENDING_REVIEW', message: 'Definite ERP rejection preserved; reviewer correction requires fresh validation.' } },
  });
  if (!changed.modifiedCount) throw new Error('Row changed. Refresh and review its current rejection.');
  return entries.findOne({ _id: id });
}
