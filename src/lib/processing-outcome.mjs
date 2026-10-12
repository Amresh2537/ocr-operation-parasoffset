// Allowlisted diagnostics only: never serialize upstream request/response objects.
export function safeDiagnostic(value) {
  let text = String(value ?? '');
  for (const [key, secret] of Object.entries(process.env)) {
    if (/KEY|TOKEN|SECRET|PASSWORD|URI|COOKIE/i.test(key) && secret?.length >= 8) text = text.split(secret).join('[REDACTED]');
  }
  return text.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]').replace(/(password|token|secret|api[_-]?key|authorization)\s*[=:]\s*[^\s,;]+/gi, '$1=[REDACTED]').slice(0, 1500);
}
export function temporaryFailure(error) {
  const code = Number(error?.httpCode || error?.statusCode || (Number.isFinite(Number(error?.status)) ? error.status : error?.code));
  return [408, 429, 502, 503, 504].includes(code) || ['TimeoutError', 'AbortError', 'MongoNetworkError', 'MongoServerSelectionError'].includes(error?.name)
    || ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(error?.code) || error?.retryable === true;
}
export function processingOutcome(row, result, stage = 'validation', attempts = 1) {
  const reasonCode = result.reasonCode || result.code || (result.status === 'BLOCKED' ? 'review_required' : null);
  const verify = result.status === 'VERIFICATION_REQUIRED' || reasonCode === 'needs_verification';
  const temporary = !verify && temporaryFailure(result);
  return { ...result, id: String(result.id || row?._id || row?.id || ''), fileName: row?.fileName || '',
    groupId: String(row?.fileId || row?.sourceGroup || ''), page: row?.page ?? null, sourceRow: row?.sourceRow ?? null,
    stage, reasonCode, ...(result.errorCode ? { errorCode: safeDiagnostic(result.errorCode) } : {}), reason: safeDiagnostic(result.reason || result.message || ''),
    ...(result.issues ? { issues: result.issues.map(issue => ({ code: issue.code, reason: safeDiagnostic(issue.reason) })) } : {}),
    ...(result.warnings ? { warnings: result.warnings.map(safeDiagnostic) } : {}),
    temporary, attempts, retried: attempts > 1,
    recommendedAction: result.recommendedAction ? safeDiagnostic(result.recommendedAction) : verify ? 'Verify the existing ERP attempt before any resend.' : ['SAVED', 'ALREADY_SAVED'].includes(result.status) ? 'No action required.' : temporary ? 'Resume processing; only failures before write intent can retry automatically.' : 'Review this document and correct the reported field or mapping.',
  };
}
export function processingSummary(results) {
  return { total: results.length, successful: results.filter(row => row.status === 'SAVED').length,
    alreadySaved: results.filter(row => row.status === 'ALREADY_SAVED').length,
    queued: results.filter(row => ['QUEUED', 'RUNNING', 'PREPARING'].includes(row.status)).length,
    failed: results.filter(row => ['BLOCKED', 'HELD', 'CONFIRMATION_REQUIRED', 'VERIFICATION_REQUIRED', 'ERP_REJECTED'].includes(row.status)).length,
    skipped: results.filter(row => row.status === 'SKIPPED').length, retried: results.filter(row => row.retried).length };
}
export function logProcessing(result) {
  console.info(JSON.stringify({ event: 'document_processing', id: result.id, fileName: result.fileName, groupId: result.groupId,
    stage: result.stage, status: result.status, reasonCode: result.reasonCode, temporary: result.temporary, attempts: result.attempts }));
}
