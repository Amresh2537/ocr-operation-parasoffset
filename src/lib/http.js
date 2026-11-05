export function errorResponse(error, fallbackStatus = 500) {
  const databaseFailure = error?.name === 'MongoWaitQueueTimeoutError' ? 'database_busy'
    : ['MongoServerSelectionError', 'MongoNetworkError', 'MongoNetworkTimeoutError', 'MongoPoolClearedError'].includes(error?.name) ? 'database_unavailable' : null;
  if (databaseFailure) {
    console.error(JSON.stringify({ event: 'api_error', name: error.name, reasonCode: databaseFailure, status: 503 }));
    return Response.json({ error: 'Database temporarily unavailable. Check the latest status before retrying.', reasonCode: databaseFailure, retryable: true }, { status: 503, headers: { 'Retry-After': '2' } });
  }
  // Never log error objects: upstream request configs can contain credentials.
  console.error(JSON.stringify({ event: "api_error", name: error?.name || "Error", reasonCode: error?.reasonCode || null, status: error?.status || fallbackStatus }));
  const known = error instanceof Error ? error.message : "Unexpected server error.";
  const declaredStatus = Number(error?.status);
  const status = Number.isInteger(declaredStatus) && declaredStatus >= 400 && declaredStatus <= 599
    ? declaredStatus
    : /missing in \.env|valid Google Drive|Only Google Drive|not a PDF|exceeds|private|does not contain/i.test(known) ? 400 : fallbackStatus;
  return Response.json({ error: known, ...(error?.issues ? { issues: error.issues } : {}), ...(error?.reasonCode ? { reasonCode: error.reasonCode } : {}), ...(error?.requiresConfirmation ? { requiresConfirmation: true, warnings: error.warnings, warningConfirmationToken: error.warningConfirmationToken, overQuantity: error.overQuantity } : {}) }, { status });
}
