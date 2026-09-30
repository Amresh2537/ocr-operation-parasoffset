export function errorResponse(error, fallbackStatus = 500) {
  console.error(error);
  const known = error instanceof Error ? error.message : "Unexpected server error.";
  const declaredStatus = Number(error?.status);
  const status = Number.isInteger(declaredStatus) && declaredStatus >= 400 && declaredStatus <= 599
    ? declaredStatus
    : /missing in \.env|valid Google Drive|Only Google Drive|not a PDF|exceeds|private|does not contain/i.test(known) ? 400 : fallbackStatus;
  return Response.json({ error: known }, { status });
}
