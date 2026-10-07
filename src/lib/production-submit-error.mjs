import { rejectionReason } from './erp-rejection.mjs';
export function productionSubmissionFailure(payload, response) {
  const validatorReason = String(response.body?.message || response.body?.error || response.excerpt || `HTTP ${response.code}`).slice(0, 1000);
  const record = {
    codePath: "src/lib/pdf-save.js:saveApprovedEntry -> erpRequest POST /api/schedule/completions",
    payload,
    validatorReason,
  };
  const friendly = rejectionReason(null, validatorReason);
  record.reasonCode = friendly.code;
  return { record, reasonCode: friendly.code, message: friendly.message };
}
