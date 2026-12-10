export const forceCloseStates = ['UNPROCESSED', 'REVIEW_REQUIRED', 'READY_TO_POST', 'ERROR'];

export const canForceCloseDispatchRow = row => Boolean(row && forceCloseStates.includes(row.processingState)
  && !row.attemptId && !row.erpTransactionId);

export function forceClosureDetails(line, { version, comment }, actor, now = new Date()) {
  const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };
  if (actor?.type !== 'user' || !actor.userId) fail('Sign in to force close this entry.', 403);
  if (!line) fail('Dispatch line not found.', 404);
  const remark = typeof comment === 'string' ? comment.trim() : '';
  if (!remark || remark.length > 1000) fail('Enter a closure comment of 1 to 1000 characters.', 400);
  if (Number(version) !== Number(line.version || 0)) fail('This entry changed. Refresh before closing it.');
  if (!canForceCloseDispatchRow(line))
    fail('This entry is locked or has an ERP write. Verify its existing result before closing it.');
  return { comment: remark, by: actor, at: now, previousState: line.processingState };
}
