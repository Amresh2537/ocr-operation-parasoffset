export function productionSubmissionFailure(payload, response) {
  const validatorReason = String(response.body?.message || response.body?.error || response.excerpt || `HTTP ${response.code}`).slice(0, 1000);
  const record = {
    codePath: "src/lib/pdf-save.js:saveApprovedEntry -> erpRequest POST /api/schedule/completions",
    payload,
    validatorReason,
  };
  return { record, message: `ERP rejected workDate=${JSON.stringify(payload.workDate)} (HTTP ${response.code}): ${validatorReason}` };
}
