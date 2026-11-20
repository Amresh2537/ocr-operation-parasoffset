// Suggestions are deliberately excluded: they are not a confirmed assignment.
const paths = ['jobReference', 'overrides.values.jobCardNo', 'automaticMatch.jobCardNo', 'existingDispatch.jobCardNo'];
const pattern = '^(?:(?:JOB|JC)(?:\\s*CARD)?(?:\\s*NO\\.?)?[\\s:#-]*)?0*[1-9][0-9]*$';
const at = (row, path) => path.split('.').reduce((value, key) => value?.[key], row);
const payloadConfirmedStates = ['READY_TO_POST', 'POSTED', 'ALREADY_RECORDED', 'POSTING', 'VERIFICATION_REQUIRED'];
export function dispatchMissingJob(row) {
  const payloadConfirmed = payloadConfirmedStates.includes(row.processingState) || Number(row.overrides?.values?.orderId) > 0;
  const values = [...paths.map(path => at(row, path)), ...(payloadConfirmed ? row.proposedPayloads || [] : []).map(payload => payload.jobCardNo)];
  return !values.some(value => new RegExp(pattern, 'i').test(String(value ?? '').trim()));
}
export function dispatchMissingJobExpression() {
  return { $not: [{ $anyElementTrue: [{ $map: {
    input: { $concatArrays: [paths.map(path => `$${path}`), { $map: { input: { $cond: [{ $or: [{ $in: ['$processingState', payloadConfirmedStates] }, { $gt: [{ $convert: { input: '$overrides.values.orderId', to: 'int', onError: 0, onNull: 0 } }, 0] }] }, { $ifNull: ['$proposedPayloads', []] }, []] }, as: 'payload', in: '$$payload.jobCardNo' } }] },
    as: 'job', in: { $regexMatch: { input: { $trim: { input: { $convert: { input: '$$job', to: 'string', onError: '', onNull: '' } } } }, regex: pattern, options: 'i' } },
  } }] }] };
}
