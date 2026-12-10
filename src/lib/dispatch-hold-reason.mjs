import { dispatchPostingStatus } from './dispatch-posting-status.mjs';

// Reporting only: these diagnostics never authorize an ERP write.
const inactive = ['POSTED', 'ALREADY_RECORDED', 'FORCE_CLOSED', 'REJECTED', 'SOURCE_OPTIONAL'];
const sourceFlag = /^(source_|detailed_source_|json_source_|missing_chalan$|received_push_review$)/;
const fields = [
  ['Invoice / DN number', ['voucherNumber']], ['Document date', ['voucherDate']],
  ['Buyer / party', ['partyName']], ['Product description', ['itemName', 'description']],
  ['Physical quantity', ['quantity']],
  ['ERP document identifier', ['erpChallanNo', 'challanNo', 'invoiceNo', 'deliveryNoteNo', 'voucherNumber']],
];
const valueAt = (row, path) => path.split('.').reduce((value, key) => value?.[key], row);
const present = value => value != null && String(value).trim() !== '';
const blocking = flag => ['block', 'technical'].includes(flag.severity);
export const dispatchHoldLabels = { TALLY_MISSING: 'Tally fields missing', ERP_HELD: 'Held by ERP', SOURCE_REVIEW: 'Source review / allocation' };

export function dispatchHoldReason(row) {
  const posting = dispatchPostingStatus(row);
  if (inactive.includes(row.processingState) || row.quantityRole === 'charge_only') return { category: 'NONE', missingFields: [], reasons: [] };
  const missingFields = fields.filter(([label, paths]) => {
    if (row.quantityRole === 'accounting_only' && ['Product description', 'Physical quantity'].includes(label)) return true;
    const values = paths.map(path => valueAt(row, `overrides.values.${path}`) ?? valueAt(row, path));
    return label === 'Physical quantity' ? !values.some(value => Number.isFinite(Number(value)) && Number(value) > 0) : !values.some(present);
  }).map(([label]) => label);
  // JOB is normally optional. It needs correction when order matching has
  // actually failed and no usable job/order reference is available.
  const matchPaths = ['jobReference', 'overrides.values.jobCardNo', 'overrides.values.orderId', 'automaticMatch.jobCardNo'];
  if ((row.flags || []).some(flag => blocking(flag) && flag.code === 'missing_dispatch_order')
    && !matchPaths.some(path => present(valueAt(row, path)))
    && !(row.proposedPayloads || []).some(item => present(item.jobCardNo))) missingFields.push('JOB / order reference (matching failed)');
  const erpFlags = (row.flags || []).filter(flag => blocking(flag) && !sourceFlag.test(flag.code || ''));
  const erpHeld = erpFlags.length > 0 || present(row.lastTechnicalError) || ['ERROR', 'VERIFICATION_REQUIRED', 'SOURCE_CHANGED_AFTER_POST'].includes(row.processingState);
  const category = missingFields.length ? 'TALLY_MISSING' : erpHeld ? 'ERP_HELD'
    : posting.state === 'BLOCKED' || posting.state === 'HELD' ? 'SOURCE_REVIEW' : 'NONE';
  const reasons = [...new Set([
    ...(missingFields.length ? [`Missing from Tally: ${missingFields.join(', ')}.`] : []),
    ...posting.blockers.map(item => item.reason),
    ...(erpHeld || category === 'SOURCE_REVIEW' ? [posting.reason] : []),
  ].filter(Boolean))];
  return { category, label: dispatchHoldLabels[category], missingFields, reasons };
}

// Apply before sorting/pagination so totals cover every matching record.
export function dispatchHoldExpression(category) {
  const text = input => ({ $trim: { input: { $convert: { input, to: 'string', onNull: '', onError: '' } } } });
  const effective = path => ({ $ifNull: [`$overrides.values.${path}`, `$${path}`] });
  const missingReference = { $and: [
    { $anyElementTrue: [{ $map: { input: { $ifNull: ['$flags', []] }, as: 'flag', in: { $and: [
      { $in: ['$$flag.severity', ['block', 'technical']] }, { $eq: ['$$flag.code', 'missing_dispatch_order'] },
    ] } } }] },
    ...['jobReference', 'overrides.values.jobCardNo', 'overrides.values.orderId', 'automaticMatch.jobCardNo'].map(path => ({ $eq: [text(`$${path}`), ''] })),
    { $not: [{ $anyElementTrue: [{ $map: { input: { $ifNull: ['$proposedPayloads', []] }, as: 'item', in: { $ne: [text('$$item.jobCardNo'), ''] } } }] }] },
  ] };
  const missing = { $or: [missingReference, ...fields.map(([label, paths]) => {
    const absent = label === 'Physical quantity'
      ? { $not: [{ $gt: [{ $convert: { input: effective('quantity'), to: 'double', onError: 0, onNull: 0 } }, 0] }] }
      : { $and: paths.map(path => ({ $eq: [text(effective(path)), ''] })) };
    return ['Product description', 'Physical quantity'].includes(label)
      ? { $or: [{ $eq: ['$quantityRole', 'accounting_only'] }, absent] } : absent;
  })] };
  const erpHeld = { $or: [
    { $in: ['$processingState', ['ERROR', 'VERIFICATION_REQUIRED', 'SOURCE_CHANGED_AFTER_POST']] },
    { $ne: [text('$lastTechnicalError'), ''] },
    { $anyElementTrue: [{ $map: { input: { $ifNull: ['$flags', []] }, as: 'flag', in: { $and: [
      { $in: ['$$flag.severity', ['block', 'technical']] },
      { $not: [{ $regexMatch: { input: { $ifNull: ['$$flag.code', ''] }, regex: sourceFlag.source } }] },
    ] } } }] },
  ] };
  if (!['TALLY_MISSING', 'ERP_HELD'].includes(category)) throw new Error('Invalid hold reason filter.');
  return { $and: [
    { $not: [{ $in: ['$processingState', inactive] }] },
    { $ne: [{ $ifNull: ['$quantityRole', ''] }, 'charge_only'] },
    ...(category === 'TALLY_MISSING' ? [missing] : [{ $not: [missing] }, erpHeld]),
  ] };
}
